/**
 * Agent 句柄与注册表。
 *
 * Agent 是「一个会话 + 一个模型 + 一个 loop」的绑定；loop 由 `agent-loop` 包
 * 提供，本文件只定义句柄形状与按 id 查找。
 *
 * @module @coridis/core/agent
 */

import { Context, Service } from 'cordis'
import type { Session } from './session.ts'

export type AgentId = string & { readonly __brand: 'AgentId' }

export interface AgentOptions {
  readonly session: Session
  readonly model?: string
  readonly maxStepsPerTurn?: number
}

export interface Agent {
  readonly id: AgentId
  readonly session: Session
  readonly model: string | undefined
  readonly maxStepsPerTurn: number | undefined
}

declare module 'cordis' {
  interface Context {
    agents: AgentRegistry
  }

  interface Events {
    /**
     * Agent 已创建，此时尚未开始第一个 turn。
     * @mode emit
     */
    'agent/created'(agent: Agent): void

    /**
     * Agent 已释放；会话本身仍可继续被打开。
     * @mode emit
     */
    'agent/disposed'(agent: Agent): void
  }
}

export class AgentRegistry extends Service {
  static inject = ['sessions']

  constructor(ctx: Context) {
    super(ctx, 'agents')
  }

  create(_options: AgentOptions): Agent {
    throw new Error('@coridis/core: AgentRegistry.create() is not implemented')
  }

  get(_id: AgentId): Agent | undefined {
    throw new Error('@coridis/core: AgentRegistry.get() is not implemented')
  }

  list(): readonly Agent[] {
    throw new Error('@coridis/core: AgentRegistry.list() is not implemented')
  }

  dispose(_id: AgentId): void {
    throw new Error('@coridis/core: AgentRegistry.dispose() is not implemented')
  }
}
