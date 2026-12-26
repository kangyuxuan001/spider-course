import { createServer, type Server } from 'node:http'
import { Context } from 'cordis'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as web from '../packages/web/src/index.ts'
import {
  DeepSeekFetchProvider,
  type DeepSeekFetchConfig,
} from '../packages/web/src/fetch-deepseek.ts'
import { WebError, type WebFetchProvider } from '../packages/web/src/types.ts'
import { WebRuntime } from '../packages/web/src/web.ts'

const KEY_ENV = 'TEST_DEEPSEEK_FETCH_KEY'
const KEY = 'test-secret'

interface SeenRequest {
  method?: string
  path?: string
  authorization?: string
  body?: unknown
}

let server: Server
let origin: string
let seen: SeenRequest = {}
let reply: { status: number; body?: unknown; raw?: string } = { status: 200, body: {} }

function makeProvider(overrides: Partial<DeepSeekFetchConfig> = {}): DeepSeekFetchProvider {
  return new DeepSeekFetchProvider({
    apiKeyEnv: KEY_ENV,
    baseUrl: origin,
    timeoutMs: 5_000,
    maxBytes: 1_000_000,
    ...overrides,
  })
}

function fake(
  id: string,
  fetch: WebFetchProvider['fetch'],
  available: WebFetchProvider['available'] = () => true,
): WebFetchProvider {
  return { id, available, fetch }
}

beforeAll(async () => {
  server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => (raw += chunk))
    request.on('end', () => {
      seen = {
        method: request.method,
        path: request.url,
        authorization: request.headers.authorization,
        body: raw ? JSON.parse(raw) : undefined,
      }
      response
        .writeHead(reply.status, { 'content-type': 'application/json' })
        .end(reply.raw ?? JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no server address')
  origin = `http://127.0.0.1:${address.port}`
  process.env[KEY_ENV] = KEY
})

afterAll(async () => {
  delete process.env[KEY_ENV]
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
})

beforeEach(() => {
  seen = {}
  reply = { status: 200, body: { title: '', content: '' } }
})

describe('DeepSeek Fetch provider', () => {
  it('sends the documented request and maps markdown content', async () => {
    reply = { status: 200, body: { title: 'Example', content: '# Example\n\nBody.' } }

    const result = await makeProvider().fetch({ url: ' https://example.com/a?b=1 ' })

    expect(seen.method).toBe('POST')
    expect(seen.path).toBe('/v1/tools/fetch')
    expect(seen.authorization).toBe(`Bearer ${KEY}`)
    expect(seen.body).toEqual({ url: 'https://example.com/a?b=1' })
    expect(result).toEqual({
      url: 'https://example.com/a?b=1',
      title: 'Example',
      text: '# Example\n\nBody.',
      truncated: false,
    })
  })

  it('omits an empty title and truncates at maxBytes on a code point boundary', async () => {
    reply = { status: 200, body: { title: '', content: '你好世界' } }

    const result = await makeProvider({ maxBytes: 5 }).fetch({ url: 'https://example.com' })

    expect(result.title).toBeUndefined()
    expect(result.truncated).toBe(true)
    expect(result.text).toBe('你')
    expect(new TextEncoder().encode(result.text).length).toBeLessThanOrEqual(5)
  })

  it('lets the request override maxBytes', async () => {
    reply = { status: 200, body: { title: 't', content: '你好世界' } }

    const result = await makeProvider({ maxBytes: 1_000 }).fetch({
      url: 'https://example.com',
      maxBytes: 3,
    })

    expect(result.text).toBe('你')
    expect(result.truncated).toBe(true)
  })

  it('rejects invalid URLs before making a request', async () => {
    const provider = makeProvider()

    await expect(provider.fetch({ url: 'not a url' })).rejects.toMatchObject({
      code: 'INVALID_URL',
    })
    await expect(provider.fetch({ url: '   ' })).rejects.toMatchObject({ code: 'INVALID_URL' })
    await expect(provider.fetch({ url: 'ftp://example.com' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_SCHEME',
    })
    await expect(provider.fetch({ url: 'https://user:pass@example.com' })).rejects.toMatchObject({
      code: 'INVALID_URL',
    })
    await expect(
      provider.fetch({ url: `https://example.com/${'a'.repeat(8192)}` }),
    ).rejects.toMatchObject({ code: 'INVALID_URL' })

    expect(seen).toEqual({})
  })

  it('reports HTTP status without leaking the key', async () => {
    reply = { status: 429, body: { error: 'rate limited' } }

    const error = await makeProvider()
      .fetch({ url: 'https://example.com' })
      .catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(WebError)
    expect(error).toMatchObject({ code: 'HTTP_ERROR', status: 429 })
    expect((error as Error).message).not.toContain(KEY)
  })

  it('rejects malformed responses and is unavailable without a key', async () => {
    reply = { status: 200, raw: 'not json' }
    await expect(makeProvider().fetch({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'PARSE',
    })

    reply = { status: 200, body: { title: 'no content' } }
    await expect(makeProvider().fetch({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'PARSE',
    })

    delete process.env[KEY_ENV]
    try {
      const provider = makeProvider()
      expect(provider.available()).toBe(false)
      await expect(provider.fetch({ url: 'https://example.com' })).rejects.toMatchObject({
        code: 'NO_PROVIDER',
      })
    } finally {
      process.env[KEY_ENV] = KEY
    }
  })
})

describe('fetch provider chain', () => {
  async function runtime(): Promise<WebRuntime> {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    return ctx.web
  }

  const ok = (request: { url: string }) => ({
    url: request.url,
    text: 'ok',
    truncated: false,
  })

  it('tries providers in order and cools down a failed provider', async () => {
    const runtimeService = await runtime()
    const order: string[] = []
    let firstCalls = 0

    runtimeService.registerFetch(
      fake('first', async () => {
        firstCalls += 1
        throw new WebError('HTTP_ERROR', 'rate limited', { status: 429 })
      }),
    )
    runtimeService.registerFetch(
      fake('second', async (request) => {
        order.push('second')
        return ok(request)
      }),
    )

    await expect(runtimeService.fetch({ url: 'https://example.com' })).resolves.toMatchObject({
      text: 'ok',
    })
    await runtimeService.fetch({ url: 'https://example.com' })

    expect(firstCalls).toBe(1)
    expect(order).toEqual(['second', 'second'])
  })

  it('does not cool down a provider on per-URL errors', async () => {
    const runtimeService = await runtime()
    let firstCalls = 0
    runtimeService.registerFetch(
      fake('first', async () => {
        firstCalls += 1
        throw new WebError('HTTP_ERROR', 'blocked', { status: 403 })
      }),
    )
    runtimeService.registerFetch(fake('second', async (request) => ok(request)))

    await runtimeService.fetch({ url: 'https://example.com/a' })
    await runtimeService.fetch({ url: 'https://example.com/b' })
    expect(firstCalls).toBe(2)
  })

  it('stops the chain on abort and skips unavailable providers', async () => {
    const runtimeService = await runtime()
    let secondCalled = false

    runtimeService.registerFetch(
      fake('first', async () => {
        throw new WebError('ABORTED', 'cancelled')
      }),
    )
    runtimeService.registerFetch(
      fake(
        'unavailable',
        async (request) => {
          secondCalled = true
          return ok(request)
        },
        () => false,
      ),
    )
    runtimeService.registerFetch(
      fake('second', async (request) => {
        secondCalled = true
        return ok(request)
      }),
    )

    await expect(runtimeService.fetch({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'ABORTED',
    })
    expect(secondCalled).toBe(false)
  })

  it('fails with NO_PROVIDER when the chain is empty', async () => {
    const runtimeService = await runtime()
    await expect(runtimeService.fetch({ url: 'https://example.com' })).rejects.toMatchObject({
      code: 'NO_PROVIDER',
    })
  })
})

describe('fetch chain configuration', () => {
  it('rejects empty, unknown and duplicate chains', async () => {
    const cases: Array<{ config: Partial<web.Config>; message: RegExp }> = [
      { config: { fetch: true, fetchProviders: [] }, message: /fetchProviders must not be empty/ },
      { config: { fetch: true, fetchProviders: ['nope'] }, message: /unknown fetch provider/ },
      {
        config: { fetch: true, fetchProviders: ['http', 'http'] },
        message: /duplicate fetch provider/,
      },
    ]

    for (const item of cases) {
      const ctx = new Context()
      await expect(
        ctx.plugin(web, { search: false, ...item.config } as web.Config),
      ).rejects.toThrow(item.message)
    }
  })

  it('wires the configured provider into ctx.web.fetch', async () => {
    reply = { status: 200, body: { title: 'Wired', content: '# Wired' } }
    const ctx = new Context()
    const fiber = await ctx.plugin(web, {
      search: false,
      fetch: true,
      fetchProviders: ['deepseek'],
      deepseek: { apiKeyEnv: KEY_ENV, baseUrl: origin },
      timeoutMs: 5_000,
      maxBytes: 1_000_000,
    } as web.Config)

    try {
      await expect(ctx.web.fetch({ url: 'https://example.com/page' })).resolves.toMatchObject({
        url: 'https://example.com/page',
        title: 'Wired',
        text: '# Wired',
        truncated: false,
      })
    } finally {
      await fiber.dispose()
    }
  })
})
