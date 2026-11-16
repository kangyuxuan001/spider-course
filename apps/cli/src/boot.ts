/** 启动器：加载标准 Cordis 配置，按入口模式驱动 agent。 */

import { dirname, resolve } from 'node:path'
import { stdin, stdout } from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import Loader from '@cordisjs/plugin-loader'
import { Context } from 'cordis'
import type { EntryInput } from './config.ts'
import { UsageError, type CliOptions } from './args.ts'
import { loadEntries } from './config.ts'
import { runPrompt } from './prompt.ts'
import { runTui } from './tui/run.ts'

function modelLabel(entries: readonly EntryInput[], override?: string): string {
  if (override) return override
  const llm = entries.find((entry) => entry.name === '@coridis/llm')
  const configured = (llm?.config as { model?: unknown } | undefined)?.model
  return typeof configured === 'string' ? configured : 'deepseek-chat'
}

/**
 * 读取 `options.configPath`，挂载 `@cordisjs/plugin-loader`，创建一个 agent。
 * 交互模式进入 TUI；`prompt` 模式跑一个 turn 后退出。
 */
export async function boot(options: CliOptions): Promise<void> {
  if (options.mode === 'chat' && (!stdin.isTTY || !stdout.isTTY)) {
    throw new UsageError('交互模式需要 TTY；一次性任务请用 coridis prompt "…"')
  }

  const entries = loadEntries(options.configPath, options.model)
  const ctx = new Context()
  // loader 以 baseUrl 为锚解析插件名；指向 CLI 包，保证能解析到其依赖。
  ctx.baseUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), '..')).href + '/'

  await ctx.plugin(Loader)
  for (const entry of entries) await ctx.loader.create(entry)
  await ctx.loader.await()

  const session = ctx.sessions.create()
  const agent = ctx.agents.create({ session })

  if (options.mode === 'prompt') {
    await runPrompt(ctx, agent, options.prompt)
    return
  }

  await runTui(ctx, agent, modelLabel(entries, options.model))
}
