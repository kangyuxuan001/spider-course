/**
 * Tavily Search provider。
 *
 * 调用 `POST /search` 的 JSON API；只取标题、链接与 `content` 摘要，
 * 不请求正文（`include_raw_content: false`），正文交给 `web_fetch`。
 * 缺少 key 时 `available()` 返回 false，由 `ctx.web` 切到链中的下一个。
 *
 * @module @coridis/web/search-tavily
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import {
  WebError,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
  type WebSearchSource,
} from './types.ts'

export const name = 'web-search-tavily'

export const inject = ['web']

export type TavilySearchDepth = 'basic' | 'fast' | 'ultra-fast' | 'advanced'

export interface TavilyConfig {
  apiKeyEnv: string
  /** 只填 origin；代码拼 `/search`。 */
  baseUrl: string
  timeoutMs: number
  maxResults: number
  searchDepth: TavilySearchDepth
}

export const TavilyConfig: z<TavilyConfig> = z.object({
  apiKeyEnv: z.string().default('TAVILY_API_KEY'),
  baseUrl: z.string().default('https://api.tavily.com'),
  timeoutMs: z.natural().default(20_000),
  maxResults: z.natural().default(5),
  searchDepth: z
    .union([z.const('basic'), z.const('fast'), z.const('ultra-fast'), z.const('advanced')])
    .default('basic'),
})

/** 单条摘要上限，避免一次搜索把过多正文塞进上下文。 */
const MAX_SNIPPET_CHARS = 2_000

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function mapSources(results: readonly unknown[]): WebSearchSource[] {
  return results.flatMap((item): WebSearchSource[] => {
    if (!item || typeof item !== 'object') return []
    const record = item as Record<string, unknown>
    const title = text(record.title)
    const url = text(record.url)
    if (!title || !url || !isHttpUrl(url)) return []
    const content = text(record.content)?.trim()
    const snippet = content
      ? content.length > MAX_SNIPPET_CHARS
        ? content.slice(0, MAX_SNIPPET_CHARS)
        : content
      : undefined
    const date = text(record.published_date)
    return [{ title, url, ...(snippet ? { snippet } : {}), ...(date ? { date } : {}) }]
  })
}

export class TavilySearchProvider implements WebSearchProvider {
  readonly id = 'tavily'

  constructor(readonly config: TavilyConfig) {}

  available(): boolean {
    return Boolean(text(process.env[this.config.apiKeyEnv]))
  }

  async search(request: WebSearchRequest): Promise<WebSearchResult> {
    const query = request.query.trim()
    if (!query) throw new WebError('INVALID_QUERY', 'search query must not be empty')

    const key = text(process.env[this.config.apiKeyEnv])
    if (!key) throw new WebError('NO_PROVIDER', `missing ${this.config.apiKeyEnv}`)

    const maxResults = Math.min(20, Math.max(1, Math.trunc(request.limit ?? this.config.maxResults)))
    const timeout = AbortSignal.timeout(this.config.timeoutMs)
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout

    let response: Response
    try {
      response = await fetch(new URL('/search', this.config.baseUrl), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          query,
          max_results: maxResults,
          search_depth: this.config.searchDepth,
          topic: 'general',
          // ultra-fast 不支 chunks_per_source，传了会被判为参数错误。
          ...(this.config.searchDepth === 'ultra-fast' ? {} : { chunks_per_source: 1 }),
        }),
        signal,
      })
    } catch (error) {
      if (request.signal?.aborted) throw new WebError('ABORTED', 'search aborted', { cause: error })
      if (timeout.aborted) throw new WebError('TIMEOUT', 'search timed out', { cause: error })
      throw new WebError('HTTP_ERROR', 'search request failed', { cause: error })
    }

    if (!response.ok) {
      throw new WebError('HTTP_ERROR', `Tavily search HTTP ${response.status}`, {
        status: response.status,
      })
    }

    let data: unknown
    try {
      data = await response.json()
    } catch (error) {
      throw new WebError('PARSE', 'Tavily search returned invalid JSON', { cause: error })
    }

    const results = (data as { results?: unknown } | null)?.results
    if (!Array.isArray(results)) {
      throw new WebError('PARSE', 'Tavily search response has no results array')
    }

    return { query, sources: mapSources(results) }
  }
}

export function apply(ctx: Context, config: TavilyConfig): void {
  const provider = new TavilySearchProvider(config)
  ctx.effect(() => ctx.web.registerSearch(provider))
}
