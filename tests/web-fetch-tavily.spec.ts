import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TavilyFetchProvider } from '../packages/web/src/fetch-tavily.ts'

const ENV = 'TEST_TAVILY_KEY'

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

function provider(maxBytes = 1_000_000): TavilyFetchProvider {
  return new TavilyFetchProvider({
    apiKeyEnv: ENV,
    baseUrl: `http://127.0.0.1:${port}`,
    timeoutMs: 2_000,
    maxBytes,
    extractDepth: 'basic',
  })
}

describe('tavily fetch provider', () => {
  it('calls /extract with the URL and maps raw_content', async () => {
    body = {
      results: [{ url: 'https://example.com/final', raw_content: '# Hello' }],
      failed_results: [],
    }

    const result = await provider().fetch({ url: 'https://example.com/start' })

    expect(result).toEqual({
      url: 'https://example.com/final',
      text: '# Hello',
      truncated: false,
    })
    expect(lastRequest).toEqual({
      path: '/extract',
      auth: 'Bearer test-key',
      body: {
        urls: ['https://example.com/start'],
        extract_depth: 'basic',
        format: 'markdown',
        timeout: 1,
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
    body = { detail: 'rate limited' }

    await expect(provider().fetch({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'HTTP_ERROR',
      status: 429,
    })
  })

  it('rejects failed_results and truncates content', async () => {
    body = {
      results: [],
      failed_results: [{ url: 'https://example.com', error: 'Failed to retrieve content' }],
    }
    await expect(provider().fetch({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'PARSE',
    })

    body = { results: [{ url: 'https://example.com', raw_content: 'abcdefghij' }] }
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
