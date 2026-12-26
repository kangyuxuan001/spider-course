import { Context } from 'cordis'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as core from '../packages/core/src/index.ts'
import * as preset from '../packages/preset/src/index.ts'

async function createContext(path = 'agent.cordis.yml'): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(core, { personaPrefix: 'test persona', maxStepsPerTurn: 8 })
  await ctx.plugin(preset, { path })
  return ctx
}

describe('@coridis/preset', () => {
  it('loads the declared default and roster', async () => {
    const ctx = await createContext()
    expect(ctx.presets.defaultId).toBe('standard')
    expect(ctx.presets.list()).toEqual([
      { id: 'minimal', name: '最小', description: '只读工作区文件' },
      { id: 'standard', name: '标准', description: '读文件、搜索并抓取网页' },
    ])
  })

  it('isolates tools and prompts per preset', async () => {
    const ctx = await createContext()
    const minimal = ctx.presets.resolve('minimal')
    const standard = ctx.presets.resolve('standard')

    expect(minimal.tools.schemas().map((tool) => tool.name)).toEqual(['read'])
    expect(standard.tools.schemas().map((tool) => tool.name).sort()).toEqual([
      'read',
      'view_image',
      'web_fetch',
      'web_search',
    ])
    expect(ctx.tools.schemas()).toEqual([])
    expect(minimal.systemPrompt).not.toBe(standard.systemPrompt)
    expect(minimal.agentName).toBe('小吴')
    expect(standard.agentName).toBe('小吴')
  })

  it('resolves relative plugin names against the preset file', async () => {
    const ctx = new Context()
    ctx.baseUrl = pathToFileURL(`${process.cwd()}/`).href
    await ctx.plugin(core, { personaPrefix: 'test persona', maxStepsPerTurn: 8 })
    await ctx.plugin(preset, { path: 'tests/fixtures/presets-relative.yml' })
    expect(ctx.presets.list()).toEqual([{ id: 'relative' }])
    expect(ctx.presets.resolve('relative').tools.schemas()).toEqual([])
  })

  it('binds an agent to the selected preset', async () => {
    const ctx = await createContext()
    const minimalAgent = ctx.agents.create({
      session: ctx.sessions.create(),
      preset: 'minimal',
    })
    const standardAgent = ctx.agents.create({ session: ctx.sessions.create() })

    expect(minimalAgent.preset).toBe('minimal')
    expect((await minimalAgent.systemPrompt.assemble({ agent: minimalAgent })).tools).toHaveLength(1)
    expect(standardAgent.preset).toBe('standard')
    expect(standardAgent.agentName).toBe('小吴')
    expect((await standardAgent.systemPrompt.assemble({ agent: standardAgent })).tools.length).toBe(4)
    expect((await standardAgent.systemPrompt.assemble({ agent: standardAgent })).text).toContain(
      'You are 小吴',
    )
  })

  it('rejects unknown presets', async () => {
    const ctx = await createContext()
    expect(() => ctx.presets.resolve('nope')).toThrow(/unknown preset 'nope'/)
    expect(() => ctx.agents.create({ session: ctx.sessions.create(), preset: 'nope' })).toThrow(
      /unknown preset 'nope'/,
    )
  })

  it('keeps a broken preset visible without breaking the others', async () => {
    const ctx = await createContext('tests/fixtures/presets-broken.yml')

    expect(ctx.presets.defaultId).toBe('good')
    expect(ctx.presets.list()).toEqual([
      { id: 'good' },
      { id: 'broken', broken: expect.stringContaining('does-not-exist') },
    ])
    expect(() => ctx.presets.resolve('broken')).toThrow(/is broken/)
    expect(ctx.presets.resolve('good').tools.schemas().map((tool) => tool.name)).toEqual(['read'])
  })

  it('rejects an invalid definition file at startup', async () => {
    const ctx = new Context()
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 8 })
    await expect(
      ctx.plugin(preset, { path: 'tests/fixtures/presets-invalid.yml' }),
    ).rejects.toThrow(/default preset 'missing' is not defined/)
  })
})
