/**
 * Firecrawl Fetch provider。
 *
 * 调用 `POST /v2/scrape`，返回页面 Markdown 正文；缺少 key 时
 * `available()` 返回 false，由 `ctx.web` 切到链中的下一个 provider。
 *
 * @module @coridis/web/fetch-firecrawl
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import {
  WebError,
  type WebFetchProvider,
  type WebFetchRequest,
  type WebFetchResult,
} from './types.ts'

export const name = 'web-fetch-firecrawl'

export const inject = ['web']

export interface FirecrawlFetchConfig {
  apiKeyEnv: string
  /** 只填 origin；代码拼 `/v2/scrape`。 */
  baseUrl: string
  /** Firecrawl 渲染较慢，单独给比普通 HTTP 更长的超时。 */
  timeoutMs: number
  maxBytes: number
}

export const FirecrawlFetchConfig: z<FirecrawlFetchConfig> = z.object({
  apiKeyEnv: z.string().default('FIRECRAWL_API_KEY'),
  baseUrl: z.string().default('https://api.firecrawl.dev'),
  timeoutMs: z.natural().default(60_000),
  maxBytes: z.natural().default(32_768),
})

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

/** 按 UTF-8 字节截断，且不切断多字节字符。 */
function truncate(content: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(content)
  if (bytes.length <= maxBytes) return { text: content, truncated: false }
  let end = maxBytes
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true }
}

function parseUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new WebError('INVALID_URL', `invalid URL: ${value}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebError('UNSUPPORTED_SCHEME', `unsupported scheme: ${url.protocol}`)
  }
  return url
}

interface ScrapePayload {
  success?: unknown
  data?: {
    markdown?: unknown
    metadata?: {
      title?: unknown
      sourceURL?: unknown
      url?: unknown
    }
  }
}

export class FirecrawlFetchProvider implements WebFetchProvider {
  readonly id = 'firecrawl'

  constructor(readonly config: FirecrawlFetchConfig) {}

  available(): boolean {
    return Boolean(text(process.env[this.config.apiKeyEnv]))
  }

  async fetch(request: WebFetchRequest): Promise<WebFetchResult> {
    const url = parseUrl(request.url)

    const key = text(process.env[this.config.apiKeyEnv])
    if (!key) throw new WebError('NO_PROVIDER', `missing ${this.config.apiKeyEnv}`)

    // 让 Firecrawl 服务端先超时并返回错误，避免客户端中止连接触发平台代理误报。
    const serverTimeout = Math.max(1_000, this.config.timeoutMs - 15_000)
    const timeout = AbortSignal.timeout(this.config.timeoutMs)
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout

    let response: Response
    try {
      response = await fetch(`${this.config.baseUrl.replace(/\/$/, '')}/v2/scrape`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          url: url.href,
          formats: ['markdown'],
          onlyMainContent: true,
          timeout: serverTimeout,
        }),
        signal,
      })
    } catch (error) {
      if (request.signal?.aborted) throw new WebError('ABORTED', 'fetch aborted', { cause: error })
      if (timeout.aborted) throw new WebError('TIMEOUT', 'Firecrawl fetch timed out', { cause: error })
      throw new WebError('HTTP_ERROR', 'Firecrawl request failed', { cause: error })
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new WebError(
        'HTTP_ERROR',
        `Firecrawl HTTP ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`,
        { status: response.status },
      )
    }

    let payload: ScrapePayload
    try {
      payload = (await response.json()) as ScrapePayload
    } catch (error) {
      throw new WebError('PARSE', 'Firecrawl returned invalid JSON', { cause: error })
    }

    if (payload.success !== true || !payload.data) {
      throw new WebError('PARSE', 'Firecrawl scrape was not successful')
    }
    if (typeof payload.data.markdown !== 'string') {
      throw new WebError('PARSE', 'Firecrawl response has no markdown')
    }

    const metadata = payload.data.metadata
    const title = text(metadata?.title)
    const finalUrl = text(metadata?.sourceURL) ?? text(metadata?.url) ?? url.href
    const limited = truncate(payload.data.markdown, request.maxBytes ?? this.config.maxBytes)
    return {
      url: finalUrl,
      ...(title ? { title } : {}),
      text: limited.text,
      truncated: limited.truncated,
    }
  }
}

export function apply(ctx: Context, config: FirecrawlFetchConfig): void {
  const provider = new FirecrawlFetchProvider(config)
  ctx.effect(() => ctx.web.registerFetch(provider))
}
