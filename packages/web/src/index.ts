/**
 * `@coridis/web` —— Web 能力。
 *
 * seam 在 `web.ts`，provider 在 `http-fetch.ts` / `search-duckduckgo.ts`，
 * consumer 在 `tools.ts`。本文件只做组合与配置分发。
 *
 * @module @coridis/web
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import { WebRuntime } from './web.ts'
import * as httpFetch from './http-fetch.ts'
import * as sogou from './search-sogou.ts'
import * as duckduckgo from './search-duckduckgo.ts'
import * as webTools from './tools.ts'
import type { HttpFetchConfig } from './http-fetch.ts'
import type { SogouConfig } from './search-sogou.ts'
import type { DuckDuckGoConfig } from './search-duckduckgo.ts'
import type { WebToolsConfig } from './tools.ts'

export const name = 'web'

export interface Config {
  /** 是否注册搜索 provider 与 `web_search` 工具。 */
  search: boolean
  /** 是否注册抓取 provider 与 `web_fetch` 工具。 */
  fetch: boolean
  maxResults: number
  userAgent: string
  maxBytes: number
  timeoutMs: number
  searchEndpoint: string
  sogouEndpoint: string
}

export const Config: z<Config> = z.object({
  search: z.boolean().default(true),
  fetch: z.boolean().default(true),
  maxResults: z.natural().default(5),
  userAgent: z.string().default('coridis/0.0.0'),
  maxBytes: z.natural().default(2_000_000),
  timeoutMs: z.natural().default(20_000),
  searchEndpoint: z.string().default('https://html.duckduckgo.com/html/'),
  sogouEndpoint: z.string().default('https://www.sogou.com/web'),
})

export function apply(ctx: Context, config: Config): void {
  ctx.plugin(WebRuntime)

  if (config.search) {
    ctx.plugin(sogou, {
      endpoint: config.sogouEndpoint,
      maxResults: config.maxResults,
    } satisfies SogouConfig)
    ctx.plugin(duckduckgo, {
      endpoint: config.searchEndpoint,
      maxResults: config.maxResults,
    } satisfies DuckDuckGoConfig)
  }

  if (config.fetch) {
    ctx.plugin(httpFetch, {
      userAgent: config.userAgent,
      maxBytes: config.maxBytes,
      timeoutMs: config.timeoutMs,
    } satisfies HttpFetchConfig)
  }

  if (config.search || config.fetch) {
    ctx.plugin(webTools, {
      search: config.search,
      fetch: config.fetch,
      maxResults: config.maxResults,
    } satisfies WebToolsConfig)
  }
}

export * from './types.ts'
export { WebRuntime } from './web.ts'
export { HttpFetchProvider } from './http-fetch.ts'
export type { HttpFetchConfig } from './http-fetch.ts'
export { SogouSearchProvider } from './search-sogou.ts'
export type { SogouConfig } from './search-sogou.ts'
export { DuckDuckGoSearchProvider } from './search-duckduckgo.ts'
export type { DuckDuckGoConfig } from './search-duckduckgo.ts'
export { UNTRUSTED_NOTICE, withUntrustedNotice } from './trust.ts'
export { searchParameters, fetchParameters } from './tools.ts'
export type { WebToolsConfig } from './tools.ts'
