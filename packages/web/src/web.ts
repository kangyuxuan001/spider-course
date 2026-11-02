/**
 * Web seam：`ctx.web`。
 *
 * 只保存 provider 注册表与选路，不含任何 HTTP / HTML 逻辑；provider 在
 * `http-fetch.ts`、`search-duckduckgo.ts`，consumer 在 `tools.ts`。
 *
 * @module @coridis/web/web
 */

import { Context, Service } from 'cordis'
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
  constructor(ctx: Context) {
    super(ctx, 'web')
  }

  /** 注册搜索 provider；返回精确的 disposer。 */
  registerSearch(_provider: WebSearchProvider): () => void {
    throw new Error('@coridis/web: WebRuntime.registerSearch() is not implemented')
  }

  /** 注册抓取 provider；返回精确的 disposer。 */
  registerFetch(_provider: WebFetchProvider): () => void {
    throw new Error('@coridis/web: WebRuntime.registerFetch() is not implemented')
  }

  search(_request: WebSearchRequest): Promise<WebSearchResult> {
    throw new Error('@coridis/web: WebRuntime.search() is not implemented')
  }

  fetch(_request: WebFetchRequest): Promise<WebFetchResult> {
    throw new Error('@coridis/web: WebRuntime.fetch() is not implemented')
  }

  searchReady(): boolean {
    throw new Error('@coridis/web: WebRuntime.searchReady() is not implemented')
  }

  fetchReady(): boolean {
    throw new Error('@coridis/web: WebRuntime.fetchReady() is not implemented')
  }
}
