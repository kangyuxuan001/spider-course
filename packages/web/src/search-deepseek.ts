/**
 * DeepSeek Search provider。
 *
 * 调用 `POST /v1/tools/search` 的原始 JSON API；只取标题、链接与摘要，
 * 不请求正文（`need_content: false`），正文交给 `web_fetch`。
 * 缺少 key 时 `available()` 返回 false，由 `ctx.web` 切到链中的下一个。
 *
 * @module @coridis/web/search-deepseek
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

export const name = 'web-search-deepseek'

export const inject = ['web']

export interface DeepSeekSearchConfig {
  apiKeyEnv: string
  /** 只填 origin；代码拼 `/v1/tools/search`。 */
  baseUrl: string
  timeoutMs: number
  maxResults: number
}

export const DeepSeekSearchConfig: z<DeepSeekSearchConfig> = z.object({
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrl: z.string().default('https://api.deepseek.com'),
  timeoutMs: z.natural().default(20_000),
  maxResults: z.natural().default(5),
})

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

const MAX_SNIPPET_CHARS = 1_000

function mapSources(results: readonly unknown[]): WebSearchSource[] {
  return results.flatMap((item): WebSearchSource[] => {
    if (!item || typeof item !== 'object') return []
    const record = item as Record<string, unknown>
    const title = text(record.title)
    const url = text(record.url)
    if (!title || !url || !isHttpUrl(url)) return []
    const raw = text(record.summary) ?? text(record.snippet)
    const snippet = raw
      ? raw.length > MAX_SNIPPET_CHARS
        ? raw.slice(0, MAX_SNIPPET_CHARS)
        : raw
      : undefined
    const date = text(record.date)
    return [{ title, url, ...(snippet ? { snippet } : {}), ...(date ? { date } : {}) }]
  })
}

export class DeepSeekSearchProvider implements WebSearchProvider {
  readonly id = 'deepseek'

  constructor(readonly config: DeepSeekSearchConfig) {}

  available(): boolean {
    return Boolean(text(process.env[this.config.apiKeyEnv]))
  }

  async search(request: WebSearchRequest): Promise<WebSearchResult> {
    const query = request.query.trim()
    if (!query) throw new WebError('INVALID_QUERY', 'search query must not be empty')
    if ([...query].length > 128) {
      throw new WebError('INVALID_QUERY', 'search query must be at most 128 characters')
    }

    const key = text(process.env[this.config.apiKeyEnv])
    if (!key) throw new WebError('NO_PROVIDER', `missing ${this.config.apiKeyEnv}`)

    const count = Math.min(50, Math.max(1, Math.trunc(request.limit ?? this.config.maxResults)))
    const timeout = AbortSignal.timeout(this.config.timeoutMs)
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout

    let response: Response
    try {
      response = await fetch(new URL('/v1/tools/search', this.config.baseUrl), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ query, count, need_content: false }),
        signal,
      })
    } catch (error) {
      if (request.signal?.aborted) throw new WebError('ABORTED', 'search aborted', { cause: error })
      if (timeout.aborted) throw new WebError('TIMEOUT', 'search timed out', { cause: error })
      throw new WebError('HTTP_ERROR', 'search request failed', { cause: error })
    }

    if (!response.ok) {
      throw new WebError('HTTP_ERROR', `DeepSeek search HTTP ${response.status}`, {
        status: response.status,
      })
    }

    let data: unknown
    try {
      data = await response.json()
    } catch (error) {
      throw new WebError('PARSE', 'DeepSeek search returned invalid JSON', { cause: error })
    }

    const results = (data as { results?: unknown } | null)?.results
    if (!Array.isArray(results)) {
      throw new WebError('PARSE', 'DeepSeek search response has no results array')
    }

    return { query, sources: mapSources(results) }
  }
}

export function apply(ctx: Context, config: DeepSeekSearchConfig): void {
  const provider = new DeepSeekSearchProvider(config)
  ctx.effect(() => ctx.web.registerSearch(provider))
}
