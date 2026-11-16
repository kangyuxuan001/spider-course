/** 一次性任务：运行单个 turn，把最终 assistant 文本写到 stdout。 */

import { stderr, stdout } from 'node:process'
import type { Agent, TurnResult } from '@coridis/core'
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
    stderr.write(`coridis: 已达到 ${result.steps} 步上限，本轮输出不完整\n`)
  }
}

export async function runPrompt(ctx: Context, agent: Agent, prompt: string): Promise<void> {
  const controller = new AbortController()
  const onSigint = (): void => {
    if (controller.signal.aborted) process.exit(130)
    process.exitCode = 130
    controller.abort()
  }
  process.on('SIGINT', onSigint)
  try {
    const result = await ctx.agentLoop.run(agent, prompt, { signal: controller.signal })
    printReply(result)
  } catch (error) {
    if (controller.signal.aborted) return
    throw error
  } finally {
    process.off('SIGINT', onSigint)
  }
}
