/**
 * DeepSeek Fetch provider。
 *
 * 调用 `POST /v1/tools/fetch`，返回页面 Markdown 正文；缺少 key 时
 * `available()` 返回 false，由 `ctx.web` 切到链中的下一个 provider。
 *
 * @module @coridis/web/fetch-deepseek
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import {
  WebError,
  type WebFetchProvider,
  type WebFetchRequest,
  type WebFetchResult,
} from './types.ts'

export const name = 'web-fetch-deepseek'

export const inject = ['web']

export interface DeepSeekFetchConfig {
  apiKeyEnv: string
  /** 只填 origin；代码拼 `/v1/tools/fetch`。 */
  baseUrl: string
  timeoutMs: number
  maxBytes: number
}

export const DeepSeekFetchConfig: z<DeepSeekFetchConfig> = z.object({
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrl: z.string().default('https://api.deepseek.com'),
  timeoutMs: z.natural().default(20_000),
  maxBytes: z.natural().default(2_000_000),
})

/** API 文档限制：URL 不超过 8192 个字符。 */
const MAX_URL_LENGTH = 8192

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
  const raw = value.trim()
  if (!raw || raw.length > MAX_URL_LENGTH) {
    throw new WebError('INVALID_URL', 'fetch URL must be 1–8192 characters')
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new WebError('INVALID_URL', `invalid URL: ${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebError('UNSUPPORTED_SCHEME', `unsupported scheme: ${url.protocol}`)
  }
  if (!url.host || url.username || url.password) {
    throw new WebError('INVALID_URL', 'fetch URL must have a host and no credentials')
  }
  return url
}

export class DeepSeekFetchProvider implements WebFetchProvider {
  readonly id = 'deepseek'

  constructor(readonly config: DeepSeekFetchConfig) {}

  available(): boolean {
    return Boolean(text(process.env[this.config.apiKeyEnv]))
  }

  async fetch(request: WebFetchRequest): Promise<WebFetchResult> {
    const url = parseUrl(request.url)

    const key = text(process.env[this.config.apiKeyEnv])
    if (!key) throw new WebError('NO_PROVIDER', `missing ${this.config.apiKeyEnv}`)

    const timeout = AbortSignal.timeout(this.config.timeoutMs)
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout

    let response: Response
    try {
      response = await fetch(new URL('/v1/tools/fetch', this.config.baseUrl), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ url: url.href }),
        signal,
      })
    } catch (error) {
      if (request.signal?.aborted) throw new WebError('ABORTED', 'fetch aborted', { cause: error })
      if (timeout.aborted) throw new WebError('TIMEOUT', 'fetch timed out', { cause: error })
      throw new WebError('HTTP_ERROR', 'fetch request failed', { cause: error })
    }

    if (!response.ok) {
      throw new WebError('HTTP_ERROR', `DeepSeek fetch HTTP ${response.status}`, {
        status: response.status,
      })
    }

    let data: unknown
    try {
      data = await response.json()
    } catch (error) {
      throw new WebError('PARSE', 'DeepSeek fetch returned invalid JSON', { cause: error })
    }

    const record = data as { title?: unknown; content?: unknown } | null
    if (typeof record?.content !== 'string') {
      throw new WebError('PARSE', 'DeepSeek fetch response has no content')
    }

    const title = text(record.title)
    const limited = truncate(record.content, request.maxBytes ?? this.config.maxBytes)
    return {
      url: url.href,
      ...(title ? { title } : {}),
      text: limited.text,
      truncated: limited.truncated,
    }
  }
}

export function apply(ctx: Context, config: DeepSeekFetchConfig): void {
  const provider = new DeepSeekFetchProvider(config)
  ctx.effect(() => ctx.web.registerFetch(provider))
}
