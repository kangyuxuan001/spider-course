import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import { SearchRouter } from '../packages/web/src/search-routing.ts'
import { WebError, type WebFetchProvider, type WebSearchProvider } from '../packages/web/src/types.ts'
import { WebRuntime } from '../packages/web/src/web.ts'

function router(): { router: SearchRouter; advance: (ms: number) => void } {
  let now = 1_000
  return {
    router: new SearchRouter(
      { mode: 'adaptive', hitWindowMs: 1_000, explorationEvery: 100, statsTtlMs: 60_000 },
      () => now,
    ),
    advance(ms) {
      now += ms
    },
  }
}

function searchProvider(id: string, search: WebSearchProvider['search']): WebSearchProvider {
  return { id, available: () => true, search }
}

function source(url = 'https://example.com/a') {
  return [{ title: 'A', url, snippet: 's' }]
}

describe('SearchRouter', () => {
  it('keeps the configured order in fixed mode', () => {
    const fixed = new SearchRouter({ mode: 'fixed' })
    fixed.observeSuccess('a', 0, 5, 10, 1_000)
    fixed.observeSuccess('b', 5, 5, 10, 1_000)
    expect(fixed.order(['a', 'b'])).toEqual(['a', 'b'])
  })

  it('demotes a provider that returns no results', () => {
    const { router: service } = router()
    service.observeSuccess('a', 0, 5, 10, 1_000)
    expect(service.order(['a', 'b'])).toEqual(['b', 'a'])
  })

  it('promotes a provider whose result is fetched shortly after', () => {
    const { router: service } = router()
    service.observeSuccess('a', 5, 5, 10, 1_000)
    service.observeSuccess('b', 5, 5, 10, 1_000)
    expect(service.order(['a', 'b'])).toEqual(['a', 'b'])

    service.noteResults('b', ['https://example.com/a#section'])
    service.noteFetchSuccess(['https://example.com/a'])
    expect(service.order(['a', 'b'])).toEqual(['b', 'a'])
  })

  it('ignores fetches outside the hit window', () => {
    const { router: service, advance } = router()
    service.observeSuccess('a', 5, 5, 10, 1_000)
    service.observeSuccess('b', 5, 5, 10, 1_000)
    service.noteResults('b', ['https://example.com/a'])
    advance(1_001)
    service.noteFetchSuccess(['https://example.com/a'])
    expect(service.order(['a', 'b'])).toEqual(['a', 'b'])
  })

  it('demotes a provider after a hard failure', () => {
    const { router: service } = router()
    service.observeFailure('a')
    expect(service.order(['a', 'b'])).toEqual(['b', 'a'])
  })

  it('resets stale stats back to the baseline', () => {
    const { router: service, advance } = router()
    service.observeSuccess('a', 0, 5, 10, 1_000)
    expect(service.snapshot('a')!.quality).toBeLessThan(0.5)

    advance(60_001)
    expect(service.snapshot('a')!.quality).toBe(0.5)
    expect(service.order(['a', 'b'])).toEqual(['a', 'b'])
  })

  it('rotates one provider to the front during exploration', () => {
    const service = new SearchRouter({
      mode: 'adaptive',
      explorationEvery: 2,
    })
    expect(service.order(['a', 'b'])).toEqual(['a', 'b'])
    expect(service.order(['a', 'b'])).toEqual(['b', 'a'])
    expect(service.order(['a', 'b'])).toEqual(['a', 'b'])
    expect(service.order(['a', 'b'])).toEqual(['a', 'b'])
  })
})

describe('WebRuntime adaptive routing', () => {
  async function runtime(routing?: { mode: 'adaptive' | 'fixed' }): Promise<WebRuntime> {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, routing ? { routing } : {})
    return ctx.web
  }

  it('switches to a provider that returned usable results', async () => {
    const service = await runtime()
    const calls: string[] = []
    service.registerSearch(
      searchProvider('a', async (request) => {
        calls.push('a')
        return { query: request.query, sources: [] }
      }),
    )
    service.registerSearch(
      searchProvider('b', async (request) => {
        calls.push('b')
        return { query: request.query, sources: source() }
      }),
    )

    await service.search({ query: 'q' })
    await service.search({ query: 'q' })
    await service.search({ query: 'q' })

    expect(calls).toEqual(['a', 'b', 'b'])
  })

  it('keeps the baseline order in fixed mode', async () => {
    const service = await runtime({ mode: 'fixed' })
    const calls: string[] = []
    service.registerSearch(
      searchProvider('a', async (request) => {
        calls.push('a')
        return { query: request.query, sources: [] }
      }),
    )
    service.registerSearch(
      searchProvider('b', async (request) => {
        calls.push('b')
        return { query: request.query, sources: source() }
      }),
    )

    await service.search({ query: 'q' })
    await service.search({ query: 'q' })
    expect(calls).toEqual(['a', 'a'])
  })

  it('rewards a provider when web_fetch reads one of its results', async () => {
    const service = await runtime()
    service.registerSearch(
      searchProvider('a', async (request) => ({
        query: request.query,
        sources: source(),
      })),
    )
    const fetch: WebFetchProvider = {
      id: 'http',
      available: () => true,
      async fetch(request) {
        return { url: request.url, text: 'ok', truncated: false }
      },
    }
    service.registerFetch(fetch)

    await service.search({ query: 'q' })
    expect(service.searchStats('a')!.hit).toBe(0)
    await service.fetch({ url: 'https://example.com/a' })
    expect(service.searchStats('a')!.hit).toBeGreaterThan(0)
  })

  it('still stops on abort before trying the next provider', async () => {
    const service = await runtime()
    let secondCalled = false
    service.registerSearch(
      searchProvider('a', async () => {
        throw new WebError('ABORTED', 'cancelled')
      }),
    )
    service.registerSearch(
      searchProvider('b', async (request) => {
        secondCalled = true
        return { query: request.query, sources: [] }
      }),
    )

    await expect(service.search({ query: 'q' })).rejects.toMatchObject({ code: 'ABORTED' })
    expect(secondCalled).toBe(false)
  })
})
