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

export class HttpFetchProvider implements WebFetchProvider {
  readonly id = 'http'

  constructor(readonly config: HttpFetchConfig) {}

  available(): boolean {
    return true
  }

  fetch(_request: WebFetchRequest): Promise<WebFetchResult> {
    return Promise.reject(
      new WebError('NOT_IMPLEMENTED', '@coridis/web: HttpFetchProvider.fetch() is not implemented'),
    )
  }
}

export function apply(ctx: Context, config: HttpFetchConfig): void {
  const provider = new HttpFetchProvider(config)
  ctx.effect(() => ctx.web.registerFetch(provider))
}
