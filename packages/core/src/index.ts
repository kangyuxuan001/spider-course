/**
 * `@coridis/core` —— 会话、prompt、工具、agent、默认循环。
 *
 * 作为 group plugin 挂载五个 Service：
 * `ctx.sessions`、`ctx.systemPrompt`、`ctx.tools`、`ctx.agents`、`ctx.agentLoop`。
 * 每个 Service 的契约在各自文件顶部；本文件只负责组合与配置分发。
 *
 * @module @coridis/core
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import { SessionStore } from './session.ts'
import { SystemPrompt } from './system-prompt.ts'
import { ToolsService } from './tools.ts'
import { AgentRegistry } from './agent.ts'
import { AgentLoop } from './agent-loop.ts'

export const name = 'core'

export interface Config {
  /** 身份前缀，固定放在系统提示最前面。 */
  personaPrefix: string
  /** 单个 turn 内允许的最大 step 数。 */
  maxStepsPerTurn: number
  /** 每轮第一个 step 强制调用的工具名；缺省不强制。 */
  firstStepTool?: string
}

export const Config: z<Config> = z.object({
  personaPrefix: z.string().default('You are a helpful software engineer assistant.'),
  maxStepsPerTurn: z.natural().default(32),
  firstStepTool: z.string(),
})

export function apply(ctx: Context, config: Config): void {
  ctx.plugin(SessionStore)
  ctx.plugin(SystemPrompt, { personaPrefix: config.personaPrefix })
  ctx.plugin(ToolsService)
  ctx.plugin(AgentRegistry)
  ctx.plugin(AgentLoop, {
    maxStepsPerTurn: config.maxStepsPerTurn,
    ...(config.firstStepTool ? { firstStepTool: config.firstStepTool } : {}),
  })
}

export * from './session.ts'
export * from './system-prompt.ts'
export * from './tools.ts'
export * from './agent.ts'
export * from './agent-loop.ts'
