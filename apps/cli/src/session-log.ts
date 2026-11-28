/**
 * 交互式会话的分文件磁盘日志：`.cordis/sessions/<id>.jsonl`，每行一个已提交事件。
 *
 * `SessionLog` 同一时间只记录一个会话；切换会话时重新 `track()`。
 * 写失败后关闭持久化，不影响正在进行的对话。
 *
 * @module @coridis/cli/session-log
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Session, SessionEvent, SessionEventInput } from '@coridis/core'
import type { Context } from 'cordis'

/** 会话日志目录，相对于当前工作区。 */
export const SESSION_LOG_DIR = '.cordis/sessions'

export interface SavedSession {
  readonly id: string
  readonly title: string
  readonly messages: number
  /** 文件最后写入时间（Unix 毫秒）。 */
  readonly updatedAt: number
}

/** 读取日志；文件不存在返回空，崩溃留下的半行跳过。 */
export function loadSessionEvents(path: string): SessionEventInput[] {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return []
  }
  const events: SessionEventInput[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const { seq: _seq, at: _at, ...event } = JSON.parse(line) as SessionEvent
      if (typeof event.type === 'string') events.push(event)
    } catch {
      // 忽略半行。
    }
  }
  return events
}

function summarize(events: readonly SessionEventInput[]): string {
  for (const event of events) {
    if (event.type !== 'user/message') continue
    const text = event.message.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('')
      .replace(/\s+/g, ' ')
      .trim()
    if (text) return text.length > 40 ? `${text.slice(0, 40)}…` : text
  }
  return '(无消息)'
}

export class SessionLog {
  private current: Session | undefined
  private currentPath: string | undefined
  private writable = true

  constructor(
    ctx: Context,
    private readonly dir = SESSION_LOG_DIR,
  ) {
    ctx.on('session/event', (session, event) => this.append(session, event))
  }

  newId(): string {
    return randomUUID()
  }

  /** 最近更新的会话在前。 */
  list(): SavedSession[] {
    let names: string[]
    try {
      names = readdirSync(this.dir)
    } catch {
      return []
    }
    const sessions: SavedSession[] = []
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const id = name.slice(0, -'.jsonl'.length)
      const path = this.pathOf(id)
      let updatedAt: number
      try {
        updatedAt = statSync(path).mtimeMs
      } catch {
        continue
      }
      const events = loadSessionEvents(path)
      if (!events.length) continue
      sessions.push({
        id,
        title: summarize(events),
        messages: events.filter((event) => event.type === 'user/message').length,
        updatedAt,
      })
    }
    return sessions.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  latest(): SavedSession | undefined {
    return this.list()[0]
  }

  load(id: string): SessionEventInput[] {
    return loadSessionEvents(this.pathOf(id))
  }

  /** 开始把 `session` 的新事件写入 `id` 对应的文件。 */
  track(session: Session, id: string): void {
    this.current = session
    this.currentPath = this.pathOf(id)
    this.writable = true
    try {
      mkdirSync(this.dir, { recursive: true })
    } catch {
      this.writable = false
    }
  }

  private append(session: Session, event: SessionEvent): void {
    if (session !== this.current || !this.currentPath || !this.writable) return
    try {
      appendFileSync(this.currentPath, `${JSON.stringify(event)}\n`)
    } catch {
      this.writable = false
    }
  }

  private pathOf(id: string): string {
    return join(this.dir, `${id}.jsonl`)
  }
}
