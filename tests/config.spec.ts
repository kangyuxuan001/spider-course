import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, FiberState } from 'cordis'
import { UsageError } from '../apps/cli/src/args.ts'
import { loadConfig } from '../apps/cli/src/config.ts'
import { SourceLoader } from '../apps/cli/src/source-loader.ts'

const dir = mkdtempSync(join(tmpdir(), 'coridis-config-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function fixture(name: string, content: string): string {
  const file = join(dir, name)
  writeFileSync(file, content)
  return file
}

describe('loadConfig', () => {
  it('keeps relative names and exposes the source directory', () => {
    const file = fixture(
      'rel.yml',
      `plugins:
  - id: local
    name: ./local.ts
  - id: pkg
    name: '@coridis/fs'
model:
  entry: local
`,
    )

    const { entries, model, sourceDir } = loadConfig(file)
    expect(entries.map((entry) => entry.name)).toEqual(['./local.ts', '@coridis/fs'])
    expect(sourceDir).toBe(dir)
    expect(model).toEqual({ index: 0, path: ['model'] })
  })

  it('applies --model through the configured binding and path', () => {
    const file = fixture(
      'deep.yml',
      `plugins:
  - id: llm
    name: '@coridis/llm'
    config:
      provider:
        model: old
model:
  entry: llm
  path: provider.model
`,
    )

    const { entries, model } = loadConfig(file, 'new')
    expect((entries[0]!.config as { provider: { model: string } }).provider.model).toBe('new')
    expect(model).toEqual({ index: 0, path: ['provider', 'model'] })
  })

  it('matches the model binding by plugin name', () => {
    const file = fixture('by-name.yml', `plugins:\n  - name: '@coridis/llm'\nmodel:\n  entry: '@coridis/llm'\n`)
    const { entries } = loadConfig(file, 'x')
    expect(entries[0]!.config).toEqual({ model: 'x' })
  })

  it('requires a model binding for --model', () => {
    const file = fixture('none.yml', `plugins:\n  - name: '@coridis/llm'\n`)
    expect(() => loadConfig(file, 'x')).toThrow(UsageError)
  })

  it('resolves relative entries at import time without rewriting their names', async () => {
    writeFileSync(join(dir, 'local-plugin.mjs'), 'export function apply() {}\n')
    const ctx = new Context()
    ctx.baseUrl = pathToFileURL(`${process.cwd()}/apps/cli/`).href
    await ctx.plugin(SourceLoader, { baseUrl: ctx.baseUrl, sourceDir: dir })
    const entry = { name: './local-plugin.mjs' }
    await ctx.loader.create(entry)
    await ctx.loader.await()

    expect(entry.name).toBe('./local-plugin.mjs')
    expect([...ctx.loader.entries()][0]?.fiber?.state).toBe(FiberState.ACTIVE)
  })

  it('accepts a bare entry list and rejects duplicate ids', () => {
    expect(loadConfig(fixture('array.yml', `- name: '@coridis/fs'\n`)).entries).toHaveLength(1)
    expect(() =>
      loadConfig(
        fixture(
          'dup.yml',
          `plugins:
  - id: a
    name: '@coridis/fs'
  - id: a
    name: '@coridis/web'
`,
        ),
      ),
    ).toThrow(/duplicate entry id 'a'/)
  })
})
