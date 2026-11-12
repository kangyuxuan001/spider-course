/**
 * DuckDuckGo HTML 端点搜索 provider。
 *
 * 无 key、结果稳定但可能被限流；失败返回 `WebError`，由工具转成 error result。
 *
 * @module @coridis/web/search-duckduckgo
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import { decodeEntities } from './http-fetch.ts'
import {
  WebError,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
  type WebSearchSource,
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

function plainText(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function resultUrl(href: string): string | undefined {
  try {
    const url = new URL(href, 'https://duckduckgo.com')
    const target = url.searchParams.get('uddg')
    const value = target ? new URL(target) : url
    return value.protocol === 'http:' || value.protocol === 'https:' ? value.href : undefined
  } catch {
    return undefined
  }
}

/** 解析 DuckDuckGo HTML 端点的结果链接与摘要。 */
export function parseResults(html: string, limit: number): WebSearchSource[] {
  const sources: WebSearchSource[] = []
  const anchors = [...html.matchAll(/<a\b([^>]*\bclass="[^"]*result__a[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi)]
  const snippets = [...html.matchAll(/<(?:a|div)\b[^>]*\bclass="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi)]

  for (let index = 0; index < anchors.length && sources.length < limit; index += 1) {
    const match = anchors[index]!
    const href = /\bhref="([^"]+)"/i.exec(match[1] ?? '')?.[1]
    const title = plainText(match[2] ?? '')
    const url = href ? resultUrl(href) : undefined
    if (!title || !url) continue
    const snippet = plainText(snippets[index]?.[1] ?? '')
    sources.push({ title, url, ...(snippet ? { snippet } : {}) })
  }
  return sources
}

export class DuckDuckGoSearchProvider implements WebSearchProvider {
  readonly id = 'duckduckgo'

  constructor(readonly config: DuckDuckGoConfig) {}

  available(): boolean {
    return true
  }

  async search(request: WebSearchRequest): Promise<WebSearchResult> {
    const timeout = AbortSignal.timeout(20_000)
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout
    const endpoint = new URL(this.config.endpoint)
    endpoint.searchParams.set('q', request.query)

    let response: Response
    try {
      response = await fetch(endpoint, {
        headers: { 'user-agent': 'coridis/0.0.0' },
        signal,
      })
    } catch (error) {
      if (request.signal?.aborted) throw new WebError('ABORTED', 'search aborted', { cause: error })
      if (timeout.aborted) throw new WebError('TIMEOUT', 'search timed out', { cause: error })
      throw new WebError('HTTP_ERROR', `search failed: ${request.query}`, { cause: error })
    }

    if (!response.ok) {
      throw new WebError('HTTP_ERROR', `HTTP ${response.status} ${response.statusText}`)
    }

    const html = await response.text()
    const limit = Math.max(0, request.limit ?? this.config.maxResults)
    return { query: request.query, sources: parseResults(html, limit) }
  }
}

export function apply(ctx: Context, config: DuckDuckGoConfig): void {
  const provider = new DuckDuckGoSearchProvider(config)
  ctx.effect(() => ctx.web.registerSearch(provider))
}
