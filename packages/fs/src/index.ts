/**
 * `@coridis/fs` —— 文件系统能力。
 *
 * Service Definition 在 `filesystem.ts`，本地 provider 在 `local.ts`，`read`
 * 工具在 `read.ts`。本文件只做组合与配置分发。
 *
 * @module @coridis/fs
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import { LocalFileSystem } from './local.ts'
import { ReadTool } from './read.ts'
import type { LocalFileSystemConfig } from './local.ts'
import type { ReadToolConfig } from './read.ts'

export const name = 'fs'

export interface Config {
  /** 允许访问的工作区根目录。 */
  root: string
  /** 是否注册 `read` 工具。 */
  read: boolean
  /** `read` 单次返回的字节上限。 */
  maxReadBytes: number
}

export const Config: z<Config> = z.object({
  root: z.string().default('.'),
  read: z.boolean().default(true),
  maxReadBytes: z.natural().default(1_000_000),
})

export function apply(ctx: Context, config: Config): void {
  ctx.plugin(LocalFileSystem, { root: config.root } satisfies LocalFileSystemConfig)
  if (config.read) {
    ctx.plugin(ReadTool, { maxBytes: config.maxReadBytes } satisfies ReadToolConfig)
  }
}

export * from './filesystem.ts'
export { LocalFileSystem } from './local.ts'
export type { LocalFileSystemConfig } from './local.ts'
export { ReadTool } from './read.ts'
export type { ReadToolConfig } from './read.ts'
