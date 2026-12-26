import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { FirecrawlFetchProvider } from '../packages/web/src/fetch-firecrawl.ts'

const ENV = 'TEST_FIRECRAWL_KEY'

let server: Server
let port = 0
let status = 200
let body: unknown = {}
let lastRequest: { path?: string; auth?: string; body?: unknown } = {}

beforeAll(async () => {
  process.env[ENV] = 'test-key'
  server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => (raw += chunk))
    request.on('end', () => {
      lastRequest = {
        path: request.url,
        auth: request.headers.authorization,
        body: JSON.parse(raw || '{}'),
      }
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no server address')
  port = address.port
})

beforeEach(() => {
  status = 200
  body = {}
  lastRequest = {}
})

afterAll(async () => {
  delete process.env[ENV]
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
})

function provider(maxBytes = 1_000_000): FirecrawlFetchProvider {
  return new FirecrawlFetchProvider({
    apiKeyEnv: ENV,
    baseUrl: `http://127.0.0.1:${port}`,
    timeoutMs: 2_000,
    maxBytes,
  })
}

describe('firecrawl fetch provider', () => {
  it('calls /v2/scrape with the v2 body and maps markdown', async () => {
    body = {
      success: true,
      data: {
        markdown: '# Hello',
        metadata: { title: 'Example', sourceURL: 'https://example.com/final' },
      },
    }

    const result = await provider().fetch({ url: 'https://example.com/start' })

    expect(result).toEqual({
      url: 'https://example.com/final',
      title: 'Example',
      text: '# Hello',
      truncated: false,
    })
    expect(lastRequest).toEqual({
      path: '/v2/scrape',
      auth: 'Bearer test-key',
      body: {
        url: 'https://example.com/start',
        formats: ['markdown'],
        onlyMainContent: true,
        timeout: 1000,
      },
    })
  })

  it('is unavailable without a key', () => {
    delete process.env[ENV]
    try {
      expect(provider().available()).toBe(false)
    } finally {
      process.env[ENV] = 'test-key'
    }
  })

  it('maps HTTP failures to HTTP_ERROR with status', async () => {
    status = 429
    body = { success: false, error: 'rate limited' }

    await expect(provider().fetch({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'HTTP_ERROR',
      status: 429,
    })
  })

  it('rejects unsuccessful payloads and truncates markdown', async () => {
    body = { success: false, error: 'nope' }
    await expect(provider().fetch({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'PARSE',
    })

    body = { success: true, data: { markdown: 'abcdefghij', metadata: { title: 'T' } } }
    const result = await provider(5).fetch({ url: 'https://example.com' })
    expect(result.truncated).toBe(true)
    expect(result.text).toBe('abcde')
  })

  it('rejects non-http URLs before calling the API', async () => {
    await expect(provider().fetch({ url: 'file:///etc/passwd' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_SCHEME',
    })
  })
})
