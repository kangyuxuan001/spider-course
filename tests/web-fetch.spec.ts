import { createHash } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * 网页抓取测试：输入一个 URL，抓取原始 HTML 并落盘，
 * 输出（返回）该 HTML 的本地绝对路径，以及跟随重定向后的最终 URL。
 *
 * 运行：
 *   pnpm test tests/web-fetch.spec.ts
 *   WEB_TEST_URL=https://example.org pnpm test tests/web-fetch.spec.ts
 *
 * 默认对着本地 HTTP 服务运行；设置 WEB_TEST_URL 时改为抓取该地址。
 * 落盘位置：<repo>/tmp/web-fetch/，已被 .gitignore 忽略。
 */

export interface HtmlLocation {
  /** 跟随重定向之后的最终 URL。 */
  readonly url: string
  /** 保存到磁盘的 HTML 文件绝对路径。 */
  readonly file: string
  /** 文件字节数。 */
  readonly bytes: number
  readonly contentType: string | null
}

const CASE_TIMEOUT_MS = 60_000
const TMP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../tmp/web-fetch')

/** 抓取 URL 对应的 HTML，写入 tmp/web-fetch/ 并返回文件位置。 */
export async function fetchHtmlLocation(input: string): Promise<HtmlLocation> {
  const url = new URL(input)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`unsupported protocol: ${url.protocol}`)
  }

  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'coridis-test/0.0.0' },
  })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText} for ${url.href}`)
  }

  const html = await response.text()
  await mkdir(TMP_DIR, { recursive: true })

  const host = url.hostname.replace(/[^a-z0-9.-]/gi, '_')
  const hash = createHash('sha1').update(response.url).digest('hex').slice(0, 8)
  const file = join(TMP_DIR, `${host}-${hash}.html`)
  await writeFile(file, html, 'utf8')

  return {
    url: response.url,
    file,
    bytes: Buffer.byteLength(html, 'utf8'),
    contentType: response.headers.get('content-type'),
  }
}

describe('web fetch', () => {
  it('拒绝非法 URL', async () => {
    await expect(fetchHtmlLocation('not a url')).rejects.toThrow(TypeError)
  })

  it('拒绝非 http(s) 协议', async () => {
    await expect(fetchHtmlLocation('file:///etc/passwd')).rejects.toThrow(
      /unsupported protocol: file:/,
    )
  })
})

describe('web fetch with a target URL', () => {
  const externalTarget = process.env.WEB_TEST_URL?.trim()
  let server: Server | undefined
  let target = externalTarget ?? ''

  beforeAll(async () => {
    if (externalTarget) return
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<p>hello</p>')
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no server address')
    target = `http://127.0.0.1:${address.port}/`
  })

  afterAll(async () => {
    if (!server) return
    await new Promise<void>((resolve, reject) =>
      server!.close((error) => (error ? reject(error) : resolve())),
    )
  })

  it(
    '抓取目标 URL 并返回 HTML 文件位置',
    async () => {
      const result = await fetchHtmlLocation(target)

      console.log(`[web-fetch] final URL: ${result.url}`)
      console.log(`[web-fetch] HTML location: ${result.file}`)
      console.log(`[web-fetch] content-type: ${result.contentType}, bytes: ${result.bytes}`)

      expect(() => new URL(result.url)).not.toThrow()
      expect(result.bytes).toBeGreaterThan(0)
      expect(result.file.endsWith('.html')).toBe(true)
      const info = await stat(result.file)
      expect(info.isFile()).toBe(true)
    },
    CASE_TIMEOUT_MS,
  )
})
