/**
 * Web seam：`ctx.web`。
 *
 * 只保存 provider 注册表与选路，不含任何 HTTP / HTML 逻辑；provider 在
 * `http-fetch.ts`、`search-duckduckgo.ts`，consumer 在 `tools.ts`。
 *
 * @module @coridis/web/web
 */

import { Context, Service } from 'cordis'
import { WebError } from './types.ts'
import type {
  WebFetchProvider,
  WebFetchRequest,
  WebFetchResult,
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
} from './types.ts'

declare module 'cordis' {
  interface Context {
    web: WebRuntime
  }
}

export class WebRuntime extends Service {
  private readonly searchProviders: WebSearchProvider[] = []
  private readonly fetchProviders: WebFetchProvider[] = []

  constructor(ctx: Context) {
    super(ctx, 'web')
  }

  /** 注册搜索 provider；返回精确的 disposer。 */
  registerSearch(provider: WebSearchProvider): () => void {
    if (this.searchProviders.some((entry) => entry.id === provider.id)) {
      throw new Error(`@coridis/web: search provider '${provider.id}' is already registered`)
    }
    this.searchProviders.push(provider)
    return () => {
      const index = this.searchProviders.indexOf(provider)
      if (index >= 0) this.searchProviders.splice(index, 1)
    }
  }

  /** 注册抓取 provider；返回精确的 disposer。 */
  registerFetch(provider: WebFetchProvider): () => void {
    if (this.fetchProviders.some((entry) => entry.id === provider.id)) {
      throw new Error(`@coridis/web: fetch provider '${provider.id}' is already registered`)
    }
    this.fetchProviders.push(provider)
    return () => {
      const index = this.fetchProviders.indexOf(provider)
      if (index >= 0) this.fetchProviders.splice(index, 1)
    }
  }

  async search(request: WebSearchRequest): Promise<WebSearchResult> {
    request.signal?.throwIfAborted()
    let failure: unknown
    for (const provider of this.searchProviders) {
      if (!(await provider.available())) continue
      try {
        return await provider.search(request)
      } catch (error) {
        failure = error
      }
    }
    throw failure ?? new WebError('NO_PROVIDER', '@coridis/web: no search provider available')
  }

  async fetch(request: WebFetchRequest): Promise<WebFetchResult> {
    request.signal?.throwIfAborted()
    let failure: unknown
    for (const provider of this.fetchProviders) {
      if (!(await provider.available())) continue
      try {
        return await provider.fetch(request)
      } catch (error) {
        failure = error
      }
    }
    throw failure ?? new WebError('NO_PROVIDER', '@coridis/web: no fetch provider available')
  }

  searchReady(): boolean {
    return this.searchProviders.length > 0
  }

  fetchReady(): boolean {
    return this.fetchProviders.length > 0
  }
}
