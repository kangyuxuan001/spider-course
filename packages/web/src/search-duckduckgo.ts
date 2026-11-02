/**
 * DuckDuckGo HTML 端点搜索 provider。
 *
 * 无 key、结果稳定但可能被限流；失败返回 `WebError`，由工具转成 error result。
 *
 * @module @coridis/web/search-duckduckgo
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import {
  WebError,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
} from './types.ts'

export const name = 'web-search-duckduckgo'

export const inject = ['web']

export interface DuckDuckGoConfig {
  endpoint: string
  maxResults: number
}

export const DuckDuckGoConfig: z<DuckDuckGoConfig> = z.object({
  endpoint: z.string().default('https://html.duckduckgo.com/html/'),
  maxResults: z.natural().default(5),
})

export class DuckDuckGoSearchProvider implements WebSearchProvider {
  readonly id = 'duckduckgo'

  constructor(readonly config: DuckDuckGoConfig) {}

  available(): boolean {
    return true
  }

  search(_request: WebSearchRequest): Promise<WebSearchResult> {
    return Promise.reject(
      new WebError(
        'NOT_IMPLEMENTED',
        '@coridis/web: DuckDuckGoSearchProvider.search() is not implemented',
      ),
    )
  }
}

export function apply(ctx: Context, config: DuckDuckGoConfig): void {
  const provider = new DuckDuckGoSearchProvider(config)
  ctx.effect(() => ctx.web.registerSearch(provider))
}
