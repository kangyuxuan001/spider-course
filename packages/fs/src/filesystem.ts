/**
 * 文件系统 seam：错误、目标、结果与 `FileSystem` 服务定义。
 *
 * provider（`local.ts`）扩展 `FileSystem` 并覆盖方法；consumer（`read.ts`）只
 * 依赖 `ctx.fs`。本文件不 import provider，避免初始化顺序问题。
 *
 * @module @coridis/fs/filesystem
 */

import { Context, Service } from 'cordis'

export type FsErrorCode =
  | 'INVALID_PATH'
  | 'OUTSIDE_ROOT'
  | 'NOT_FOUND'
  | 'NOT_A_FILE'
  | 'NOT_A_DIRECTORY'
  | 'TOO_LARGE'
  | 'DENIED'
  | 'IO'
  | 'NOT_IMPLEMENTED'

export class FsError extends Error {
  constructor(
    readonly code: FsErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'FsError'
  }
}

export interface FsTarget {
  /** 相对工作区根的路径；provider 负责拒绝越界。 */
  readonly path: string
}

export interface ReadOptions {
  readonly maxBytes?: number
  readonly signal?: AbortSignal
}

export interface ListOptions {
  readonly signal?: AbortSignal
}

export interface FsReadResult {
  readonly target: FsTarget
  readonly text: string
  readonly truncated: boolean
}

export interface FsDirEntry {
  readonly name: string
  readonly kind: 'file' | 'directory'
}

export interface FsStat {
  readonly kind: 'file' | 'directory'
  readonly size: number
  readonly mtimeMs: number
}

declare module 'cordis' {
  interface Context {
    fs: FileSystem
  }
}

export class FileSystem extends Service {
  constructor(ctx: Context) {
    super(ctx, 'fs')
  }

  readText(
    _target: FsTarget,
    _options: ReadOptions = {},
  ): Promise<FsReadResult> {
    return Promise.reject(
      new FsError('NOT_IMPLEMENTED', '@coridis/fs: FileSystem.readText() is not implemented'),
    )
  }

  stat(_target: FsTarget): Promise<FsStat> {
    return Promise.reject(
      new FsError('NOT_IMPLEMENTED', '@coridis/fs: FileSystem.stat() is not implemented'),
    )
  }

  list(_target: FsTarget, _options: ListOptions = {}): Promise<readonly FsDirEntry[]> {
    return Promise.reject(
      new FsError('NOT_IMPLEMENTED', '@coridis/fs: FileSystem.list() is not implemented'),
    )
  }
}
