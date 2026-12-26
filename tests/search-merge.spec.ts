import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import { WebRuntime } from '../packages/web/src/index.ts'
import type { WebSearchProvider } from '../packages/web/src/types.ts'

function fake(id: string, urls: string[]): WebSearchProvider {
  return {
    id,
    available: () => true,
    async search(request) {
      return {
        query: request.query,
        sources: urls.map((url) => ({ title: `${id}:${url}`, url })),
      }
    },
  }
}

describe('web search merge', () => {
  it('queries all providers and merges round-robin with dedupe and limit', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { merge: true })
    ctx.web.registerSearch(fake('a', ['https://a1', 'https://shared', 'https://a2']))
    ctx.web.registerSearch(fake('b', ['https://b1', 'https://shared', 'https://b2']))

    const result = await ctx.web.search({ query: 'q', limit: 4 })

    expect(result.sources.map((source) => source.url)).toEqual([
      'https://a1',
      'https://b1',
      'https://shared',
      'https://a2',
    ])
  })

  it('keeps results from healthy providers when one fails', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { merge: true })
    ctx.web.registerSearch({
      id: 'bad',
      available: () => true,
      async search() {
        throw new Error('boom')
      },
    })
    ctx.web.registerSearch(fake('good', ['https://g1']))

    const result = await ctx.web.search({ query: 'q' })

    expect(result.sources.map((source) => source.url)).toEqual(['https://g1'])
  })

  it('throws when every provider fails', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { merge: true })
    ctx.web.registerSearch({
      id: 'bad',
      available: () => true,
      async search() {
        throw new Error('boom')
      },
    })

    await expect(ctx.web.search({ query: 'q' })).rejects.toThrow('boom')
  })
})
