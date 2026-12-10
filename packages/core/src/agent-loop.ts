/**
 * 默认 turn/step 循环。
 *
 * 一个 turn 由若干 step 组成：组装 prompt → 调 `ctx.llm` → 写 assistant 事件 →
 * 执行工具调用；没有工具调用时结束 turn。并发策略属于注册项，不属于本循环。
 *
 * @module @coridis/core/agent-loop
 */

import { randomUUID } from 'node:crypto'
import type { ImagePart } from '@coridis/llm'
import { Context, Service } from 'cordis'
import z from 'schemastery'
import type { Agent } from './agent.ts'
import type { ContentBlock, SessionEvent, SessionEventInput } from './session.ts'
import type { ToolResult } from './tools.ts'

export interface RunOptions {
  readonly signal?: AbortSignal
  /** 覆盖 `Config.maxStepsPerTurn`。 */
  readonly maxSteps?: number
  /** 附加到本轮用户消息的图片。 */
  readonly images?: readonly ImagePart[]
  /** 覆盖本轮第一步强制的工具；`null` 表示不强制。 */
  readonly firstStepTool?: string | null
  /** 本轮 `web_search` 调用上限；undefined 不限制。 */
  readonly maxSearches?: number
  /** 本轮 `web_fetch` 调用上限；undefined 不限制。 */
  readonly maxFetches?: number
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
  /** 每个 turn 的第一次模型请求强制调用的工具；该工具不可用时忽略。 */
  readonly firstStepTool?: string
}

export const AgentLoopConfig: z<AgentLoopConfig> = z.object({
  maxStepsPerTurn: z.natural().default(32),
  firstStepTool: z.string(),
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
    'agent/prompt'(
      text: string,
      agent: Agent,
      next: () => string | Promise<string>,
    ): string | Promise<string>

    /**
     * turn 结束（正常或截断）。
     * @mode emit
     */
    'agent/turn-end'(agent: Agent, result: TurnResult): void
  }
}

interface PendingToolCall {
  callId: string
  name: string
  arguments: string
}

export class AgentLoop extends Service {
  static inject = ['sessions', 'systemPrompt', 'tools', 'llm', 'agents']
  static Config = AgentLoopConfig

  private readonly maxStepsPerTurn: number
  private readonly firstStepTool: string | undefined

  constructor(ctx: Context, config: AgentLoopConfig = {}) {
    super(ctx, 'agentLoop')
    this.maxStepsPerTurn = config.maxStepsPerTurn ?? 32
    this.firstStepTool = config.firstStepTool
  }

  /** 运行一个 turn，返回本 turn 新增的事件。 */
  async run(agent: Agent, prompt: string, options: RunOptions = {}): Promise<TurnResult> {
    const session = agent.session
    const signal = options.signal ?? new AbortController().signal
    const turnId = randomUUID()
    const maxSteps = options.maxSteps ?? agent.maxStepsPerTurn ?? this.maxStepsPerTurn
    const firstStepTool =
      options.firstStepTool === undefined ? this.firstStepTool : (options.firstStepTool ?? undefined)
    const events: SessionEvent[] = []
    let steps = 0
    let searches = 0
    let fetches = 0
    let truncated = maxSteps <= 0
    let pendingWork = false

    const append = (input: SessionEventInput): SessionEvent => {
      const event = this.ctx.sessions.append(session, input)
      events.push(event)
      return event
    }

    append({ type: 'turn/start', turnId })
    const text = await this.ctx.waterfall('agent/prompt', prompt, agent, () => prompt)
    const content: ContentBlock[] = []
    if (text) content.push({ type: 'text', text })
    for (const image of options.images ?? []) content.push(image)
    append({ type: 'user/message', message: { role: 'user', content } })

    try {
      while (steps < maxSteps) {
        if (signal.aborted) {
          truncated = true
          break
        }
        steps += 1
        const stepId = randomUUID()
        append({ type: 'step/start', stepId })

        const assembly = await agent.systemPrompt.assemble({ signal, agent })
        const messages = this.ctx.sessions.deriveMessages(session)
        const calls = new Map<number, PendingToolCall>()
        let assistantText = ''
        const forcedTool = steps === 1 && firstStepTool
          && assembly.tools.some((tool) => tool.name === firstStepTool)
          ? firstStepTool
          : undefined

        try {
          for await (const chunk of this.ctx.llm.stream({
            ...(agent.model ? { model: agent.model } : {}),
            system: assembly.text,
            messages,
            tools: assembly.tools,
            ...(forcedTool ? { toolChoice: { name: forcedTool } } : {}),
            signal,
          })) {
            if (chunk.type === 'text-delta') {
              assistantText += chunk.text
            } else if (chunk.type === 'tool-call-delta') {
              const call = calls.get(chunk.index) ?? { callId: '', name: '', arguments: '' }
              if (chunk.callId) call.callId = chunk.callId
              if (chunk.name) call.name = chunk.name
              if (chunk.argumentsDelta) call.arguments += chunk.argumentsDelta
              calls.set(chunk.index, call)
            }
          }
        } catch (error) {
          if (!signal.aborted) throw error
        }

        if (signal.aborted) {
          // 截止时间或 SIGINT：保留已收到的文本，不再执行不完整的工具调用。
          append({
            type: 'assistant/message',
            message: {
              role: 'assistant',
              content: assistantText ? [{ type: 'text', text: assistantText }] : [],
            },
          })
          truncated = true
          break
        }

        const content: ContentBlock[] = []
        if (assistantText) content.push({ type: 'text', text: assistantText })
        const toolCalls = [...calls.entries()]
          .sort(([a], [b]) => a - b)
          .map(([index, call]) => ({ ...call, callId: call.callId || `call-${stepId}-${index}` }))
          .filter((call) => call.name)
        for (const call of toolCalls) {
          content.push({
            type: 'tool-call',
            callId: call.callId,
            name: call.name,
            arguments: call.arguments,
          })
        }
        append({ type: 'assistant/message', message: { role: 'assistant', content } })
        for (const call of toolCalls) {
          append({ type: 'tool/call', callId: call.callId, name: call.name, arguments: call.arguments })
        }

        if (!toolCalls.length) {
          pendingWork = false
          append({ type: 'step/end', stepId })
          break
        }

        for (const call of toolCalls) {
          let result: ToolResult
          const limit = call.name === 'web_search'
            ? options.maxSearches
            : call.name === 'web_fetch'
              ? options.maxFetches
              : undefined
          const used = call.name === 'web_search' ? searches : call.name === 'web_fetch' ? fetches : 0
          if (limit !== undefined && used >= limit) {
            result = {
              content: `本轮 ${call.name} 已达到上限（${limit} 次）；请基于已有信息回答，不要继续调用。`,
            }
          } else {
            if (call.name === 'web_search') searches += 1
            else if (call.name === 'web_fetch') fetches += 1
            try {
              let args: unknown
              try {
                args = call.arguments ? JSON.parse(call.arguments) : {}
              } catch {
                throw new Error(`invalid JSON arguments for tool '${call.name}'`)
              }
              result = await agent.tools.execute(call.name, args, {
                signal,
                callId: call.callId,
                agent,
              })
            } catch (error) {
              result = { content: error instanceof Error ? error.message : String(error), isError: true }
            }
          }
          append({
            type: 'tool/result',
            callId: call.callId,
            content: result.content,
            isError: result.isError ?? false,
          })
        }

        pendingWork = true
        append({ type: 'step/end', stepId })
      }
      if (pendingWork) truncated = true
    } catch (error) {
      if (!signal.aborted) throw error
      truncated = true
    } finally {
      append({ type: 'turn/end', turnId })
      const result: TurnResult = { turnId, steps, events, truncated }
      this.ctx.emit('agent/turn-end', agent, result)
    }

    return { turnId, steps, events, truncated }
  }
}
