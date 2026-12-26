import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import { WebError, WebRuntime } from '../packages/web/src/index.ts'
import type { WebFetchProvider } from '../packages/web/src/types.ts'

function fake(id: string, text: string, title?: string): WebFetchProvider {
  return {
    id,
    available: () => true,
    async fetch(request) {
      return { url: request.url, ...(title ? { title } : {}), text, truncated: false }
    },
  }
}

describe('web fetch provider selection', () => {
  it('returns the first successful result with its provider and alternatives', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    ctx.web.registerFetch(fake('first', '请登录后继续', '淘宝网'))
    ctx.web.registerFetch(fake('second', '真实正文 '.repeat(100), '商品'))

    const result = await ctx.web.fetch({ url: 'https://example.com' })

    // 内容是否可用由模型判断，runtime 不按关键词拦截。
    expect(result.title).toBe('淘宝网')
    expect(result.provider).toBe('first')
    expect(result.alternatives).toEqual(['second'])
  })

  it('retries with an explicitly requested provider', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    ctx.web.registerFetch(fake('first', '请登录后继续', '淘宝网'))
    ctx.web.registerFetch(fake('second', '真实正文 '.repeat(100), '商品'))

    const result = await ctx.web.fetch({ url: 'https://example.com', provider: 'second' })

    expect(result.title).toBe('商品')
    expect(result.provider).toBe('second')
    expect(result.alternatives).toEqual(['first'])
  })

  it('falls back to the next provider when one throws', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    ctx.web.registerFetch({
      id: 'broken',
      available: () => true,
      async fetch() {
        throw new Error('boom')
      },
    })
    ctx.web.registerFetch(fake('second', '真实正文 '.repeat(100), '商品'))

    const result = await ctx.web.fetch({ url: 'https://example.com' })

    expect(result.title).toBe('商品')
    expect(result.provider).toBe('second')
  })

  it('rejects an unknown requested provider', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    ctx.web.registerFetch(fake('first', '正文', 'A'))

    await expect(ctx.web.fetch({ url: 'https://example.com', provider: 'nope' })).rejects.toThrow(
      /unknown fetch provider/,
    )
  })

  it('does not cooldown a provider for a per-URL fetch failure', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    let brokenCalls = 0
    ctx.web.registerFetch({
      id: 'broken',
      available: () => true,
      async fetch() {
        brokenCalls += 1
        throw new WebError('HTTP_ERROR', 'Firecrawl HTTP 500: scrape failed', { status: 500 })
      },
    })
    ctx.web.registerFetch(fake('second', '真实正文', '商品'))

    const first = await ctx.web.fetch({ url: 'https://bad.example' })
    expect(first.provider).toBe('second')

    const second = await ctx.web.fetch({ url: 'https://good.example' })
    expect(second.provider).toBe('second')
    expect(brokenCalls).toBe(2)
  })

  it('still cools down a provider on provider-level rate limit', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    let limitedCalls = 0
    ctx.web.registerFetch({
      id: 'limited',
      available: () => true,
      async fetch() {
        limitedCalls += 1
        throw new WebError('HTTP_ERROR', 'Firecrawl HTTP 429: rate limited', { status: 429 })
      },
    })
    ctx.web.registerFetch(fake('second', '真实正文', '商品'))

    await ctx.web.fetch({ url: 'https://a.example' })
    await ctx.web.fetch({ url: 'https://b.example' })
    expect(limitedCalls).toBe(1)
  })

  it('falls back to another provider when the requested one is cooling down', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    let brokenCalls = 0
    ctx.web.registerFetch({
      id: 'broken',
      available: () => true,
      async fetch() {
        brokenCalls += 1
        throw new Error('rate limited')
      },
    })
    ctx.web.registerFetch(fake('good', '真实正文', '商品'))

    const first = await ctx.web.fetch({ url: 'https://example.com' })
    expect(first.provider).toBe('good')
    expect(brokenCalls).toBe(1)

    const second = await ctx.web.fetch({ url: 'https://example.com', provider: 'broken' })
    expect(second.provider).toBe('good')
    expect(brokenCalls).toBe(1)
  })
})
