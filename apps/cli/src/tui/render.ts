/** 会话事件与 TUI 片段到终端行的纯函数。 */

import type { SessionEvent, SessionMessage } from '@coridis/core'
import type { Theme } from './theme.ts'
import {
  charWidth,
  resultSummary,
  sanitize,
  stripAnsi,
  summarizeArgs,
  truncate,
  truncateLeft,
  visibleWidth,
  wrapBlock,
} from './format.ts'

export interface Layout {
  readonly columns: number
  readonly theme: Theme
}

function messageText(message: SessionMessage): string {
  const text = message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('')
  const images = message.content
    .filter((part) => part.type === 'image')
    .map((part) => `[image: ${part.name ?? 'image'}]`)
    .join('\n')
  return sanitize([text, images].filter(Boolean).join('\n'))
}

export function renderHeader(model: string, cwd: string, layout: Layout): string {
  const width = Math.max(1, layout.columns - 1)
  const lead = `dsh 0.0.0 · ${sanitize(model)} · `
  const room = width - visibleWidth(lead)
  const dir = room > 1 ? truncateLeft(sanitize(cwd), room) : ''
  return truncate(`${lead}${dir}`, width)
}

export function renderPanelTop(title: string, layout: Layout, face?: string): string {
  const label = truncate(` ${face ? `${face} ` : ''}${title} `, Math.max(0, layout.columns - 4))
  const fill = Math.max(0, layout.columns - 4 - visibleWidth(label))
  const paint = face ? layout.theme.accent : layout.theme.dim
  return `${layout.theme.dim('┌─')}${paint(label)}${layout.theme.dim(`${'─'.repeat(fill)}┐`)}`
}

export function renderPanelBottom(layout: Layout): string {
  return layout.theme.dim(`└${'─'.repeat(Math.max(0, layout.columns - 3))}┘`)
}

export function renderPanelLine(text: string, layout: Layout): string {
  const inner = Math.max(0, layout.columns - 5)
  const fitted = visibleWidth(text) <= inner ? text : truncate(stripAnsi(text), inner)
  const pad = ' '.repeat(Math.max(0, inner - visibleWidth(fitted)))
  return `${layout.theme.dim('│')} ${fitted}${pad} ${layout.theme.dim('│')}`
}

export function renderUser(text: string, layout: Layout): string[] {
  if (!text) return []
  return wrapBlock(text, layout.columns, `${layout.theme.accent('›')} `, '  ')
}

export function renderAssistant(text: string, layout: Layout): string[] {
  if (!text) return []
  return wrapBlock(text, layout.columns, '• ', '  ')
}

/** 进入交互界面时的自我介绍；名称来自 preset。 */
export function renderIntro(name: string, layout: Layout): string[] {
  return renderAssistant(`我是 ${sanitize(name)}，可以帮你搜索网页、读取文件并回答问题。`, layout)
}

export function renderToolCall(name: string, args: string, layout: Layout): string[] {
  const safeName = sanitize(name)
  const inline = `  ↳ ${safeName}`
  if (visibleWidth(inline) >= layout.columns) {
    return [truncate(inline, layout.columns)]
  }
  const summary = sanitize(summarizeArgs(args))
  const room = layout.columns - visibleWidth(inline) - 1
  const suffix = summary ? ` ${layout.theme.dim(truncate(summary, Math.max(0, room)))}` : ''
  return [`  ${layout.theme.accent('↳')} ${layout.theme.accent(safeName)}${suffix}`]
}

export function renderToolResult(content: string, isError: boolean, layout: Layout): string[] {
  const { line, extra } = resultSummary(content)
  const marker = isError ? layout.theme.danger('✗') : layout.theme.success('✓')
  const extraText = extra > 0 ? ` (+${extra} 行)` : ''
  const room = Math.min(120, layout.columns - 6 - visibleWidth(extraText) - 2)
  const body = truncate(line || '(空)', Math.max(0, room))
  const painted = isError ? layout.theme.danger(body) : layout.theme.dim(body)
  return [`    ${layout.theme.dim('└')} ${painted}${layout.theme.dim(extraText)} ${marker}`]
}

export function renderNotice(text: string, layout: Layout, danger = false): string[] {
  const paint = danger ? layout.theme.danger : layout.theme.warning
  return wrapBlock(sanitize(text), layout.columns, `${paint('!')} `, '  ')
}

export function renderStatus(
  glyph: string,
  text: string,
  meta: string | undefined,
  layout: Layout,
  danger = false,
): string {
  const paint = danger ? layout.theme.danger : layout.theme.accent
  const width = Math.max(1, layout.columns - 1)
  const metaWidth = meta ? visibleWidth(meta) : 0
  const room = width - visibleWidth(glyph) - 1 - (meta ? metaWidth + 2 : 0)
  const label = truncate(sanitize(text), Math.max(0, room))
  const left = `${paint(glyph)} ${paint(label)}`
  if (!meta) return left
  const pad = Math.max(1, width - visibleWidth(left) - metaWidth)
  return `${left}${' '.repeat(pad)}${layout.theme.dim(meta)}`
}

export interface InputLayout {
  readonly lines: string[]
  readonly row: number
  readonly column: number
}

/** 计算输入框的显示行与光标位置；保留显式换行并按宽度折行。 */
export function layoutInput(value: string, cursor: number, layout: Layout): InputLayout {
  const limit = Math.max(1, layout.columns - 2)
  const contents: string[] = []
  let current = ''
  let used = 0
  let row = 0
  let cursorRow = 0
  let cursorColumn = 0

  let index = 0
  for (const char of value) {
    if (index === cursor) {
      cursorRow = row
      cursorColumn = used
    }
    if (char === '\n') {
      contents.push(current)
      current = ''
      used = 0
      row += 1
      index += 1
      continue
    }
    const size = charWidth(char)
    if (used + size > limit && used > 0) {
      contents.push(current)
      current = ''
      used = 0
      row += 1
    }
    current += char
    used += size
    index += char.length
  }
  if (cursor >= value.length) {
    cursorRow = row
    cursorColumn = used
  }
  contents.push(current)

  const lines = contents.map((line, index) =>
    index === 0 ? `${layout.theme.accent('›')} ${line}` : `  ${line}`,
  )
  return { lines, row: cursorRow, column: cursorColumn + 2 }
}

export function renderHints(layout: Layout): string {
  const text =
    layout.columns < 40
      ? 'enter · shift-enter · /help'
      : layout.columns < 100
        ? 'enter 发送 · shift-enter 换行 · esc 中断 · /help'
        : 'enter 发送 · shift-enter 换行 · esc 中断 · ctrl-c 清空/退出 · /help'
  return layout.theme.dim(truncate(text, Math.max(1, layout.columns - 1)))
}

export function renderEvent(event: SessionEvent, layout: Layout): string[] {
  switch (event.type) {
    case 'user/message':
      return renderUser(messageText(event.message), layout)
    case 'assistant/message':
      return renderAssistant(messageText(event.message), layout)
    case 'tool/call':
      return renderToolCall(event.name, event.arguments, layout)
    case 'tool/result':
      return renderToolResult(event.content, event.isError, layout)
    default:
      return []
  }
}
