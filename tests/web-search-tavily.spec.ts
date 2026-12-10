import { createServer, type Server } from 'node:http'
import { Context } from 'cordis'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TavilySearchProvider, type TavilyConfig } from '../packages/web/src/search-tavily.ts'
import { WebError, type WebSearchProvider } from '../packages/web/src/types.ts'
import { WebRuntime } from '../packages/web/src/web.ts'

const KEY_ENV = 'TEST_TAVILY_KEY'
const KEY = 'tvly-test-secret'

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

function makeProvider(overrides: Partial<TavilyConfig> = {}): TavilySearchProvider {
  return new TavilySearchProvider({
    apiKeyEnv: KEY_ENV,
    baseUrl: origin,
    timeoutMs: 5_000,
    maxResults: 5,
    searchDepth: 'basic',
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
  reply = { status: 200, body: { results: [] } }
})

describe('Tavily Search provider', () => {
  it('sends the documented request and maps results', async () => {
    reply = {
      status: 200,
      body: {
        results: [
          {
            title: 'Cordis',
            url: 'https://example.com/cordis',
            content: '  clean snippet  ',
            published_date: '2026-12-02',
            score: 0.81,
          },
          { url: 'https://example.com/no-title' },
          { title: 'Bad scheme', url: 'ftp://example.com', content: 'x' },
        ],
      },
    }

    const result = await makeProvider().search({ query: '  cordis  ', limit: 7 })

    expect(seen.method).toBe('POST')
    expect(seen.path).toBe('/search')
    expect(seen.authorization).toBe(`Bearer ${KEY}`)
    expect(seen.body).toEqual({
      query: 'cordis',
      max_results: 7,
      search_depth: 'basic',
      topic: 'general',
      chunks_per_source: 1,
    })
    expect(result).toEqual({
      query: 'cordis',
      sources: [
        {
          title: 'Cordis',
          url: 'https://example.com/cordis',
          snippet: 'clean snippet',
          date: '2026-12-02',
        },
      ],
    })
  })

  it('clamps max_results to 1–20 and caps long snippets', async () => {
    const provider = makeProvider({ maxResults: 5 })

    await provider.search({ query: 'q', limit: 100 })
    expect(seen.body).toMatchObject({ max_results: 20 })

    await provider.search({ query: 'q', limit: 0 })
    expect(seen.body).toMatchObject({ max_results: 1 })

    await provider.search({ query: 'q' })
    expect(seen.body).toMatchObject({ max_results: 5 })

    reply = {
      status: 200,
      body: {
        results: [{ title: 'Long', url: 'https://example.com/long', content: 'x'.repeat(2500) }],
      },
    }
    const result = await provider.search({ query: 'q' })
    expect(result.sources[0]!.snippet).toHaveLength(2_000)
  })

  it('omits chunks_per_source for ultra-fast searches', async () => {
    await makeProvider({ searchDepth: 'ultra-fast' }).search({ query: 'q' })
    expect(seen.body).toEqual({
      query: 'q',
      max_results: 5,
      search_depth: 'ultra-fast',
      topic: 'general',
    })
  })

  it('treats empty results as a normal success', async () => {
    await expect(makeProvider().search({ query: 'nothing' })).resolves.toEqual({
      query: 'nothing',
      sources: [],
    })
  })

  it('reports HTTP status without leaking the key', async () => {
    reply = { status: 429, body: { detail: { error: 'rate limited' } } }
    const error = await makeProvider()
      .search({ query: 'q' })
      .catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(WebError)
    expect(error).toMatchObject({ code: 'HTTP_ERROR', status: 429 })
    expect((error as Error).message).not.toContain(KEY)
  })

  it('rejects empty queries and malformed responses', async () => {
    await expect(makeProvider().search({ query: '   ' })).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    })

    reply = { status: 200, raw: 'not json' }
    await expect(makeProvider().search({ query: 'q' })).rejects.toMatchObject({ code: 'PARSE' })

    reply = { status: 200, body: {} }
    await expect(makeProvider().search({ query: 'q' })).rejects.toMatchObject({ code: 'PARSE' })
  })

  it('is unavailable without a key', async () => {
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

describe('Tavily in the search chain', () => {
  async function runtime(): Promise<WebRuntime> {
    const ctx = new Context()
    await ctx.plugin(WebRuntime)
    return ctx.web
  }

  it('does not cool down Tavily on 422 validation errors', async () => {
    const runtimeService = await runtime()
    let tavilyCalls = 0

    runtimeService.registerSearch(
      fake('tavily', async () => {
        tavilyCalls += 1
        throw new WebError('HTTP_ERROR', 'invalid field', { status: 422 })
      }),
    )
    runtimeService.registerSearch(
      fake('fallback', async (request) => ({ query: request.query, sources: [] })),
    )

    await runtimeService.search({ query: 'q' })
    await runtimeService.search({ query: 'q' })
    expect(tavilyCalls).toBe(2)
  })
})
