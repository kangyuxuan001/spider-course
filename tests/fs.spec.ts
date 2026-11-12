import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from 'cordis'
import { FsError } from '../packages/fs/src/filesystem.ts'
import { LocalFileSystem } from '../packages/fs/src/local.ts'

describe('@coridis/fs LocalFileSystem', () => {
  let base: string
  let root: string
  let ctx: Context

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'coridis-fs-'))
    root = join(base, 'root')
    await mkdir(root)
    await writeFile(join(root, 'note.txt'), 'hello root')
    await writeFile(join(base, 'secret.txt'), 'outside')
    await symlink(join(base, 'secret.txt'), join(root, 'escape.txt'))

    ctx = new Context()
    ctx.plugin(LocalFileSystem, { root })
  })

  afterAll(async () => {
    await rm(base, { recursive: true, force: true })
  })

  it('reads files inside root', async () => {
    const result = await ctx.fs.readText({ path: 'note.txt' })
    if (result.text !== 'hello root') throw new Error(result.text)
  })

  it('rejects traversal and absolute paths', async () => {
    for (const path of ['../secret.txt', join(base, 'secret.txt')]) {
      await expect(ctx.fs.readText({ path })).rejects.toThrow(FsError)
    }
  })

  it('rejects symlinks that leave root', async () => {
    await expect(ctx.fs.readText({ path: 'escape.txt' })).rejects.toThrow(/escapes workspace root/)
  })

  it('maps a missing file to NOT_FOUND', async () => {
    await expect(ctx.fs.readText({ path: 'missing.txt' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
