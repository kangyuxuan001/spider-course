/**
 * 会话日志：追加式事件与内存 store。
 *
 * 日志是模型上下文的唯一来源；`deriveMessages()` 只能从已提交事件投影。
 *
 * @module @coridis/core/session
 */

import { randomUUID } from 'node:crypto'
import type { ImagePart } from '@coridis/llm'
import { Context, Service } from 'cordis'

/** 一次会话的稳定标识。 */
export type SessionId = string & { readonly __brand: 'SessionId' }

export interface TextBlock {
  readonly type: 'text'
  readonly text: string
}

export type ImageBlock = ImagePart

export interface ToolCallBlock {
  readonly type: 'tool-call'
  readonly callId: string
  readonly name: string
  readonly arguments: string
}

export interface ToolResultBlock {
  readonly type: 'tool-result'
  readonly callId: string
  readonly content: string
  readonly isError?: boolean
}

export type ContentBlock = TextBlock | ImageBlock | ToolCallBlock | ToolResultBlock

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool'

export interface SessionMessage {
  readonly role: MessageRole
  readonly content: readonly ContentBlock[]
}

interface SessionEventBase {
  /** 会话内单调递增的序号，从 1 开始。 */
  readonly seq: number
  /** 写入时间（Unix 毫秒）。 */
  readonly at: number
}

export interface TurnStartEvent extends SessionEventBase {
  readonly type: 'turn/start'
  readonly turnId: string
}

export interface StepStartEvent extends SessionEventBase {
  readonly type: 'step/start'
  readonly stepId: string
}

export interface UserMessageEvent extends SessionEventBase {
  readonly type: 'user/message'
  readonly message: SessionMessage
}

export interface AssistantMessageEvent extends SessionEventBase {
  readonly type: 'assistant/message'
  readonly message: SessionMessage
}

export interface ToolCallEvent extends SessionEventBase {
  readonly type: 'tool/call'
  readonly callId: string
  readonly name: string
  readonly arguments: string
}

export interface ToolResultEvent extends SessionEventBase {
  readonly type: 'tool/result'
  readonly callId: string
  readonly content: string
  readonly isError: boolean
}

export interface StepEndEvent extends SessionEventBase {
  readonly type: 'step/end'
  readonly stepId: string
}

export interface TurnEndEvent extends SessionEventBase {
  readonly type: 'turn/end'
  readonly turnId: string
}

export type SessionEvent =
  | TurnStartEvent
  | StepStartEvent
  | UserMessageEvent
  | AssistantMessageEvent
  | ToolCallEvent
  | ToolResultEvent
  | StepEndEvent
  | TurnEndEvent

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** append 的输入：seq 与 at 由 store 分配。 */
export type SessionEventInput = DistributiveOmit<SessionEvent, 'seq' | 'at'>

export interface Session {
  readonly id: SessionId
  readonly events: readonly SessionEvent[]
  append(input: SessionEventInput): SessionEvent
}

declare module 'cordis' {
  interface Context {
    sessions: SessionStore
  }

  interface Events {
    /**
     * 会话事件已提交。监听器只能观察。
     * @mode emit
     */
    'session/event'(session: Session, event: SessionEvent): void

    /**
     * 新会话已创建，尚未接受任何 turn。
     * @mode emit
     */
    'session/created'(session: Session): void
  }
}

export interface CreateSessionOptions {
  /** 预置事件，用于 fork 或恢复；seq 会在写入时重新编号。 */
  readonly seed?: readonly SessionEventInput[]
}

class SessionImpl implements Session {
  readonly events: SessionEvent[] = []

  constructor(
    readonly id: SessionId,
    private readonly store: SessionStore,
  ) {}

  append(input: SessionEventInput): SessionEvent {
    return this.store.append(this, input)
  }
}

export class SessionStore extends Service {
  private readonly sessions = new Map<string, SessionImpl>()

  constructor(ctx: Context) {
    super(ctx, 'sessions')
  }

  create(options: CreateSessionOptions = {}): Session {
    const session = new SessionImpl(randomUUID() as SessionId, this)
    this.sessions.set(session.id, session)
    for (const event of options.seed ?? []) this.append(session, event)
    this.ctx.emit('session/created', session)
    return session
  }

  open(id: SessionId): Session {
    const session = this.sessions.get(id)
    if (!session) throw new Error(`@coridis/core: unknown session '${id}'`)
    return session
  }

  list(): readonly Session[] {
    return [...this.sessions.values()]
  }

  append(session: Session, event: SessionEventInput): SessionEvent {
    const impl = session as SessionImpl
    const committed = { ...event, seq: impl.events.length + 1, at: Date.now() } as SessionEvent
    impl.events.push(committed)
    this.ctx.emit('session/event', impl, committed)
    return committed
  }

  /** 从日志投影模型历史；实现必须是纯函数。 */
  deriveMessages(session: Session): readonly SessionMessage[] {
    const messages: SessionMessage[] = []
    for (const event of session.events) {
      if (event.type === 'user/message' || event.type === 'assistant/message') {
        messages.push(event.message)
      } else if (event.type === 'tool/result') {
        messages.push({
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              callId: event.callId,
              content: event.content,
              ...(event.isError ? { isError: true } : {}),
            },
          ],
        })
      }
    }
    // 只保留最近几张图片；旧图片换成文字占位，避免每步重发大量 base64 撑爆上下文。
    const imageIndexes: number[] = []
    messages.forEach((message, index) => {
      if (message.role === 'user' && message.content.some((part) => part.type === 'image')) {
        imageIndexes.push(index)
      }
    })
    const keep = new Set(imageIndexes.slice(-3))
    return messages.map((message, index) => {
      if (!imageIndexes.includes(index) || keep.has(index)) return message
      return {
        role: message.role,
        content: message.content.map((part) =>
          part.type === 'image' ? ({ type: 'text', text: '[earlier image omitted]' } as const) : part,
        ),
      }
    })
  }
}
