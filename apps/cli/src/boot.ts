/** 启动器：加载标准 Cordis 配置，按入口模式驱动 agent。 */

import { appendFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { stdin, stdout } from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ImagePart } from '@coridis/llm'
import { Context, FiberState } from 'cordis'
import { DEFAULT_CONFIG_PATH, UsageError, type CliOptions } from './args.ts'
import { BENCH_DEADLINE_MS, renderBenchResult, snapshotWorkspace, writeBenchResult } from './bench.ts'
import { loadConfig, readPath, type LoadedConfig } from './config.ts'
import { extractImageUrls, loadImage, loadImageUrl } from './image.ts'
import { runPrompt } from './prompt.ts'
import { SessionLog } from './session-log.ts'
import { SourceLoader } from './source-loader.ts'
import { runTui } from './tui/run.ts'

function modelLabel(config: LoadedConfig): string {
  if (!config.model) return 'unknown'
  const entry = config.entries[config.model.index]
  const value = readPath(entry?.config, config.model.path)
  return typeof value === 'string' ? value : (entry?.id ?? 'unknown')
}

/**
 * 读取 `options.configPath`，挂载 `@cordisjs/plugin-loader`，创建一个 agent。
 * 交互模式进入 TUI；`prompt` 模式跑一个 turn 后退出。
 */
export async function boot(options: CliOptions): Promise<void> {
  if (options.mode === 'chat' && (!stdin.isTTY || !stdout.isTTY)) {
    throw new UsageError('交互模式需要 TTY；一次性任务请用 dsh prompt "…"')
  }

  let configPath = options.configPath
  if (options.bench) {
    // Runner 在本题的临时目录启动；`dsh` 脚本会切到仓库根，这里切回来。
    if (process.env.DSH_CWD) process.chdir(process.env.DSH_CWD)
    process.env.CORIDIS_BENCH_BASE_URL = options.bench.baseUrl
    process.env.CORIDIS_BENCH_API_KEY = options.bench.key
    if (configPath === DEFAULT_CONFIG_PATH && process.env.DSH_ROOT) {
      configPath = resolve(process.env.DSH_ROOT, configPath)
    }
    // Runner 的临时代理报错时只给笼统提示；把域名和状态写到临时文件，便于复盘。
    // shortcut: 仅 bench 排查用，定位到问题域名后可移除。
    const rawFetch = globalThis.fetch
    const diagLog = join(tmpdir(), 'coridis-bench-fetch.log')
    const hostOf = (input: RequestInfo | URL): string => {
      try {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        return new URL(url).host
      } catch {
        return 'unknown'
      }
    }
    const logFetch = (line: string): void => {
      try {
        appendFileSync(diagLog, `${new Date().toISOString()} ${line}\n`)
      } catch {
        // 诊断日志失败不影响跑分。
      }
    }
    globalThis.fetch = async (input, init) => {
      const host = hostOf(input)
      try {
        const response = await rawFetch(input, init)
        logFetch(`${host} ${response.status}`)
        return response
      } catch (error) {
        logFetch(`${host} ERR ${error instanceof Error ? error.message : String(error)}`)
        console.error(`[bench] fetch 失败 ${host}: ${error instanceof Error ? error.message : String(error)}`)
        throw error
      }
    }
  }

  const config = loadConfig(configPath, options.model)
  const ctx = new Context()
  // loader 以 baseUrl 为锚解析插件名；指向 CLI 包，保证能解析到其依赖。
  ctx.baseUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), '..')).href + '/'

  await ctx.plugin(SourceLoader, {
    ...(ctx.baseUrl ? { baseUrl: ctx.baseUrl } : {}),
    sourceDir: config.sourceDir,
  })
  for (const entry of config.entries) await ctx.loader.create(entry)
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) {
    if (entry.disabled) continue
    const label = `${entry.options.name} (${entry.options.id})`
    if (!entry.fiber) throw new Error(`plugin ${label} failed to import`)
    if (entry.fiber.state === FiberState.FAILED) throw new Error(`plugin ${label} failed to activate`)
  }

  const preset = options.preset ? { preset: options.preset } : {}

  if (options.mode === 'prompt') {
    const workDir = process.cwd()
    const before = options.bench ? snapshotWorkspace(workDir) : undefined
    const attachments = options.bench
      ? (await Promise.all(extractImageUrls(options.prompt).map(loadImageUrl))).filter(
          (image): image is ImagePart => image !== undefined,
        )
      : []
    const agent = ctx.agents.create({ session: ctx.sessions.create(), ...preset })
    const result = await runPrompt(ctx, agent, options.prompt, {
      ...(options.fresh ? { firstStepTool: 'web_search' } : {}),
      images: [...options.images.map(loadImage), ...attachments],
      print: !options.bench,
      ...(options.bench ? { deadlineMs: BENCH_DEADLINE_MS } : {}),
    })
    if (options.bench && before && result) {
      const benchResult = writeBenchResult(result.events, workDir, before)
      // 归档每题轨迹，便于题目失败后回看（Runner 只保留最后一份 .hb_trace.jsonl）。
      try {
        const dir = join(tmpdir(), 'coridis-traces')
        mkdirSync(dir, { recursive: true })
        copyFileSync(benchResult.trace, join(dir, `${Date.now()}.jsonl`))
      } catch {
        // 归档失败不影响交卷。
      }
      stdout.write(renderBenchResult(benchResult))
    }
    return
  }

  // 每次启动新建会话；历史会话通过 `/resume` 查看。
  const log = new SessionLog(ctx)
  const sessionId = log.newId()
  const session = ctx.sessions.create()
  log.track(session, sessionId)
  const agent = ctx.agents.create({ session, ...preset })
  await runTui(ctx, agent, modelLabel(config), log, sessionId, options.fresh === true)
}
