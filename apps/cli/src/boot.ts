/** 启动器：加载标准 Cordis 配置并驱动 agent。 */

import { dirname, resolve } from 'node:path'
import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import Loader from '@cordisjs/plugin-loader'
import type { TurnResult } from '@coridis/core'
import { Context } from 'cordis'
import type { CliOptions } from './args.ts'
import { loadEntries } from './config.ts'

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
    process.stderr.write(`\n[coridis] 已达到 ${result.steps} 步上限，本轮输出不完整。\n`)
  }
}

/**
 * 读取 `options.configPath`，挂载 `@cordisjs/plugin-loader`，创建一个 agent。
 * 有 prompt 时跑一个 turn，否则进入 REPL；第一次 `SIGINT` 中止当前 turn。
 */
export async function boot(options: CliOptions): Promise<void> {
  const entries = loadEntries(options.configPath, options.model)
  const ctx = new Context()
  // loader 以 baseUrl 为锚解析插件名；指向 CLI 包，保证能解析到其依赖。
  ctx.baseUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), '..')).href + '/'

  await ctx.plugin(Loader)
  for (const entry of entries) await ctx.loader.create(entry)
  await ctx.loader.await()

  const session = ctx.sessions.create()
  const agent = ctx.agents.create({ session })

  let current: AbortController | undefined
  const onSigint = (): void => {
    const controller = current
    if (!controller) process.exit(130)
    current = undefined
    controller.abort()
  }
  process.on('SIGINT', onSigint)

  const run = async (prompt: string): Promise<void> => {
    const controller = new AbortController()
    current = controller
    try {
      const result = await ctx.agentLoop.run(agent, prompt, { signal: controller.signal })
      printReply(result)
    } catch (error) {
      process.exitCode = 1
      console.error(error instanceof Error ? error.message : String(error))
    } finally {
      if (current === controller) current = undefined
    }
  }

  if (options.prompt) {
    await run(options.prompt)
    return
  }

  const rl = createInterface({ input: stdin, output: stdout })
  try {
    while (true) {
      const line = await rl.question('coridis> ')
      const prompt = line.trim()
      if (!prompt) continue
      if (prompt === 'exit' || prompt === 'quit') break
      await run(prompt)
    }
  } finally {
    rl.close()
    process.off('SIGINT', onSigint)
  }
}
