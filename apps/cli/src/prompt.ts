/** 一次性任务：运行单个 turn，把最终 assistant 文本写到 stdout。 */

import { stderr, stdout } from 'node:process'
import type { Agent, TurnResult } from '@coridis/core'
import type { ImagePart } from '@coridis/llm'
import type { Context } from 'cordis'

function printReply(result: TurnResult): void {
  for (let index = result.events.length - 1; index >= 0; index -= 1) {
    const event = result.events[index]!
    if (event.type !== 'assistant/message') continue
    const text = event.message.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('')
    if (text) stdout.write(text.endsWith('\n') ? text : `${text}\n`)
    break
  }
  if (result.truncated) {
    stderr.write(`dsh: 已达到 ${result.steps} 步上限，本轮输出不完整\n`)
  }
}

export interface RunPromptOptions {
  /** 附加到本轮用户消息的图片。 */
  readonly images?: readonly ImagePart[]
  /** 为 false 时不打印回答；Harness Bench 自己输出 `<hb_result>`。 */
  readonly print?: boolean
  /** 超过该毫秒数后中止本轮，保留已产生的事件。 */
  readonly deadlineMs?: number
  /** 覆盖本轮第一步强制的工具；`null` 表示不强制。 */
  readonly firstStepTool?: string | null
  /** 本轮搜索/抓取预算。 */
  readonly maxSearches?: number
  readonly maxFetches?: number
}

export async function runPrompt(
  ctx: Context,
  agent: Agent,
  prompt: string,
  options: RunPromptOptions = {},
): Promise<TurnResult | undefined> {
  const controller = new AbortController()
  const onSigint = (): void => {
    if (controller.signal.aborted) process.exit(130)
    process.exitCode = 130
    controller.abort()
  }
  const deadline = options.deadlineMs && options.deadlineMs > 0
    ? setTimeout(() => controller.abort(), options.deadlineMs)
    : undefined
  // 硬截止前留出约 45%（最多 70 秒）收尾：停止调工具，让模型基于已有证据作答。
  const softDeadlineMs = options.deadlineMs && options.deadlineMs > 0
    ? options.deadlineMs - Math.min(70_000, options.deadlineMs * 0.45)
    : undefined
  process.on('SIGINT', onSigint)
  try {
    const result = await ctx.agentLoop.run(agent, prompt, {
      signal: controller.signal,
      images: options.images ?? [],
      ...(options.firstStepTool !== undefined ? { firstStepTool: options.firstStepTool } : {}),
      ...(options.maxSearches !== undefined ? { maxSearches: options.maxSearches } : {}),
      ...(options.maxFetches !== undefined ? { maxFetches: options.maxFetches } : {}),
      ...(softDeadlineMs !== undefined ? { softDeadlineMs } : {}),
    })
    if (options.print !== false) printReply(result)
    return result
  } catch (error) {
    if (controller.signal.aborted) return undefined
    throw error
  } finally {
    if (deadline) clearTimeout(deadline)
    process.off('SIGINT', onSigint)
  }
}
