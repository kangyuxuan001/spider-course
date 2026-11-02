/**
 * 会话日志：追加式事件与内存 store。
 *
 * 日志是模型上下文的唯一来源；`deriveMessages()` 只能从已提交事件投影。
 *
 * @module @coridis/core/session
 */

import { Context, Service } from 'cordis'

/** 一次会话的稳定标识。 */
export type SessionId = string & { readonly __brand: 'SessionId' }

export interface TextBlock {
  readonly type: 'text'
  readonly text: string
}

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

export type ContentBlock = TextBlock | ToolCallBlock | ToolResultBlock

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
  readonly seed?: readonly SessionEvent[]
}

export class SessionStore extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sessions')
  }

  create(_options: CreateSessionOptions = {}): Session {
    throw new Error('@coridis/core: SessionStore.create() is not implemented')
  }

  open(_id: SessionId): Session {
    throw new Error('@coridis/core: SessionStore.open() is not implemented')
  }

  list(): readonly Session[] {
    throw new Error('@coridis/core: SessionStore.list() is not implemented')
  }

  append(_session: Session, _event: SessionEventInput): SessionEvent {
    throw new Error('@coridis/core: SessionStore.append() is not implemented')
  }

  /** 从日志投影模型历史；实现必须是纯函数。 */
  deriveMessages(_session: Session): readonly SessionMessage[] {
    throw new Error('@coridis/core: SessionStore.deriveMessages() is not implemented')
  }
}
