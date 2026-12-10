/**
 * Agent 句柄与注册表。
 *
 * Agent 是「一个会话 + 一个模型 + 一个 loop」的绑定；loop 由 `agent-loop` 包
 * 提供，本文件只定义句柄形状与按 id 查找。
 *
 * @module @coridis/core/agent
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from 'cordis'
import type { Session } from './session.ts'
import type { SystemPrompt } from './system-prompt.ts'
import type { ToolsService } from './tools.ts'

export type AgentId = string & { readonly __brand: 'AgentId' }

/**
 * Agent 绑定的一组能力。`@coridis/preset` 提供它；没有 preset 时回退到根
 * context 的 systemPrompt / tools，保持 `@coridis/core` 单独可用。
 */
export interface AgentPresetBinding {
  readonly preset: string
  /** 面向用户的名称；由 preset 声明，缺省时展示层不显示自我介绍。 */
  readonly agentName?: string
  readonly tools: ToolsService
  readonly systemPrompt: SystemPrompt
}

interface PresetResolver {
  resolve(id?: string): AgentPresetBinding
}

export interface AgentOptions {
  readonly session: Session
  readonly model?: string
  readonly maxStepsPerTurn?: number
  /** 选择 preset；缺省用注册表的默认 preset。 */
  readonly preset?: string
}

export interface Agent extends AgentPresetBinding {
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

  private readonly agents = new Map<string, Agent>()

  constructor(ctx: Context) {
    super(ctx, 'agents')
  }

  create(options: AgentOptions): Agent {
    const resolver = (this.ctx as unknown as {
      get(name: string): PresetResolver | undefined
    }).get('presets')
    const binding: AgentPresetBinding = resolver
      ? resolver.resolve(options.preset)
      : { preset: 'default', tools: this.ctx.tools, systemPrompt: this.ctx.systemPrompt }
    const agent: Agent = {
      id: randomUUID() as AgentId,
      session: options.session,
      model: options.model,
      maxStepsPerTurn: options.maxStepsPerTurn,
      ...binding,
    }
    this.agents.set(agent.id, agent)
    this.ctx.emit('agent/created', agent)
    return agent
  }

  get(id: AgentId): Agent | undefined {
    return this.agents.get(id)
  }

  list(): readonly Agent[] {
    return [...this.agents.values()]
  }

  dispose(id: AgentId): void {
    const agent = this.agents.get(id)
    if (!agent) return
    this.agents.delete(id)
    this.ctx.emit('agent/disposed', agent)
  }
}
