import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import * as core from '../packages/core/src/index.ts'
import * as llm from '../packages/llm/src/index.ts'
import * as preset from '../packages/preset/src/index.ts'
import { UNTRUSTED_NOTICE } from '../packages/web/src/trust.ts'
import { loadConfig } from '../apps/cli/src/config.ts'

const entries = loadConfig('agent.cordis.yml').entries

function configOf(name: string): Record<string, unknown> {
  const entry = entries.find((item) => item.name === name)
  if (!entry) throw new Error(`agent.cordis.yml: missing ${name}`)
  return (entry.config ?? {}) as Record<string, unknown>
}

/** 用 agent.cordis.yml 的配置组装 core + llm + preset，不经过 loader。 */
async function createContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(core, configOf('@coridis/core') as core.Config)
  await ctx.plugin(llm, configOf('@coridis/llm') as llm.Config)
  await ctx.plugin(preset, configOf('@coridis/preset') as preset.Config)
  return ctx
}

describe('coridis skeleton', () => {
  it('loads agent.cordis.yml into a Cordis context', async () => {
    expect(entries.map((entry) => entry.name)).toEqual([
      '@coridis/core',
      '@coridis/llm',
      '@coridis/preset',
    ])

    const ctx = await createContext()
    for (const key of ['sessions', 'systemPrompt', 'tools', 'agents', 'agentLoop', 'llm', 'presets']) {
      expect(ctx.get(key)).toBeDefined()
    }
    expect(ctx.presets.defaultId).toBe('standard')
  })

  it('assembles one request with read, web_search and web_fetch schemas', async () => {
    const ctx = await createContext()
    const agent = ctx.agents.create({ session: ctx.sessions.create() })
    const assembly = await agent.systemPrompt.assemble({ agent })
    expect(assembly.tools.map((tool) => tool.name).sort()).toEqual([
      'read',
      'view_image',
      'web_fetch',
      'web_search',
    ])
    expect(assembly.text).toMatch(/Current date: \d{4}-\d{2}-\d{2}/)
    expect(assembly.text).toContain('trust the tool results and their dates')
  })

  it('runs a read tool call through tools/pre-execute and tools/post-execute', async () => {
    const ctx = await createContext()
    const agent = ctx.agents.create({ session: ctx.sessions.create() })
    const seen: string[] = []
    ctx.on('tools/pre-execute', async (_call, _context, next) => {
      seen.push('pre')
      return next()
    })
    ctx.on('tools/post-execute', async (_result, _call, _context, next) => {
      seen.push('post')
      return next()
    })

    const result = await agent.tools.execute(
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
    const agent = ctx.agents.create({ session: ctx.sessions.create() })
    const search = agent.tools.get('web_search')!.definition
    const fetched = agent.tools.get('web_fetch')!.definition

    const searchText = search.output.render({
      query: 'cordis',
      sources: [
        { title: 'Cordis', url: 'https://example.com/cordis', date: '2026-12-02' },
      ],
    })
    expect(searchText).toContain('1. Cordis')
    expect(searchText).toContain('Date: 2026-12-02')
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
