/**
 * 本地文件系统 provider。
 *
 * 所有路径都被解析到 `root` 之下，符号链接逃逸返回 `OUTSIDE_ROOT`。
 *
 * @module @coridis/fs/local
 */

import { open, readdir, realpath, stat as statPath } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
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

function mapError(error: unknown): FsError {
  if (error instanceof FsError) return error
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  const message = error instanceof Error ? error.message : String(error)
  switch (code) {
    case 'ENOENT':
      return new FsError('NOT_FOUND', message, { cause: error })
    case 'EACCES':
    case 'EPERM':
      return new FsError('DENIED', message, { cause: error })
    case 'EISDIR':
      return new FsError('NOT_A_FILE', message, { cause: error })
    case 'ENOTDIR':
      return new FsError('NOT_A_DIRECTORY', message, { cause: error })
    default:
      return new FsError('IO', message, { cause: error })
  }
}

export class LocalFileSystem extends FileSystem {
  static Config = LocalFileSystemConfig

  private readonly rootPath: string
  private rootReal: Promise<string> | undefined

  constructor(
    ctx: Context,
    private readonly config: LocalFileSystemConfig,
  ) {
    super(ctx)
    this.rootPath = resolve(config.root)
  }

  get root(): string {
    return this.config.root
  }

  override async readText(target: FsTarget, options: ReadOptions = {}): Promise<FsReadResult> {
    options.signal?.throwIfAborted()
    const path = await this.resolveTarget(target)
    const info = await statPath(path).catch((error) => {
      throw mapError(error)
    })
    if (!info.isFile()) throw new FsError('NOT_A_FILE', `not a file: ${target.path}`)

    const maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY
    const length = Math.min(info.size, Number.isFinite(maxBytes) ? maxBytes + 1 : info.size)
    const buffer = Buffer.alloc(length)
    const handle = await open(path, 'r')
    try {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const truncated = info.size > maxBytes
      const text = buffer.subarray(0, truncated ? maxBytes : bytesRead).toString('utf8')
      return { target, text, truncated }
    } finally {
      await handle.close()
    }
  }

  override async stat(target: FsTarget): Promise<FsStat> {
    const path = await this.resolveTarget(target)
    const info = await statPath(path).catch((error) => {
      throw mapError(error)
    })
    if (!info.isFile() && !info.isDirectory()) {
      throw new FsError('NOT_A_FILE', `unsupported file type: ${target.path}`)
    }
    return {
      kind: info.isDirectory() ? 'directory' : 'file',
      size: info.size,
      mtimeMs: info.mtimeMs,
    }
  }

  override async list(target: FsTarget, options: ListOptions = {}): Promise<readonly FsDirEntry[]> {
    options.signal?.throwIfAborted()
    const path = await this.resolveTarget(target)
    const entries = await readdir(path, { withFileTypes: true }).catch((error) => {
      throw mapError(error)
    })
    return entries
      .filter((entry) => entry.isFile() || entry.isDirectory())
      .map((entry): FsDirEntry => ({
        name: entry.name,
        kind: entry.isDirectory() ? 'directory' : 'file',
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  private async resolveTarget(target: FsTarget): Promise<string> {
    if (typeof target.path !== 'string' || target.path.includes('\0') || isAbsolute(target.path)) {
      throw new FsError('INVALID_PATH', `invalid path: ${String(target.path)}`)
    }
    const resolved = resolve(this.rootPath, target.path)
    this.assertInside(resolved)
    try {
      const real = await realpath(resolved)
      this.assertInside(real, await this.getRootReal())
      return real
    } catch (error) {
      throw mapError(error)
    }
  }

  private assertInside(path: string, root = this.rootPath): void {
    const rel = relative(root, path)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new FsError('OUTSIDE_ROOT', `path escapes workspace root: ${path}`)
    }
  }

  private getRootReal(): Promise<string> {
    return (this.rootReal ??= realpath(this.rootPath).catch((error) => {
      throw mapError(error)
    }))
  }
}

/** `LocalFileSystem` 由 group plugin 挂载；单独挂载时用它。 */
export function apply(ctx: Context, config: LocalFileSystemConfig): void {
  ctx.plugin(LocalFileSystem, config)
}
