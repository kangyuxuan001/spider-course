/**
 * 默认 turn/step 循环。
 *
 * 一个 turn 由若干 step 组成：组装 prompt → 调 `ctx.llm` → 写 assistant 事件 →
 * 执行工具调用；没有工具调用时结束 turn。并发策略属于注册项，不属于本循环。
 *
 * @module @coridis/core/agent-loop
 */

import { Context, Service } from 'cordis'
import z from 'schemastery'
import type { Agent } from './agent.ts'
import type { SessionEvent } from './session.ts'

export interface RunOptions {
  readonly signal?: AbortSignal
  /** 覆盖 `Config.maxStepsPerTurn`。 */
  readonly maxSteps?: number
}

export interface TurnResult {
  readonly turnId: string
  readonly steps: number
  readonly events: readonly SessionEvent[]
  /** 循环因步数上限停止时为 true。 */
  readonly truncated: boolean
}

export interface AgentLoopConfig {
  readonly maxStepsPerTurn?: number
}

export const AgentLoopConfig: z<AgentLoopConfig> = z.object({
  maxStepsPerTurn: z.natural().default(32),
})

declare module 'cordis' {
  interface Context {
    agentLoop: AgentLoop
  }

  interface Events {
    /**
     * 每轮开始前；返回的 text 作为本轮用户消息。
     * @mode waterfall
     */
    'agent/prompt'(text: string, agent: Agent): string | Promise<string>

    /**
     * turn 结束（正常或截断）。
     * @mode emit
     */
    'agent/turn-end'(agent: Agent, result: TurnResult): void
  }
}

export class AgentLoop extends Service {
  static inject = ['sessions', 'systemPrompt', 'tools', 'llm', 'agents']
  static Config = AgentLoopConfig

  constructor(ctx: Context, _config: AgentLoopConfig = {}) {
    super(ctx, 'agentLoop')
  }

  /** 运行一个 turn，返回本 turn 新增的事件。 */
  run(_agent: Agent, _prompt: string, _options: RunOptions = {}): Promise<TurnResult> {
    throw new Error('@coridis/core: AgentLoop.run() is not implemented')
  }
}
