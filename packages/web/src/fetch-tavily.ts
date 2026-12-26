/**
 * Tavily Fetch provider。
 *
 * 调用 `POST /extract` 提取页面正文；HTTP 200 时逐 URL 的成功/失败分别在
 * `results` 与 `failed_results` 中。缺少 key 时 `available()` 返回 false，
 * 由 `ctx.web` 切到链中的下一个 provider。
 *
 * @module @coridis/web/fetch-tavily
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import {
  WebError,
  type WebFetchProvider,
  type WebFetchRequest,
  type WebFetchResult,
} from './types.ts'

export const name = 'web-fetch-tavily'

export const inject = ['web']

export type TavilyExtractDepth = 'basic' | 'advanced'

export interface TavilyFetchConfig {
  apiKeyEnv: string
  /** 只填 origin；代码拼 `/extract`。 */
  baseUrl: string
  timeoutMs: number
  maxBytes: number
  extractDepth: TavilyExtractDepth
}

export const TavilyFetchConfig: z<TavilyFetchConfig> = z.object({
  apiKeyEnv: z.string().default('TAVILY_API_KEY'),
  baseUrl: z.string().default('https://api.tavily.com'),
  timeoutMs: z.natural().default(20_000),
  maxBytes: z.natural().default(32_768),
  extractDepth: z.union([z.const('basic'), z.const('advanced')]).default('basic'),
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

interface ExtractPayload {
  results?: unknown
  failed_results?: unknown
}

interface ExtractItem {
  url?: unknown
  raw_content?: unknown
}

interface FailedItem {
  error?: unknown
}

export class TavilyFetchProvider implements WebFetchProvider {
  readonly id = 'tavily'

  constructor(readonly config: TavilyFetchConfig) {}

  available(): boolean {
    return Boolean(text(process.env[this.config.apiKeyEnv]))
  }

  async fetch(request: WebFetchRequest): Promise<WebFetchResult> {
    const url = parseUrl(request.url)

    const key = text(process.env[this.config.apiKeyEnv])
    if (!key) throw new WebError('NO_PROVIDER', `missing ${this.config.apiKeyEnv}`)

    // 服务端 timeout 单位是秒；比客户端 AbortSignal 提前 5 秒，避免客户端中止连接。
    const serverTimeout = Math.max(1, Math.min(60, Math.floor((this.config.timeoutMs - 5_000) / 1000)))
    const timeout = AbortSignal.timeout(this.config.timeoutMs)
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout

    let response: Response
    try {
      response = await fetch(`${this.config.baseUrl.replace(/\/$/, '')}/extract`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          urls: [url.href],
          extract_depth: this.config.extractDepth,
          format: 'markdown',
          timeout: serverTimeout,
        }),
        signal,
      })
    } catch (error) {
      if (request.signal?.aborted) throw new WebError('ABORTED', 'fetch aborted', { cause: error })
      if (timeout.aborted) throw new WebError('TIMEOUT', 'Tavily extract timed out', { cause: error })
      throw new WebError('HTTP_ERROR', 'Tavily extract request failed', { cause: error })
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new WebError(
        'HTTP_ERROR',
        `Tavily extract HTTP ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`,
        { status: response.status },
      )
    }

    let payload: ExtractPayload
    try {
      payload = (await response.json()) as ExtractPayload
    } catch (error) {
      throw new WebError('PARSE', 'Tavily extract returned invalid JSON', { cause: error })
    }

    const results = Array.isArray(payload.results) ? (payload.results as ExtractItem[]) : []
    const hit = results.find((item) => text(item?.raw_content))
    if (!hit) {
      const failed = Array.isArray(payload.failed_results)
        ? (payload.failed_results as FailedItem[])[0]
        : undefined
      const reason = text(failed?.error) ?? 'extract returned no content'
      throw new WebError('PARSE', `Tavily extract failed: ${reason}`)
    }

    const limited = truncate(text(hit.raw_content)!, request.maxBytes ?? this.config.maxBytes)
    return {
      url: text(hit.url) ?? url.href,
      text: limited.text,
      truncated: limited.truncated,
    }
  }
}

export function apply(ctx: Context, config: TavilyFetchConfig): void {
  const provider = new TavilyFetchProvider(config)
  ctx.effect(() => ctx.web.registerFetch(provider))
}
