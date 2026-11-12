/**
 * HTTP 抓取 provider。
 *
 * 读取响应体时按 `maxBytes` 截断，并把 HTML 转成纯文本；不做 JS 渲染。
 *
 * @module @coridis/web/http-fetch
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import { WebError, type WebFetchRequest, type WebFetchProvider, type WebFetchResult } from './types.ts'

export const name = 'web-fetch-http'

export const inject = ['web']

export interface HttpFetchConfig {
  userAgent: string
  maxBytes: number
  timeoutMs: number
}

export const HttpFetchConfig: z<HttpFetchConfig> = z.object({
  userAgent: z.string().default('coridis/0.0.0'),
  maxBytes: z.natural().default(2_000_000),
  timeoutMs: z.natural().default(20_000),
})

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith('#')) {
      const hex = entity[1] === 'x' || entity[1] === 'X'
      const code = Number.parseInt(hex ? entity.slice(2) : entity.slice(1), hex ? 16 : 10)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return ENTITIES[entity.toLowerCase()] ?? match
  })
}

/** 去掉脚本、样式与标签，保留块级换行；不做完整的 HTML 解析。 */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|section|article|header|footer|h[1-6]|li|tr|pre|blockquote)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractTitle(html: string): string | undefined {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = match?.[1] ? decodeEntities(match[1].replace(/<[^>]+>/g, '')).trim() : ''
  return title || undefined
}

async function readBody(
  response: Response,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!response.body) return { bytes: new Uint8Array(), truncated: false }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (total + value.length > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - total))
        total = maxBytes
        truncated = true
        break
      }
      chunks.push(value)
      total += value.length
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return { bytes, truncated }
}

export class HttpFetchProvider implements WebFetchProvider {
  readonly id = 'http'

  constructor(readonly config: HttpFetchConfig) {}

  available(): boolean {
    return true
  }

  async fetch(request: WebFetchRequest): Promise<WebFetchResult> {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      throw new WebError('INVALID_URL', `invalid URL: ${request.url}`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new WebError('UNSUPPORTED_SCHEME', `unsupported scheme: ${url.protocol}`)
    }

    const timeout = AbortSignal.timeout(this.config.timeoutMs)
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout

    let response: Response
    try {
      response = await fetch(url, {
        headers: { 'user-agent': this.config.userAgent },
        redirect: 'follow',
        signal,
      })
    } catch (error) {
      if (request.signal?.aborted) throw new WebError('ABORTED', 'fetch aborted', { cause: error })
      if (timeout.aborted) throw new WebError('TIMEOUT', `fetch timed out: ${url.href}`, { cause: error })
      throw new WebError('HTTP_ERROR', `fetch failed: ${url.href}`, { cause: error })
    }

    if (!response.ok) {
      throw new WebError('HTTP_ERROR', `HTTP ${response.status} ${response.statusText} for ${url.href}`)
    }

    const { bytes, truncated } = await readBody(response, request.maxBytes ?? this.config.maxBytes)
    const text = new TextDecoder().decode(bytes)
    const contentType = response.headers.get('content-type') ?? ''

    if (contentType.includes('html') || !contentType) {
      const title = extractTitle(text)
      return {
        url: response.url || url.href,
        ...(title ? { title } : {}),
        text: htmlToText(text),
        truncated,
      }
    }

    return { url: response.url || url.href, text, truncated }
  }
}

export function apply(ctx: Context, config: HttpFetchConfig): void {
  const provider = new HttpFetchProvider(config)
  ctx.effect(() => ctx.web.registerFetch(provider))
}
