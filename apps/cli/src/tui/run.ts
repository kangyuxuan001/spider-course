/** 交互式 TUI：raw mode、按键、事件订阅与增量渲染。 */

import { homedir } from 'node:os'
import { stdin, stdout } from 'node:process'
import readline, { type Key } from 'node:readline'
import type { Agent, SessionEvent, SessionEventInput, TurnResult } from '@coridis/core'
import type { ImagePart, StreamChunk } from '@coridis/llm'
import type { Context } from 'cordis'
import { loadImage } from '../image.ts'
import { planTurn } from '../policy.ts'
import { renderAvatar } from './avatar.ts'
import { avatarImageSequence, supportsInlineImages } from './avatar-image.ts'
import { sanitize, wrap } from './format.ts'
import type { SavedSession, SessionLog } from '../session-log.ts'
import { isNewlineSequence, kittyAction, type KeyAction } from './keys.ts'
import {
  layoutInput,
  renderAssistant,
  renderEvent,
  renderHeader,
  renderHints,
  renderIntro,
  renderNotice,
  renderPanelBottom,
  renderPanelLine,
  renderPanelTop,
  renderStatus,
  type Layout,
} from './render.ts'
import { colorEnabled, createTheme, type Theme } from './theme.ts'

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const FACES = ['(o_o)', '(-_-)', '(^_^)', '(o.O)']

function formatTime(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function displayCwd(): string {
  const home = homedir()
  const cwd = process.cwd()
  if (cwd === home) return '~'
  return cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd
}

type Phase = 'generating' | 'tooling' | 'aborting'

class Tui {
  private readonly theme: Theme = createTheme(colorEnabled())
  private readonly disposers: Array<() => void> = []
  private agent: Agent
  private input = ''
  private cursor = 0
  private pendingImages: ImagePart[] = []
  private history: string[] = []
  private historyIndex = 0
  private pasting = false
  private busy = false
  private phase: Phase = 'generating'
  private error: string | undefined
  private step = 0
  private toolName: string | undefined
  private turnStarted = 0
  private spinner = 0
  private ticks = 0
  private face = 0
  private liveText = ''
  private liveRows = 0
  private pendingLive = ''
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private ticker: ReturnType<typeof setInterval> | undefined
  private controller: AbortController | undefined
  private closed = false
  private separator = false
  private hasContent = false
  private footerAbove = 0
  private footerRows = 0
  private avatarView: { total: number; after: number; rows: number } | undefined
  private avatarFrame = 0
  private resolveExit!: () => void

  constructor(
    private readonly ctx: Context,
    agent: Agent,
    private readonly model: string,
    private readonly log: SessionLog,
    private sessionId: string,
    private readonly fresh = false,
  ) {
    this.agent = agent
  }

  run(): Promise<void> {
    return new Promise((resolve) => {
      this.resolveExit = resolve
      this.start()
    })
  }

  private start(): void {
    stdin.setRawMode(true)
    stdin.resume()
    readline.emitKeypressEvents(stdin)
    stdin.on('keypress', this.onKey)
    stdout.on('resize', this.onResize)
    process.on('SIGINT', this.onSigint)
    this.ticker = setInterval(() => this.tick(), 100)
    this.disposers.push(
      this.ctx.on('session/event', (session, event) => {
        if (session === this.agent.session) this.onSessionEvent(event)
      }),
      this.ctx.on('agent/turn-end', (agent, result) => {
        if (agent === this.agent) this.onTurnEnd(result)
      }),
      this.ctx.on('llm/stream', (_options, next) => this.observe(next)),
    )
    // shortcut: 依赖 kitty protocol 区分 Shift+Enter；不支持的终端回退到 Alt+Enter / Ctrl+J。
    this.write('\x1b[?2004h\x1b[>1u')
    this.drawHeader()
    this.drawHistory()
    this.drawFooter()
  }

  private readonly onKey = (str: string | undefined, key: Key): void => {
    if (this.closed) return
    if (key.name === 'paste-start') {
      this.pasting = true
      return
    }
    if (key.name === 'paste-end') {
      this.pasting = false
      return
    }
    if (this.pasting) {
      if (this.busy) return
      if (key.name === 'enter' || key.name === 'return' || str === '\n' || str === '\r') this.insert('\n')
      else if (str) this.insert(str)
      return
    }

    const kitty = kittyAction(key.sequence)
    if (kitty) {
      this.handleAction(kitty)
      return
    }
    if (isNewlineSequence(key.sequence)) {
      if (!this.busy) this.insert('\n')
      return
    }

    if (key.name === 'escape') {
      if (this.busy) this.abortTurn()
      return
    }
    if (key.ctrl && key.name === 'c') {
      this.ctrlC()
      return
    }
    if (key.ctrl && key.name === 'd') {
      this.ctrlD()
      return
    }
    if (key.ctrl && key.name === 'l') {
      this.clearScreenAndRedraw()
      return
    }
    if (this.busy) return

    if (key.meta && (key.name === 'enter' || key.name === 'return')) {
      this.insert('\n')
      return
    }
    if (str === '\n') {
      this.insert('\n')
      return
    }
    if (key.name === 'enter' || key.name === 'return') {
      this.submit()
      return
    }
    if (key.name === 'backspace' || str === '\x7f') {
      this.backspace()
      return
    }
    if (key.name === 'delete') {
      this.deleteForward()
      return
    }
    if (key.name === 'left') {
      this.moveCursor(-1)
      return
    }
    if (key.name === 'right') {
      this.moveCursor(1)
      return
    }
    if (key.name === 'home') {
      this.cursor = this.cursor === 0 ? 0 : this.input.lastIndexOf('\n', this.cursor - 1) + 1
      this.redrawFooter()
      return
    }
    if (key.name === 'end') {
      const lineEnd = this.input.indexOf('\n', this.cursor)
      this.cursor = lineEnd < 0 ? this.input.length : lineEnd
      this.redrawFooter()
      return
    }
    if (key.name === 'up') {
      this.navigate(-1)
      return
    }
    if (key.name === 'down') {
      this.navigate(1)
      return
    }
    if (key.name === 'tab') {
      this.insert('    ')
      return
    }
    if (key.ctrl || key.meta || !str) return
    this.insert(str)
  }

  private handleAction(action: KeyAction): void {
    switch (action) {
      case 'submit':
        if (!this.busy) this.submit()
        return
      case 'newline':
        if (!this.busy) this.insert('\n')
        return
      case 'escape':
        if (this.busy) this.abortTurn()
        return
      case 'backspace':
        if (!this.busy) this.backspace()
        return
      case 'tab':
        if (!this.busy) this.insert('    ')
        return
      case 'ctrl-c':
        this.ctrlC()
        return
      case 'ctrl-d':
        this.ctrlD()
        return
      case 'ctrl-l':
        this.clearScreenAndRedraw()
        return
      case 'ignore':
        return
    }
  }

  private ctrlC(): void {
    if (this.busy) this.abortTurn()
    else if (this.input) this.setInput('')
    else this.quit(130)
  }

  private ctrlD(): void {
    if (!this.busy && !this.input) this.quit(0)
  }

  private readonly onResize = (): void => {
    if (this.closed) return
    this.avatarView = undefined
    this.redrawLiveAndFooter()
  }

  private readonly onSigint = (): void => {
    if (this.busy) this.abortTurn()
    else this.quit(130)
  }

  private layout(inner = false): Layout {
    const columns = stdout.columns
    const width = columns && columns > 0 ? columns : 80
    return { columns: inner ? Math.max(1, width - 5) : width, theme: this.theme }
  }

  private write(text: string): void {
    stdout.write(text)
  }

  private drawHeader(): void {
    this.write(`${renderHeader(this.model, displayCwd(), this.layout())}\n`)
    this.write(`${renderPanelTop('输出', this.layout())}\n`)
  }

  /** 回放恢复的会话事件；渲染规则与实时追加保持一致。 */
  private drawHistory(): void {
    const outer = this.layout()
    const inner = this.layout(true)
    let lines = 0
    let avatarRows = 0
    const writeLine = (line: string): void => {
      this.write(`${renderPanelLine(line, outer)}\n`)
      lines += 1
    }
    this.avatarView = undefined
    this.avatarFrame = 0
    if (this.agent.agentName) {
      const avatar = colorEnabled() ? renderAvatar(outer.columns, stdout.rows ?? 0) : undefined
      if (avatar) {
        avatarRows = avatar.cellRows
        for (const line of avatar.lines) writeLine(line)
        // 空闲动画运行时先不叠加图片，避免遮住字符画帧；恢复的会话仍用清晰图片。
        if (this.agent.session.events.length > 0 && supportsInlineImages()) {
          this.write(`\x1b[${avatar.cellRows}A\x1b[${avatar.left + 2}C\x1b7`)
          this.write(avatarImageSequence(avatar.width, avatar.cellRows))
          this.write(`\x1b8\x1b[${avatar.cellRows}B\r`)
        }
      }
      for (const line of renderIntro(this.agent.agentName, inner)) writeLine(line)
      writeLine('')
      this.hasContent = true
    }
    for (const event of this.agent.session.events) {
      if (event.type === 'turn/end') {
        this.separator = true
        continue
      }
      const rendered = renderEvent(event, inner)
      if (!rendered.length) continue
      if (this.separator && this.hasContent) rendered.unshift('')
      if (event.type === 'user/message') this.separator = false
      for (const line of rendered) writeLine(line)
      this.hasContent = true
    }
    if (avatarRows > 0) {
      this.avatarView = { total: lines, after: lines - avatarRows, rows: avatarRows }
    }
  }

  private statusLine(): string | undefined {
    const layout = this.layout()
    if (!this.busy) {
      return this.error ? renderStatus('!', this.error, undefined, layout, true) : undefined
    }
    const meta =
      layout.columns >= 40
        ? `step ${this.step} · ${((Date.now() - this.turnStarted) / 1000).toFixed(1)}s`
        : undefined
    if (this.phase === 'aborting') return renderStatus('!', '正在中断…', meta, layout, true)
    const glyph = SPINNER[this.spinner % SPINNER.length]!
    const text = this.phase === 'tooling' && this.toolName ? `执行 ${this.toolName}…` : '正在生成…'
    return renderStatus(glyph, text, meta, layout)
  }

  private tick(): void {
    if (this.closed) return
    this.ticks += 1
    this.spinner = (this.spinner + 1) % SPINNER.length
    const faceChanged = this.ticks % 5 === 0
    if (faceChanged) this.face = (this.face + 1) % FACES.length
    if (this.busy) {
      this.redrawFooter()
    } else if (faceChanged) {
      if (!this.animateAvatar()) this.redrawFooter()
    }
  }

  private clearFooter(): void {
    if (this.footerRows === 0) return
    this.moveUp(this.footerAbove)
    this.write('\r\x1b[J')
    this.footerAbove = 0
    this.footerRows = 0
  }

  private drawFooter(): void {
    const layout = this.layout()
    const input = layoutInput(this.input, this.cursor, this.layout(true))
    const status = this.statusLine()
    this.write(`${renderPanelBottom(layout)}\n`)
    if (status) this.write(`${status}\n`)
    this.write(`${renderPanelTop('输入', layout, FACES[this.face])}\n`)
    for (const line of input.lines) this.write(`${renderPanelLine(line, layout)}\n`)
    this.write(`${renderPanelBottom(layout)}\n`)
    this.write(renderHints(layout))
    const up = input.lines.length - input.row + 1
    if (up > 0) this.write(`\x1b[${up}A`)
    this.write('\r')
    if (input.column > 0) this.write(`\x1b[${input.column + 3}G`)
    this.write(this.busy ? '\x1b[?25l' : '\x1b[?25h')
    this.footerAbove = 2 + (status ? 1 : 0) + input.row
    this.footerRows = 4 + (status ? 1 : 0) + input.lines.length
  }

  private redrawFooter(): void {
    if (this.closed) return
    this.clearFooter()
    this.drawFooter()
  }

  /** 原地重绘头像；调用方保证当前光标在输入区。 */
  private redrawAvatar(offset: number): boolean {
    const view = this.avatarView
    if (this.closed || !view || this.footerRows === 0) return false
    const outer = this.layout()
    const avatar = renderAvatar(outer.columns, stdout.rows ?? 0, offset)
    if (!avatar || avatar.cellRows !== view.rows) return false
    this.clearFooter()
    this.write(`\x1b[${view.total}A\r`)
    for (const line of avatar.lines) this.write(`${renderPanelLine(line, outer)}\n`)
    this.write(`\x1b[${view.after}B\r`)
    this.drawFooter()
    this.avatarFrame = offset
    return true
  }

  /** 欢迎页空闲时让头像轻微上下浮动；开始对话后停住。 */
  private animateAvatar(): boolean {
    if (this.busy || !this.avatarView || this.agent.session.events.length > 0) return false
    return this.redrawAvatar(this.avatarFrame === 0 ? 2 : 0)
  }

  private moveUp(rows: number): void {
    if (rows > 0) this.write(`\x1b[${rows}A`)
  }

  private clearLiveArea(): void {
    this.moveUp(this.footerAbove + this.liveRows)
    this.write('\r\x1b[J')
    this.liveRows = 0
    this.footerAbove = 0
    this.footerRows = 0
  }

  private resetLive(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    this.liveText = ''
    this.pendingLive = ''
  }

  private writeTranscript(lines: readonly string[]): void {
    const layout = this.layout()
    for (const line of lines) this.write(`${renderPanelLine(line, layout)}\n`)
  }

  private appendLines(lines: readonly string[]): void {
    if (!lines.length) return
    this.clearFooter()
    this.writeTranscript(lines)
    this.hasContent = true
    this.drawFooter()
  }

  private appendNotice(text: string, danger = false): void {
    this.clearLiveArea()
    this.resetLive()
    const lines = renderNotice(text, this.layout(true), danger)
    if (lines.length) {
      this.writeTranscript(lines)
      this.hasContent = true
    }
    this.drawFooter()
  }

  private appendEvent(event: SessionEvent): void {
    const lines = renderEvent(event, this.layout(true))
    if (lines.length) this.appendLines(lines)
  }

  private onSessionEvent(event: SessionEvent): void {
    switch (event.type) {
      case 'step/start':
        this.step += 1
        this.phase = 'generating'
        this.toolName = undefined
        this.resetLive()
        this.redrawFooter()
        break
      case 'user/message': {
        const lines = renderEvent(event, this.layout(true))
        if (this.separator && this.hasContent) lines.unshift('')
        this.separator = false
        this.appendLines(lines)
        break
      }
      case 'assistant/message': {
        const text = event.message.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('')
        this.finalizeAssistant(text)
        break
      }
      case 'tool/call':
        this.phase = 'tooling'
        this.toolName = event.name
        this.appendEvent(event)
        break
      case 'tool/result':
        this.phase = 'generating'
        this.toolName = undefined
        this.appendEvent(event)
        break
      case 'turn/end':
        this.separator = true
        break
      default:
        break
    }
  }

  private onTurnEnd(result: TurnResult): void {
    if (result.truncated) this.appendNotice('已达到步数上限，本轮输出不完整')
  }

  private onTextDelta(text: string): void {
    if (!this.busy || this.phase === 'aborting') return
    const clean = sanitize(text)
    if (!clean) return
    this.pendingLive += clean
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      this.flushLive()
    }, 33)
  }

  // shortcut: 只预览最后几行并整块重绘；完整回答在结束时一次性写入，避免超屏后无法清除旧快照。
  private liveLimit(): number {
    const rows = stdout.rows && stdout.rows > 0 ? stdout.rows : 24
    return Math.max(3, Math.min(6, rows - 10))
  }

  private flushLive(): void {
    if (this.closed) return
    this.liveText += this.pendingLive
    this.pendingLive = ''
    this.clearLiveArea()
    if (this.liveText) {
      const lines = renderAssistant(this.liveText, this.layout(true)).slice(-this.liveLimit())
      this.writeTranscript(lines)
      this.liveRows = lines.length
    }
    this.drawFooter()
  }

  private redrawLiveAndFooter(): void {
    if (this.closed) return
    this.clearLiveArea()
    if (this.liveText) {
      const lines = renderAssistant(this.liveText, this.layout(true)).slice(-this.liveLimit())
      this.writeTranscript(lines)
      this.liveRows = lines.length
    }
    this.drawFooter()
  }

  private finalizeAssistant(text: string): void {
    this.liveText += this.pendingLive
    this.pendingLive = ''
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    const streamed = this.liveText
    this.clearLiveArea()
    this.resetLive()
    const content = sanitize(text) || streamed
    if (content) {
      const lines = renderAssistant(content, this.layout(true))
      this.writeTranscript(lines)
      this.hasContent = true
    }
    this.drawFooter()
  }

  private async *observe(next: () => AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk> {
    for await (const chunk of next()) {
      if (chunk.type === 'text-delta') this.onTextDelta(chunk.text)
      yield chunk
    }
  }

  private insert(text: string): void {
    const clean = sanitize(text).replace(/\t/g, '    ')
    if (!clean) return
    this.input = this.input.slice(0, this.cursor) + clean + this.input.slice(this.cursor)
    this.cursor += clean.length
    this.redrawFooter()
  }

  private setInput(value: string): void {
    this.input = value
    this.cursor = value.length
    this.redrawFooter()
  }

  private backspace(): void {
    if (this.cursor === 0) return
    const before = Array.from(this.input.slice(0, this.cursor))
    const last = before.pop()
    if (!last) return
    this.input = before.join('') + this.input.slice(this.cursor)
    this.cursor -= last.length
    this.redrawFooter()
  }

  private deleteForward(): void {
    if (this.cursor >= this.input.length) return
    const [first] = Array.from(this.input.slice(this.cursor))
    if (!first) return
    this.input = this.input.slice(0, this.cursor) + this.input.slice(this.cursor + first.length)
    this.redrawFooter()
  }

  private moveCursor(direction: -1 | 1): void {
    if (direction < 0) {
      const before = Array.from(this.input.slice(0, this.cursor))
      const last = before.pop()
      if (last) this.cursor -= last.length
    } else {
      const [first] = Array.from(this.input.slice(this.cursor))
      if (first) this.cursor += first.length
    }
    this.redrawFooter()
  }

  private navigate(direction: -1 | 1): void {
    if (!this.history.length) return
    const next = Math.max(0, Math.min(this.history.length, this.historyIndex + direction))
    this.historyIndex = next
    this.setInput(next === this.history.length ? '' : this.history[next]!)
  }

  private submit(): void {
    const text = this.input.trim()
    this.input = ''
    this.cursor = 0
    if (!text && !this.pendingImages.length) {
      this.redrawFooter()
      return
    }
    if (text) {
      this.history.push(text)
      this.historyIndex = this.history.length
    }
    if (text.startsWith('/')) {
      this.command(text)
      return
    }
    const images = this.pendingImages
    this.pendingImages = []
    void this.runTurn(text, images)
  }

  private command(text: string): void {
    const [name] = text.split(/\s+/)
    if (name === '/help') {
      this.help()
      return
    }
    if (name === '/new' || name === '/clear') {
      this.pendingImages = []
      this.activate(this.log.newId(), [])
      return
    }
    if (name === '/resume' || name === '/sessions') {
      this.pendingImages = []
      this.resume(text)
      return
    }
    if (name === '/image') {
      const path = text.slice(name.length).trim()
      if (!path) {
        this.appendNotice('用法：/image <路径>')
        return
      }
      try {
        const image = loadImage(path)
        this.pendingImages.push(image)
        this.appendNotice(`已附加图片：${image.name ?? path}（共 ${this.pendingImages.length} 张）`)
      } catch (error) {
        this.appendNotice(error instanceof Error ? error.message : String(error), true)
      }
      return
    }
    if (name === '/quit') {
      this.quit(0)
      return
    }
    this.appendNotice(`未知命令 ${name}，输入 /help 查看可用命令`)
  }

  private help(): void {
    const layout = this.layout(true)
    const lines = [
      '可用命令：',
      '  /help    显示帮助',
      '  /new     新建会话',
      '  /resume  列出并切换会话（/resume <编号>）',
      '  /image   为下一条消息附加图片（/image <路径>）',
      '  /clear   新建会话（同 /new）',
      '  /quit    退出',
      '快捷键：enter 发送 · shift-enter 换行 · esc 中断 · ctrl-c 清空/退出 · ctrl-d 退出',
    ].flatMap((line) => wrap(line, layout.columns))
    this.appendLines(lines)
  }

  /** 绑定到指定会话：先落盘会话 id，再建 agent，最后整屏回放历史。 */
  private activate(id: string, events: readonly SessionEventInput[]): void {
    const old = this.agent
    this.ctx.agents.dispose(old.id)
    const session = this.ctx.sessions.create(events.length ? { seed: events } : {})
    this.log.track(session, id)
    this.agent = this.ctx.agents.create({
      session,
      ...(old.model ? { model: old.model } : {}),
      ...(old.maxStepsPerTurn === undefined ? {} : { maxStepsPerTurn: old.maxStepsPerTurn }),
      ...(old.preset ? { preset: old.preset } : {}),
    })
    this.sessionId = id
    this.error = undefined
    this.resetLive()
    this.clearScreenAndRedraw()
  }

  private resume(text: string): void {
    const sessions = this.log.list()
    const argument = text.split(/\s+/)[1]
    if (!argument) {
      if (!sessions.length) {
        this.appendNotice('还没有已保存的会话')
        return
      }
      const layout = this.layout(true)
      const lines = ['可恢复的会话：']
      for (const [index, item] of sessions.entries()) {
        const mark = item.id === this.sessionId ? '*' : ' '
        lines.push(
          `${mark} ${index + 1}. ${formatTime(item.updatedAt)}  ${item.title}  (${item.messages} 条)`,
        )
      }
      lines.push('/resume <编号> 切换 · /new 新建')
      this.appendLines(lines.flatMap((line) => wrap(line, layout.columns)))
      return
    }
    const index = Number(argument)
    const target: SavedSession | undefined = Number.isInteger(index) ? sessions[index - 1] : undefined
    if (!target) {
      this.appendNotice(`无效的会话编号 ${argument}`)
      return
    }
    if (target.id === this.sessionId) {
      this.appendNotice('已经是当前会话')
      return
    }
    this.activate(target.id, this.log.load(target.id))
    this.appendNotice(`已切换：${target.title}`)
  }

  private clearScreenAndRedraw(): void {
    this.write('\x1b[2J\x1b[H')
    this.footerAbove = 0
    this.footerRows = 0
    this.liveRows = 0
    this.hasContent = false
    this.separator = false
    this.drawHeader()
    this.drawHistory()
    this.redrawLiveAndFooter()
  }

  private async runTurn(prompt: string, images: readonly ImagePart[] = []): Promise<void> {
    if (this.avatarFrame !== 0) this.redrawAvatar(0)
    this.busy = true
    this.phase = 'generating'
    this.error = undefined
    this.step = 0
    this.toolName = undefined
    this.turnStarted = Date.now()
    this.controller = new AbortController()
    this.redrawFooter()
    try {
      await this.ctx.agentLoop.run(this.agent, prompt, {
        signal: this.controller.signal,
        images,
        ...planTurn(prompt, images.length, this.fresh ? 'always' : 'auto'),
      })
    } catch (error) {
      if (this.controller?.signal.aborted) {
        this.appendNotice('已中断，未完成的回复未写入会话')
      } else {
        const message =
          sanitize(error instanceof Error ? error.message : String(error)).split('\n')[0]?.trim() ||
          '未知错误'
        this.error = message
        this.appendNotice(message, true)
      }
    } finally {
      this.busy = false
      this.toolName = undefined
      this.controller = undefined
      this.redrawFooter()
    }
  }

  private abortTurn(): void {
    if (!this.controller || this.phase === 'aborting') return
    this.phase = 'aborting'
    this.redrawFooter()
    this.controller.abort()
  }

  private quit(code: number): void {
    if (this.closed) return
    this.close()
    process.exitCode = code
    this.resolveExit()
  }

  private close(): void {
    this.closed = true
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.ticker) clearInterval(this.ticker)
    stdin.off('keypress', this.onKey)
    stdout.off('resize', this.onResize)
    process.off('SIGINT', this.onSigint)
    for (const dispose of this.disposers) dispose()
    this.disposers.length = 0
    this.clearFooter()
    this.write(`${renderPanelBottom(this.layout())}\n`)
    this.write('\x1b[<u\x1b[?2004l\x1b[?25h')
    stdin.setRawMode(false)
    stdin.pause()
  }
}

export async function runTui(
  ctx: Context,
  agent: Agent,
  model: string,
  log: SessionLog,
  sessionId: string,
  fresh = false,
): Promise<void> {
  await new Tui(ctx, agent, model, log, sessionId, fresh).run()
}
