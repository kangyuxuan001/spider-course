/**
 * `@coridis/preset` —— 声明式 Agent 能力组合。
 *
 * 对应 DSH 的 `agent-preset-registry`：preset 是普通 Cordis 插件行列表，
 * 默认 preset 由注册表持有。每个 preset 在自己的隔离 realm 中挂载
 * SystemPrompt、Tools 与子插件，因此同名服务互不干扰；Agent 创建时绑定
 * 一个 preset，只看到该组合的工具与提示词。
 *
 * 与 DSH 的差异：没有代际/会话投影/激活审计，挂载失败只标记 broken，
 * 不影响其他 preset。preset 选择随进程存在，尚未持久化。
 *
 * @module @coridis/preset
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { EntryOptions } from '@cordisjs/plugin-loader'
import { Context, FiberState, Service } from 'cordis'
import z from 'schemastery'
import { parse } from 'yaml'
import {
  SystemPrompt,
  ToolsService,
  type AgentPresetBinding,
} from '@coridis/core'
import { SourceLoader } from './source-loader.ts'

export const name = 'preset'

export interface Config {
  /** preset 定义文件，相对当前工作目录。 */
  readonly path: string
}

export const Config: z<Config> = z.object({
  path: z.string().default('agent.cordis.yml'),
})

const DEFAULT_PERSONA = 'You are a helpful software engineer assistant.'

/** 一个 preset 的子插件行；`name` 由 loader 按包导出解析。 */
export type PresetPlugin = Omit<EntryOptions, 'id'> & { readonly id?: string }

export interface PresetDefinition {
  readonly id: string
  readonly name?: string
  readonly description?: string
  /** Agent 的对外名称；同时用于默认 persona 与 TUI 自我介绍。 */
  readonly agentName?: string
  /** 覆盖默认 persona；缺省时由 `agentName` 生成。 */
  readonly persona?: string
  readonly plugins?: readonly PresetPlugin[]
}

/** 客户端可读的 preset 名单，包含挂载失败的定义。 */
export interface PresetInfo {
  readonly id: string
  readonly name?: string
  readonly description?: string
  /** 挂载失败原因；存在时该 preset 不能被选择。 */
  readonly broken?: string
}

interface Runtime extends PresetInfo {
  readonly agentName?: string
  readonly tools?: ToolsService
  readonly systemPrompt?: SystemPrompt
}

interface PresetFile {
  readonly default: string
  readonly presets: readonly PresetDefinition[]
  /** preset 文件所在目录；子插件的相对说明符在导入时按它解析。 */
  readonly sourceDir: string
}

declare module 'cordis' {
  interface Context {
    presets: PresetRegistry
  }
}

function readPresetFile(path: string, baseDir: string): PresetFile {
  const file = resolve(baseDir, path)
  let data: unknown
  try {
    data = parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`@coridis/preset: cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!data || typeof data !== 'object') {
    throw new Error(`@coridis/preset: ${file} must be an object`)
  }

  const record = data as Record<string, unknown>
  if (typeof record.default !== 'string' || !record.default.trim()) {
    throw new Error(`@coridis/preset: ${file} needs a non-empty "default"`)
  }
  if (!Array.isArray(record.presets)) {
    throw new Error(`@coridis/preset: ${file} needs a "presets" list`)
  }

  const ids = new Set<string>()
  for (const item of record.presets) {
    if (!item || typeof item !== 'object') throw new Error(`@coridis/preset: invalid preset entry`)
    const definition = item as Record<string, unknown>
    if (typeof definition.id !== 'string' || !definition.id.trim()) {
      throw new Error(`@coridis/preset: every preset needs a non-empty "id"`)
    }
    if (ids.has(definition.id)) throw new Error(`@coridis/preset: duplicate preset '${definition.id}'`)
    ids.add(definition.id)
    if (definition.plugins !== undefined && !Array.isArray(definition.plugins)) {
      throw new Error(`@coridis/preset: preset '${definition.id}' needs a "plugins" list`)
    }
    for (const plugin of (definition.plugins as { name?: unknown }[] | undefined) ?? []) {
      if (!plugin || typeof plugin !== 'object' || typeof plugin.name !== 'string') {
        throw new Error(`@coridis/preset: preset '${definition.id}' has an entry without "name"`)
      }
    }
  }

  if (!ids.has(record.default)) {
    throw new Error(`@coridis/preset: default preset '${record.default}' is not defined`)
  }

  return { ...(record as unknown as PresetFile), sourceDir: dirname(file) }
}

/** 声明式 preset 注册表；`Service.init` 期间完成全部挂载。 */
export class PresetRegistry extends Service {
  static Config = Config

  private readonly runtimes = new Map<string, Runtime>()
  private readonly file: PresetFile
  private readonly defaultPreset: string

  constructor(ctx: Context, config: Config) {
    super(ctx, 'presets')
    // 主配置由 source loader 加载时，path 相对主配置目录；否则退回 cwd。
    const root = this.ctx.get('loader') as { sourceDir?: string } | undefined
    this.file = readPresetFile(config.path, root?.sourceDir ?? process.cwd())
    this.defaultPreset = this.file.default
  }

  protected async [Service.init](): Promise<void> {
    for (const definition of this.file.presets) {
      try {
        this.runtimes.set(definition.id, await this.mount(definition))
      } catch (error) {
        this.runtimes.set(definition.id, {
          id: definition.id,
          ...(definition.name ? { name: definition.name } : {}),
          ...(definition.description ? { description: definition.description } : {}),
          broken: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  /** 未指定 preset 时使用的 id。 */
  get defaultId(): string {
    return this.defaultPreset
  }

  /** 当前名单，包含挂载失败的定义。 */
  list(): readonly PresetInfo[] {
    return [...this.runtimes.values()].map(({ id, name, description, broken }) => ({
      id,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      ...(broken ? { broken } : {}),
    }))
  }

  /** 解析 preset，供 `AgentRegistry.create` 绑定。 */
  resolve(id?: string): AgentPresetBinding {
    const requested = id ?? this.defaultPreset
    const runtime = this.runtimes.get(requested)
    if (!runtime) {
      const available = [...this.runtimes.keys()].join(', ') || 'none'
      throw new Error(`@coridis/preset: unknown preset '${requested}' (available: ${available})`)
    }
    if (runtime.broken || !runtime.tools || !runtime.systemPrompt) {
      throw new Error(`@coridis/preset: preset '${requested}' is broken: ${runtime.broken ?? 'missing services'}`)
    }
    return {
      preset: runtime.id,
      ...(runtime.agentName ? { agentName: runtime.agentName } : {}),
      tools: runtime.tools,
      systemPrompt: runtime.systemPrompt,
    }
  }

  private async mount(definition: PresetDefinition): Promise<Runtime> {
    // Cordis 的 isolate label 直接充当隔离服务的 symbol，因此每个服务各用
    // 一个 label；同一 preset 的 tools / systemPrompt / loader 不会泄漏到根。
    const scope = this.ctx
      .isolate('tools', Symbol(`${definition.id}:tools`))
      .isolate('systemPrompt', Symbol(`${definition.id}:systemPrompt`))
      .isolate('loader', Symbol(`${definition.id}:loader`))

    const agentName = definition.agentName
    await scope.plugin(SystemPrompt, {
      personaPrefix: definition.persona
        ?? (agentName ? `You are ${agentName}, a helpful software engineer assistant.` : DEFAULT_PERSONA),
    })
    await scope.plugin(ToolsService)
    await scope.plugin(SourceLoader, {
      ...(this.ctx.baseUrl ? { baseUrl: this.ctx.baseUrl } : {}),
      sourceDir: this.file.sourceDir,
    })
    const loader = scope.get('loader')
    const tools = scope.get('tools')
    const systemPrompt = scope.get('systemPrompt')
    if (!loader || !tools || !systemPrompt) throw new Error('preset services did not activate')

    for (const plugin of definition.plugins ?? []) {
      await loader.create(plugin)
    }
    await loader.await()
    // loader 把导入失败写进日志并留下没有 fiber 的 entry，不会 reject。
    for (const entry of loader.entries()) {
      if (entry.disabled) continue
      if (!entry.fiber) throw new Error(`plugin '${entry.options.name}' failed to import`)
      await entry.fiber.await().catch(() => {})
      if (entry.fiber.state === FiberState.FAILED) {
        throw new Error(`plugin '${entry.options.name}' failed to activate`)
      }
    }

    return {
      id: definition.id,
      ...(definition.name ? { name: definition.name } : {}),
      ...(definition.description ? { description: definition.description } : {}),
      ...(agentName ? { agentName } : {}),
      tools,
      systemPrompt,
    }
  }
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  await ctx.plugin(PresetRegistry, config)
}

export type { AgentPresetBinding } from '@coridis/core'
