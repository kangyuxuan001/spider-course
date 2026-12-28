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
import type { ContentBlock, SessionEvent, SessionEventInput, SessionMessage } from './session.ts'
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
  /** 到达该毫秒数后不再执行工具，只发一次收尾请求让模型基于已有证据作答。 */
  readonly softDeadlineMs?: number
  /** 到达该毫秒数后不再发起新的模型请求或工具调用；不打断在途请求。 */
  readonly hardDeadlineMs?: number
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

/** 同参调用签名：对象参数按 key 排序，避免键顺序不同导致缓存失效。 */
function argsKey(args: string): string {
  try {
    const value = JSON.parse(args) as unknown
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const sorted = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
        a.localeCompare(b),
      )
      return JSON.stringify(Object.fromEntries(sorted))
    }
  } catch {
    // 非法 JSON 交给后面工具执行阶段的报错处理。
  }
  return args.trim()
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
    const started = Date.now()
    const hardDeadlineMs = options.hardDeadlineMs
    const expired = (): boolean => hardDeadlineMs !== undefined && Date.now() - started >= hardDeadlineMs
    let steps = 0
    let searches = 0
    let fetches = 0
    let truncated = maxSteps <= 0
    let pendingWork = false
    const toolCounts = new Map<string, number>()
    const resultCache = new Map<string, ToolResult>()

    const append = (input: SessionEventInput): SessionEvent => {
      const event = this.ctx.sessions.append(session, input)
      events.push(event)
      return event
    }

    // 平台偶发空响应：收尾请求没拿到文本时追加纯文本指令重试，最多两次；已过截止时间则不再发。
    const finalTextRetry = async (system: string, messages: readonly SessionMessage[]): Promise<string> => {
      const msgs: SessionMessage[] = [
        ...messages,
        {
          role: 'user',
          content: [{ type: 'text', text: 'Do not call any tools. Output the final answer as plain text now.' }],
        },
      ]
      let text = ''
      for (let attempt = 0; attempt < 2 && !text.trim(); attempt += 1) {
        if (signal.aborted || expired()) break
        try {
          for await (const chunk of this.ctx.llm.stream({
            ...(agent.model ? { model: agent.model } : {}),
            system,
            messages: msgs,
            tools: [],
            signal,
          })) {
            if (chunk.type === 'text-delta') text += chunk.text
          }
        } catch (error) {
          if (!signal.aborted) throw error
        }
      }
      return text
    }

    append({ type: 'turn/start', turnId })
    const text = await this.ctx.waterfall('agent/prompt', prompt, agent, () => prompt)
    const content: ContentBlock[] = []
    if (text) content.push({ type: 'text', text })
    for (const image of options.images ?? []) content.push(image)
    append({ type: 'user/message', message: { role: 'user', content } })

    try {
      while (steps < maxSteps) {
        if (signal.aborted || expired()) {
          truncated = true
          break
        }
        steps += 1
        const stepId = randomUUID()
        append({ type: 'step/start', stepId })

        // 软截止时间后只发一次不带工具的收尾请求，避免硬截止时打断在途的 HTTPS 连接。
        const wrapping =
          options.softDeadlineMs !== undefined && Date.now() - started >= options.softDeadlineMs
        const assembly = await agent.systemPrompt.assemble({ signal, agent })
        const messages = this.ctx.sessions.deriveMessages(session)
        const calls = new Map<number, PendingToolCall>()
        let assistantText = ''
        const hiddenTools: string[] = []
        const offeredTools = wrapping
          ? []
          : assembly.tools.filter((tool) => {
              const limit = agent.tools.get(tool.name)?.definition.maxCallsPerTurn
              if (limit === undefined || (toolCounts.get(tool.name) ?? 0) < limit) return true
              hiddenTools.push(tool.name)
              return false
            })
        const forcedTool = !wrapping && steps === 1 && firstStepTool
          && offeredTools.some((tool) => tool.name === firstStepTool)
          ? firstStepTool
          : undefined

        const budget = wrapping
          ? []
          : offeredTools.flatMap((tool) => {
              const limit = agent.tools.get(tool.name)?.definition.maxCallsPerTurn
              if (limit === undefined) return []
              const left = Math.max(0, limit - (toolCounts.get(tool.name) ?? 0))
              return [`${tool.name} ${left}/${limit}`]
            })
        const limitNote = hiddenTools.length
          ? `\n\n[limit] 本轮已不能再调用：${hiddenTools.join(', ')}（达到调用上限）。请改用其它可用工具，或基于已返回的结果作答。`
          : ''
        const budgetNote = budget.length ? `\n\n[budget] 本轮剩余调用次数：${budget.join('，')}。` : ''
        const systemText = wrapping
          ? `${assembly.text}\n\n[deadline] Time is nearly up. Do not call tools; answer now from the evidence already gathered, and state what is still uncertain.`
          : `${assembly.text}${limitNote}${budgetNote}`
        try {
          for await (const chunk of this.ctx.llm.stream({
            ...(agent.model ? { model: agent.model } : {}),
            system: systemText,
            messages,
            tools: offeredTools,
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

        if (signal.aborted || expired()) {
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

        if (wrapping) {
          if (!assistantText.trim() && !signal.aborted && !expired()) assistantText = await finalTextRetry(systemText, messages)
          append({
            type: 'assistant/message',
            message: {
              role: 'assistant',
              content: assistantText ? [{ type: 'text', text: assistantText }] : [],
            },
          })
          append({ type: 'step/end', stepId })
          truncated = true
          pendingWork = false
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
          // 模型只思考不说话且没有工具调用时，进入收尾再要一次文本答案。
          pendingWork = assistantText.trim().length === 0
          append({ type: 'step/end', stepId })
          break
        }

        const toolImages: ImagePart[] = []
        for (const call of toolCalls) {
          let result: ToolResult
          const limit = call.name === 'web_search'
            ? options.maxSearches
            : call.name === 'web_fetch'
              ? options.maxFetches
              : undefined
          const used = call.name === 'web_search' ? searches : call.name === 'web_fetch' ? fetches : 0
          const signature = `${call.name}\0${argsKey(call.arguments)}`
          const cached = resultCache.get(signature)
          if (limit !== undefined && used >= limit) {
            result = {
              content: `本轮 ${call.name} 次数已达上限（${limit} 次）；这是单轮预算，不是账户额度。请改用其它可用工具，或基于已有信息回答，或直接说明还缺什么信息。`,
            }
          } else if (
            agent.tools.get(call.name)?.definition.maxCallsPerTurn !== undefined &&
            (toolCounts.get(call.name) ?? 0) >= agent.tools.get(call.name)!.definition.maxCallsPerTurn!
          ) {
            const maxCalls = agent.tools.get(call.name)!.definition.maxCallsPerTurn!
            result = {
              content: `本轮 ${call.name} 最多调用 ${maxCalls} 次；请改用其它可用工具，或基于已返回的结果作答。`,
              isError: true,
            }
          } else if (cached) {
            // 同参重复调用直接复用结果：不重复请求、不消耗搜索/抓取预算，但计入工具调用次数上限，避免死循环。
            toolCounts.set(call.name, (toolCounts.get(call.name) ?? 0) + 1)
            result = { ...cached, content: `[cached] 相同参数本轮已调用过，复用上次结果。\n${cached.content}` }
          } else {
            toolCounts.set(call.name, (toolCounts.get(call.name) ?? 0) + 1)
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
            if (!result.isError) resultCache.set(signature, result)
          }
          append({
            type: 'tool/result',
            callId: call.callId,
            content: result.content,
            isError: result.isError ?? false,
          })
          if (result.images?.length) toolImages.push(...result.images)
        }

        // 图片必须在同一步所有 tool 消息之后再追加，否则违反 tool_calls 后紧跟 tool 消息的协议。
        if (toolImages.length) {
          append({
            type: 'user/message',
            message: {
              role: 'user',
              content: [
                { type: 'text', text: `[${toolImages.length} image(s) returned by tools]` },
                ...toolImages,
              ],
            },
          })
        }

        pendingWork = true
        append({ type: 'step/end', stepId })
      }
      if (pendingWork && !signal.aborted && !expired()) {
        // 步数用尽：补一次不带工具的收尾请求，避免交出空答案。
        const stepId = randomUUID()
        steps += 1
        append({ type: 'step/start', stepId })
        const assembly = await agent.systemPrompt.assemble({ signal, agent })
        const messages = this.ctx.sessions.deriveMessages(session)
        let assistantText = ''
        const finalSystem = `${assembly.text}\n\n[final] Do not call tools; answer now with the final answer text from the evidence already gathered, and state what is still uncertain.`
        try {
          for await (const chunk of this.ctx.llm.stream({
            ...(agent.model ? { model: agent.model } : {}),
            system: finalSystem,
            messages,
            tools: [],
            signal,
          })) {
            if (chunk.type === 'text-delta') assistantText += chunk.text
          }
        } catch (error) {
          if (!signal.aborted) throw error
        }
        if (!assistantText.trim() && !signal.aborted) assistantText = await finalTextRetry(finalSystem, messages)
        append({
          type: 'assistant/message',
          message: {
            role: 'assistant',
            content: assistantText ? [{ type: 'text', text: assistantText }] : [],
          },
        })
        append({ type: 'step/end', stepId })
        truncated = true
        pendingWork = false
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
