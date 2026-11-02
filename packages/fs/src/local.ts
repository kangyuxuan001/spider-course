/**
 * 本地文件系统 provider。
 *
 * 所有路径都被解析到 `root` 之下，符号链接逃逸返回 `OUTSIDE_ROOT`。
 *
 * @module @coridis/fs/local
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import {
  FileSystem,
  FsError,
  type FsDirEntry,
  type FsReadResult,
  type FsStat,
  type FsTarget,
  type ListOptions,
  type ReadOptions,
} from './filesystem.ts'

export const name = 'fs-local'

export interface LocalFileSystemConfig {
  root: string
}

export const LocalFileSystemConfig: z<LocalFileSystemConfig> = z.object({
  root: z.string().default('.'),
})

export class LocalFileSystem extends FileSystem {
  static Config = LocalFileSystemConfig

  constructor(
    ctx: Context,
    private readonly config: LocalFileSystemConfig,
  ) {
    super(ctx)
  }

  get root(): string {
    return this.config.root
  }

  override readText(_target: FsTarget, _options: ReadOptions = {}): Promise<FsReadResult> {
    return Promise.reject(
      new FsError('NOT_IMPLEMENTED', '@coridis/fs: LocalFileSystem.readText() is not implemented'),
    )
  }

  override stat(_target: FsTarget): Promise<FsStat> {
    return Promise.reject(
      new FsError('NOT_IMPLEMENTED', '@coridis/fs: LocalFileSystem.stat() is not implemented'),
    )
  }

  override list(_target: FsTarget, _options: ListOptions = {}): Promise<readonly FsDirEntry[]> {
    return Promise.reject(
      new FsError('NOT_IMPLEMENTED', '@coridis/fs: LocalFileSystem.list() is not implemented'),
    )
  }
}

/** `LocalFileSystem` 由 group plugin 挂载；单独挂载时用它。 */
export function apply(ctx: Context, config: LocalFileSystemConfig): void {
  ctx.plugin(LocalFileSystem, config)
}
