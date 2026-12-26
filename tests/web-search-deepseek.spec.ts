import { createServer, type Server } from 'node:http'
import { Context } from 'cordis'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as web from '../packages/web/src/index.ts'
import {
  DeepSeekSearchProvider,
  type DeepSeekSearchConfig,
} from '../packages/web/src/search-deepseek.ts'
import { WebError, type WebSearchProvider } from '../packages/web/src/types.ts'
import { WebRuntime } from '../packages/web/src/web.ts'

const KEY_ENV = 'TEST_DEEPSEEK_KEY'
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
let reply = { status: 200, body: {} as unknown }

function makeProvider(overrides: Partial<DeepSeekSearchConfig> = {}): DeepSeekSearchProvider {
  return new DeepSeekSearchProvider({
    apiKeyEnv: KEY_ENV,
    baseUrl: origin,
    timeoutMs: 5_000,
    maxResults: 5,
    ...overrides,
  })
}

function fake(
  id: string,
  search: WebSearchProvider['search'],
  available: WebSearchProvider['available'] = () => true,
): WebSearchProvider {
  return { id, available, search }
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
        .end(JSON.stringify(reply.body))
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
  reply = { status: 200, body: { results: [] } }
})

describe('DeepSeek Search provider', () => {
  it('sends the documented request and maps results', async () => {
    reply = {
      status: 200,
      body: {
        results: [
          {
            title: 'Cordis',
            url: 'https://example.com/cordis',
            snippet: 'short',
            summary: 'long',
            date: '2026-12-02',
            site_name: 'example',
          },
          { url: 'https://example.com/no-title' },
          { title: 'Bad scheme', url: 'ftp://example.com' },
        ],
      },
    }

    const result = await makeProvider().search({ query: '  cordis  ', limit: 7 })

    expect(seen.method).toBe('POST')
    expect(seen.path).toBe('/v1/tools/search')
    expect(seen.authorization).toBe(`Bearer ${KEY}`)
    expect(seen.body).toEqual({ query: 'cordis', count: 7, need_content: false })
    expect(result).toEqual({
      query: 'cordis',
      sources: [
        {
          title: 'Cordis',
          url: 'https://example.com/cordis',
          snippet: 'long',
          date: '2026-12-02',
        },
      ],
    })
  })

  it('caps long snippets at 1,000 characters', async () => {
    reply = {
      status: 200,
      body: { results: [{ title: 'T', url: 'https://example.com', summary: 'a'.repeat(1500) }] },
    }
    const result = await makeProvider().search({ query: 'q' })
    expect(result.sources[0]!.snippet).toHaveLength(1_000)
  })

  it('clamps count to 1–50 and falls back to maxResults', async () => {
    const provider = makeProvider({ maxResults: 5 })
    await provider.search({ query: 'q', limit: 100 })
    expect(seen.body).toMatchObject({ count: 50 })

    await provider.search({ query: 'q', limit: 0 })
    expect(seen.body).toMatchObject({ count: 1 })

    await provider.search({ query: 'q' })
    expect(seen.body).toMatchObject({ count: 5 })
  })

  it('treats empty results as a normal success', async () => {
    reply = { status: 200, body: { results: [] } }
    await expect(makeProvider().search({ query: 'nothing' })).resolves.toEqual({
      query: 'nothing',
      sources: [],
    })
  })

  it('reports HTTP status without leaking the key', async () => {
    reply = { status: 429, body: { error: 'rate limited' } }
    const error = await makeProvider()
      .search({ query: 'q' })
      .catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(WebError)
    expect(error).toMatchObject({ code: 'HTTP_ERROR', status: 429 })
    expect((error as Error).message).not.toContain(KEY)
  })

  it('rejects invalid queries and is unavailable without a key', async () => {
    await expect(makeProvider().search({ query: '   ' })).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    })
    await expect(makeProvider().search({ query: 'x'.repeat(129) })).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    })

    delete process.env[KEY_ENV]
    try {
      const provider = makeProvider()
      expect(provider.available()).toBe(false)
      await expect(provider.search({ query: 'q' })).rejects.toMatchObject({ code: 'NO_PROVIDER' })
    } finally {
      process.env[KEY_ENV] = KEY
    }
  })
})

describe('search provider chain', () => {
  async function runtime(): Promise<WebRuntime> {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    return ctx.web
  }

  it('tries providers in order and cools down a failed provider', async () => {
    const runtimeService = await runtime()
    const order: string[] = []
    let firstCalls = 0

    runtimeService.registerSearch(
      fake('first', async () => {
        firstCalls += 1
        throw new WebError('HTTP_ERROR', 'boom', { status: 500 })
      }),
    )
    runtimeService.registerSearch(
      fake('second', async (request) => {
        order.push('second')
        return { query: request.query, sources: [{ title: 'ok', url: 'https://example.com' }] }
      }),
    )

    await expect(runtimeService.search({ query: 'q' })).resolves.toMatchObject({
      sources: [{ title: 'ok' }],
    })
    await runtimeService.search({ query: 'q' })

    expect(firstCalls).toBe(1)
    expect(order).toEqual(['second', 'second'])
  })

  it('does not cool down a provider on request errors', async () => {
    const runtimeService = await runtime()
    let firstCalls = 0
    runtimeService.registerSearch(
      fake('first', async () => {
        firstCalls += 1
        throw new WebError('HTTP_ERROR', 'bad request', { status: 400 })
      }),
    )
    runtimeService.registerSearch(
      fake('second', async (request) => ({ query: request.query, sources: [] })),
    )

    await runtimeService.search({ query: 'q' })
    await runtimeService.search({ query: 'q' })
    expect(firstCalls).toBe(2)
  })

  it('stops the chain on abort and skips unavailable providers', async () => {
    const runtimeService = await runtime()
    let secondCalled = false

    runtimeService.registerSearch(
      fake('first', async () => {
        throw new WebError('ABORTED', 'cancelled')
      }),
    )
    runtimeService.registerSearch(
      fake('unavailable', async () => {
        secondCalled = true
        return { query: '', sources: [] }
      }, () => false),
    )
    runtimeService.registerSearch(
      fake('second', async (request) => {
        secondCalled = true
        return { query: request.query, sources: [] }
      }),
    )

    await expect(runtimeService.search({ query: 'q' })).rejects.toMatchObject({ code: 'ABORTED' })
    expect(secondCalled).toBe(false)
  })

  it('fails with NO_PROVIDER when the chain is empty', async () => {
    const runtimeService = await runtime()
    await expect(runtimeService.search({ query: 'q' })).rejects.toMatchObject({
      code: 'NO_PROVIDER',
    })
  })
})

describe('search chain configuration', () => {
  it('rejects empty, unknown and duplicate chains', async () => {
    const cases: Array<{ config: Partial<web.Config>; message: RegExp }> = [
      { config: { search: true, searchProviders: [] }, message: /must not be empty/ },
      { config: { search: true, searchProviders: ['nope'] }, message: /unknown search provider/ },
      {
        config: { search: true, searchProviders: ['sogou', 'sogou'] },
        message: /duplicate search provider/,
      },
    ]

    for (const item of cases) {
      const ctx = new Context()
      await expect(ctx.plugin(web, item.config as web.Config)).rejects.toThrow(item.message)
    }
  })
})
