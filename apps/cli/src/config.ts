/** 读取 Cordis 配置；`!!js` 标量交给 loader 在插件上下文中求值。 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { EntryOptions } from '@cordisjs/plugin-loader'
import { parse, type ScalarTag } from 'yaml'
import { UsageError } from './args.ts'

/** 插件行；`id` 可选，loader 会为缺省 id 生成随机值。 */
export type EntryInput = Omit<EntryOptions, 'id'> & { id?: string }

/** 把“模型”角色绑定到某个插件行，避免 app 认识具体插件。 */
export interface ModelBinding {
  /** entry 的显式 id 或插件说明符。 */
  readonly entry: string
  /** entry.config 内的点路径，默认 `model`。 */
  readonly path?: string
}

export interface LoadedConfig {
  readonly entries: readonly EntryInput[]
  /** 配置文件所在目录；相对插件说明符在导入时按它解析。 */
  readonly sourceDir: string
  /** `--model` 覆盖后指向 entries 的取值位置。 */
  readonly model?: { readonly index: number; readonly path: readonly string[] }
}

interface ConfigFile {
  readonly plugins?: readonly EntryInput[]
  readonly model?: ModelBinding
}

const DEFAULT_MODEL_PATH = 'model'

const jsTag: ScalarTag = {
  tag: 'tag:yaml.org,2002:js',
  resolve: (value) => ({ __jsExpr: value }),
}

/** 按点路径读取嵌套配置。 */
export function readPath(target: unknown, path: readonly string[]): unknown {
  let node = target
  for (const key of path) {
    if (!node || typeof node !== 'object') return undefined
    node = (node as Record<string, unknown>)[key]
  }
  return node
}

function writePath(target: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let node = target
  for (const key of path.slice(0, -1)) {
    const next = node[key]
    if (next && typeof next === 'object') {
      node = next as Record<string, unknown>
    } else {
      const created: Record<string, unknown> = {}
      node[key] = created
      node = created
    }
  }
  node[path[path.length - 1]!] = value
}

function parsePath(value: string): string[] {
  const path = value.split('.').filter(Boolean)
  if (!path.length) throw new Error('model.path must not be empty')
  return path
}

function readConfig(configPath: string): ConfigFile & { readonly plugins: readonly EntryInput[] } {
  const path = resolve(configPath)
  const data = parse(readFileSync(path, 'utf8'), { customTags: [jsTag] }) as unknown
  const record = Array.isArray(data) ? { plugins: data } : data
  if (!record || typeof record !== 'object' || !Array.isArray((record as ConfigFile).plugins)) {
    throw new Error(`${configPath}: expected a list of plugin entries or a "plugins" list`)
  }
  return record as ConfigFile & { readonly plugins: readonly EntryInput[] }
}

export function loadConfig(configPath: string, model?: string): LoadedConfig {
  const config = readConfig(configPath)
  const entries = config.plugins

  const ids = new Set<string>()
  for (const entry of entries) {
    if (typeof entry?.name !== 'string' || !entry.name.trim()) {
      throw new Error(`${configPath}: every entry needs a name`)
    }
    if (!entry.id) continue
    if (ids.has(entry.id)) throw new Error(`${configPath}: duplicate entry id '${entry.id}'`)
    ids.add(entry.id)
  }

  let binding: LoadedConfig['model']
  if (config.model) {
    const { entry: ref, path = DEFAULT_MODEL_PATH } = config.model
    if (typeof ref !== 'string' || !ref.trim()) {
      throw new Error(`${configPath}: "model.entry" must be an entry id or plugin name`)
    }
    const index = entries.findIndex((item) => item.id === ref || item.name === ref)
    if (index < 0) throw new Error(`${configPath}: model entry '${ref}' is not defined`)
    const keys = parsePath(path)
    if (model) {
      const target = entries[index]!
      const root =
        target.config && typeof target.config === 'object'
          ? (target.config as Record<string, unknown>)
          : (target.config = {})
      writePath(root, keys, model)
    }
    binding = { index, path: keys }
  } else if (model) {
    throw new UsageError(`${configPath}: --model requires a top-level "model" binding`)
  }

  const sourceDir = dirname(resolve(configPath))
  return binding ? { entries, sourceDir, model: binding } : { entries, sourceDir }
}
