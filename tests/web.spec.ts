import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context, type Fiber } from 'cordis'
import * as web from '../packages/web/src/index.ts'

const sogouHtml = `
<div class="vrwrap"><h3 class="vr-title"><a href="https://example.org/a?x=1" linkurl="https://example.org/a?x=1">Example &amp; One</a></h3>
  <p class="star-wiki">Snippet &amp; text</p></div>
<div class="vrwrap"><h3 class="vr-title"><a href="/link?url=abc">Second</a></h3></div>
`


describe('@coridis/web against a local server', () => {
  let server: Server
  let origin: string
  let ctx: Context
  let fiber: Fiber

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://local')
      if (url.pathname === '/redirect') {
        res.writeHead(302, { location: '/page' }).end()
        return
      }
      if (url.pathname === '/sogou') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(sogouHtml)
        return
      }
      if (url.pathname === '/link') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
          '<script>window.location.replace("https://example.net/b")</script>',
        )
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
        '<html><head><title>测试 &amp; 标题</title></head>' +
          '<body><script>bad()</script><p>正文 &lt;ok&gt;</p><div>第二段</div></body></html>',
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no server address')
    origin = `http://127.0.0.1:${address.port}`

    ctx = new Context()
    fiber = await ctx.plugin(web, {
      search: true,
      fetch: true,
      maxResults: 5,
      userAgent: 'coridis-test/0.0.0',
      maxBytes: 1_000_000,
      timeoutMs: 5_000,
      searchEndpoint: `${origin}/search`,
      sogouEndpoint: `${origin}/sogou`,
    })
  })

  afterAll(async () => {
    await fiber.dispose()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  })

  it('fetches, follows redirects and extracts text', async () => {
    const result = await ctx.web.fetch({ url: `${origin}/redirect` })
    expect(result.url).toBe(`${origin}/page`)
    expect(result.title).toBe('测试 & 标题')
    expect(result.text).toContain('正文 <ok>')
    expect(result.text).toContain('第二段')
    expect(result.text).not.toContain('bad()')
  })

  it('truncates the body at maxBytes', async () => {
    const result = await ctx.web.fetch({ url: `${origin}/page`, maxBytes: 10 })
    expect(result.truncated).toBe(true)
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(10)
  })

  it('parses Sogou results and resolves redirect links', async () => {
    const result = await ctx.web.search({ query: 'cordis', limit: 2 })
    expect(result.sources).toEqual([
      {
        title: 'Example & One',
        url: 'https://example.org/a?x=1',
        snippet: 'Snippet & text',
      },
      { title: 'Second', url: 'https://example.net/b' },
    ])
  })
})
