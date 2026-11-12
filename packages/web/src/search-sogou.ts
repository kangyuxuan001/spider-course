/**
 * 搜狗 HTML 搜索 provider。
 *
 * 搜狗的结果链接多为 `/link?url=...` 跳转页，provider 会在返回前解析出
 * 目标地址；解析失败的结果直接丢弃。
 *
 * @module @coridis/web/search-sogou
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

export const name = 'web-search-sogou'

export const inject = ['web']

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36'

export interface SogouConfig {
  endpoint: string
  maxResults: number
}

export const SogouConfig: z<SogouConfig> = z.object({
  endpoint: z.string().default('https://www.sogou.com/web'),
  maxResults: z.natural().default(5),
})

export interface SogouResult {
  readonly title: string
  readonly href: string
  readonly linkUrl?: string
  readonly snippet?: string
}

function plainText(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

/** 解析搜狗结果页中的 `vrwrap` 条目。 */
export function parseSogouResults(html: string, limit: number): SogouResult[] {
  const results: SogouResult[] = []
  const blocks = html.split(/<div class="vrwrap\b/i).slice(1)

  for (const block of blocks) {
    if (results.length >= limit) break
    const heading = /<h3\b[^>]*vr-title[^>]*>([\s\S]*?)<\/h3>/i.exec(block)
    if (!heading) continue
    const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(heading[1] ?? '')
    if (!anchor) continue
    const href = /\bhref="([^"]+)"/i.exec(anchor[1] ?? '')?.[1]
    const title = plainText(anchor[2] ?? '')
    if (!href || !title) continue
    const link = /\blinkurl=["']?([^"'\s>]+)/i.exec(anchor[1] ?? '')?.[1]
    const snippet = /<(?:p|div)\b[^>]*class="[^"]*(?:star-wiki|space-txt)[^"]*"[^>]*>([\s\S]*?)<\/(?:p|div)>/i.exec(
      block,
    )?.[1]
    results.push({
      title,
      href,
      ...(link ? { linkUrl: decodeEntities(link) } : {}),
      ...(snippet ? { snippet: plainText(snippet) } : {}),
    })
  }
  return results
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** 跟随搜狗的 `/link?url=` 跳转页，取出目标地址。 */
async function resolveHref(href: string, endpoint: string): Promise<string | undefined> {
  if (isHttpUrl(href)) return href
  const url = new URL(href, endpoint)
  if (url.pathname !== '/link') return undefined

  const response = await fetch(url, {
    headers: { 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(8_000),
  })
  if (!response.ok) return undefined
  const html = await response.text()
  const match =
    /window\.location\.replace\("([^"]+)"\)/i.exec(html) ??
    /http-equiv="refresh"[^>]*URL='([^']+)'/i.exec(html)
  const target = match ? decodeEntities(match[1] ?? '') : ''
  return isHttpUrl(target) && !target.includes('sogou.com') ? target : undefined
}

export class SogouSearchProvider implements WebSearchProvider {
  readonly id = 'sogou'

  constructor(readonly config: SogouConfig) {}

  available(): boolean {
    return true
  }

  async search(request: WebSearchRequest): Promise<WebSearchResult> {
    const timeout = AbortSignal.timeout(20_000)
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout
    const endpoint = new URL(this.config.endpoint)
    endpoint.searchParams.set('query', request.query)

    let response: Response
    try {
      response = await fetch(endpoint, { headers: { 'user-agent': USER_AGENT }, signal })
    } catch (error) {
      if (request.signal?.aborted) throw new WebError('ABORTED', 'search aborted', { cause: error })
      if (timeout.aborted) throw new WebError('TIMEOUT', 'search timed out', { cause: error })
      throw new WebError('HTTP_ERROR', `search failed: ${request.query}`, { cause: error })
    }

    if (!response.ok) {
      throw new WebError('HTTP_ERROR', `HTTP ${response.status} ${response.statusText}`)
    }

    const limit = Math.max(0, request.limit ?? this.config.maxResults)
    const parsed = parseSogouResults(await response.text(), limit)
    const resolved = await Promise.all(
      parsed.map(async (item): Promise<WebSearchSource | undefined> => {
        const url = item.linkUrl ?? (await resolveHref(item.href, endpoint.href).catch(() => undefined))
        if (!url || !isHttpUrl(url) || url.includes('sogou.com')) return undefined
        return {
          title: item.title,
          url,
          ...(item.snippet ? { snippet: item.snippet } : {}),
        }
      }),
    )
    const sources = resolved.filter((item): item is WebSearchSource => Boolean(item))
    if (!sources.length) throw new WebError('PARSE', `no results for: ${request.query}`)
    return { query: request.query, sources }
  }
}

export function apply(ctx: Context, config: SogouConfig): void {
  const provider = new SogouSearchProvider(config)
  ctx.effect(() => ctx.web.registerSearch(provider))
}
