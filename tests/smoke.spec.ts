import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import * as core from '../packages/core/src/index.ts'
import * as llm from '../packages/llm/src/index.ts'
import * as fs from '../packages/fs/src/index.ts'
import * as web from '../packages/web/src/index.ts'
import { UNTRUSTED_NOTICE } from '../packages/web/src/trust.ts'
import { loadEntries } from '../apps/cli/src/config.ts'

const entries = loadEntries('cordis.yml')

function configOf(name: string): Record<string, unknown> {
  const entry = entries.find((item) => item.name === name)
  if (!entry) throw new Error(`cordis.yml: missing ${name}`)
  return (entry.config ?? {}) as Record<string, unknown>
}

/** 用 cordis.yml 的配置组装四个包，不经过 loader（loader 需要构建产物）。 */
async function createContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(core, configOf('@coridis/core') as core.Config)
  await ctx.plugin(llm, configOf('@coridis/llm') as llm.Config)
  // `!!js process.cwd()` 由 loader 求值；测试里直接给出根目录。
  await ctx.plugin(fs, { ...configOf('@coridis/fs'), root: process.cwd() } as fs.Config)
  await ctx.plugin(web, configOf('@coridis/web') as web.Config)
  return ctx
}

describe('coridis skeleton', () => {
  it('loads cordis.yml into a Cordis context', async () => {
    expect(entries.map((entry) => entry.name)).toEqual([
      '@coridis/core',
      '@coridis/llm',
      '@coridis/fs',
      '@coridis/web',
    ])

    const ctx = await createContext()
    for (const key of ['sessions', 'systemPrompt', 'tools', 'agents', 'agentLoop', 'llm', 'fs', 'web']) {
      expect(ctx.get(key)).toBeDefined()
    }
  })

  it('assembles one request with read, web_search and web_fetch schemas', async () => {
    const ctx = await createContext()
    const assembly = await ctx.systemPrompt.assemble()
    expect(assembly.tools.map((tool) => tool.name).sort()).toEqual(['read', 'web_fetch', 'web_search'])
  })

  it('runs a read tool call through tools/pre-execute and tools/post-execute', async () => {
    const ctx = await createContext()
    const seen: string[] = []
    ctx.on('tools/pre-execute', async (_call, _context, next) => {
      seen.push('pre')
      return next()
    })
    ctx.on('tools/post-execute', async (_result, _call, _context, next) => {
      seen.push('post')
      return next()
    })

    const result = await ctx.tools.execute(
      'read',
      { path: 'README.md' },
      { signal: new AbortController().signal, callId: 'smoke-read' },
    )
    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('# Coridis')
    expect(seen).toEqual(['pre', 'post'])
  })

  it('returns untrusted-content notices from web_search and web_fetch', async () => {
    const ctx = await createContext()
    const search = ctx.tools.get('web_search')!.definition
    const fetched = ctx.tools.get('web_fetch')!.definition

    const searchText = search.output.render({
      query: 'cordis',
      sources: [{ title: 'Cordis', url: 'https://example.com/cordis' }],
    })
    expect(searchText).toContain('1. Cordis')
    expect(searchText.endsWith(UNTRUSTED_NOTICE)).toBe(true)
    expect(search.description.endsWith(UNTRUSTED_NOTICE)).toBe(true)

    const fetchText = fetched.output.render({
      url: 'https://example.com',
      text: 'body',
      truncated: true,
    })
    expect(fetchText).toContain('[truncated]')
    expect(fetchText.endsWith(UNTRUSTED_NOTICE)).toBe(true)
  })

  it('projects model history from the session log alone', async () => {
    const ctx = await createContext()
    const session = ctx.sessions.create()
    session.append({ type: 'turn/start', turnId: 't1' })
    session.append({
      type: 'user/message',
      message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    })
    session.append({
      type: 'assistant/message',
      message: {
        role: 'assistant',
        content: [{ type: 'tool-call', callId: 'c1', name: 'read', arguments: '{}' }],
      },
    })
    session.append({ type: 'tool/result', callId: 'c1', content: 'ok', isError: false })
    session.append({ type: 'turn/end', turnId: 't1' })

    const messages = ctx.sessions.deriveMessages(session)
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool'])
    expect(ctx.sessions.deriveMessages(session)).toEqual(messages)

    // 同一份日志重建会话后投影结果不变。
    const restored = ctx.sessions.create({ seed: session.events })
    expect(ctx.sessions.deriveMessages(restored)).toEqual(messages)
  })
})
