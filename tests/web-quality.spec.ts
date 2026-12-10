import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import { WebRuntime } from '../packages/web/src/index.ts'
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

describe('web fetch quality fallback', () => {
  it('skips a login wall and returns the next usable result', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    ctx.web.registerFetch(fake('first', '请登录后继续', '淘宝网'))
    ctx.web.registerFetch(fake('second', '真实正文 '.repeat(100), '商品'))

    const result = await ctx.web.fetch({ url: 'https://example.com' })

    expect(result.title).toBe('商品')
  })

  it('returns the first result when every provider is unusable', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    ctx.web.registerFetch(fake('first', '请登录后继续', 'A'))
    ctx.web.registerFetch(fake('second', '请输入验证码', 'B'))

    const result = await ctx.web.fetch({ url: 'https://example.com' })

    expect(result.title).toBe('A')
  })
})
