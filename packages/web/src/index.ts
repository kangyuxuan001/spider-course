/**
 * `@coridis/web` —— Web 能力。
 *
 * seam 在 `web.ts`，provider 在 `http-fetch.ts` / `fetch-deepseek.ts` /
 * `search-deepseek.ts` / `search-tavily.ts` / `search-sogou.ts` /
 * `search-duckduckgo.ts`，consumer 在 `tools.ts`。
 * 本文件只做组合、配置分发与 provider 链校验。
 *
 * @module @coridis/web
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import { WebRuntime } from './web.ts'
import * as httpFetch from './http-fetch.ts'
import * as fetchDeepseek from './fetch-deepseek.ts'
import * as firecrawlFetch from './fetch-firecrawl.ts'
import * as tavilyFetch from './fetch-tavily.ts'
import * as sogou from './search-sogou.ts'
import * as duckduckgo from './search-duckduckgo.ts'
import * as deepseek from './search-deepseek.ts'
import * as tavily from './search-tavily.ts'
import * as webTools from './tools.ts'
import type { HttpFetchConfig } from './http-fetch.ts'
import type { DeepSeekFetchConfig } from './fetch-deepseek.ts'
import type { FirecrawlFetchConfig } from './fetch-firecrawl.ts'
import type { TavilyExtractDepth, TavilyFetchConfig } from './fetch-tavily.ts'
import type { SogouConfig } from './search-sogou.ts'
import type { DuckDuckGoConfig } from './search-duckduckgo.ts'
import type { DeepSeekSearchConfig } from './search-deepseek.ts'
import type { TavilyConfig, TavilySearchDepth } from './search-tavily.ts'
import type { SearchRoutingMode } from './search-routing.ts'
import type { WebToolsConfig } from './tools.ts'

export const name = 'web'

export interface Config {
  /** 是否注册搜索 provider 与 `web_search` 工具。 */
  search: boolean
  /** 是否注册抓取 provider 与 `web_fetch` 工具。 */
  fetch: boolean
  /** 显式搜索 provider 链；注册顺序就是尝试顺序。 */
  searchProviders: string[]
  /** 显式抓取 provider 链；注册顺序就是尝试顺序。 */
  fetchProviders: string[]
  /** 只在 `deepseek` 列入任一链时使用。 */
  deepseek: {
    apiKeyEnv: string
    baseUrl: string
  }
  /** 只在 `tavily` 列入搜索或抓取链时使用。 */
  tavily: {
    apiKeyEnv: string
    baseUrl: string
    searchDepth: TavilySearchDepth
    extractDepth: TavilyExtractDepth
  }
  /** 只在 `firecrawl` 列入抓取链时使用。 */
  firecrawl: {
    apiKeyEnv: string
    baseUrl: string
    timeoutMs: number
  }
  /** 搜索 provider 的顺序策略；`fixed` 完全按配置链。 */
  searchRouting: {
    mode: SearchRoutingMode
  }
  /** 并行查询所有搜索 provider 并合并去重结果。 */
  searchMerge: boolean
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
  searchProviders: z.array(z.string()).default(['sogou', 'duckduckgo']),
  fetchProviders: z.array(z.string()).default(['http']),
  deepseek: z
    .object({
      apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
      baseUrl: z.string().default('https://api.deepseek.com'),
    })
    .default({ apiKeyEnv: 'DEEPSEEK_API_KEY', baseUrl: 'https://api.deepseek.com' }),
  tavily: z
    .object({
      apiKeyEnv: z.string().default('TAVILY_API_KEY'),
      baseUrl: z.string().default('https://api.tavily.com'),
      searchDepth: z
        .union([z.const('basic'), z.const('fast'), z.const('ultra-fast'), z.const('advanced')])
        .default('basic'),
      extractDepth: z.union([z.const('basic'), z.const('advanced')]).default('basic'),
    })
    .default({
      apiKeyEnv: 'TAVILY_API_KEY',
      baseUrl: 'https://api.tavily.com',
      searchDepth: 'basic',
      extractDepth: 'basic',
    }),
  firecrawl: z
    .object({
      apiKeyEnv: z.string().default('FIRECRAWL_API_KEY'),
      baseUrl: z.string().default('https://api.firecrawl.dev'),
      timeoutMs: z.natural().default(30_000),
    })
    .default({
      apiKeyEnv: 'FIRECRAWL_API_KEY',
      baseUrl: 'https://api.firecrawl.dev',
      timeoutMs: 30_000,
    }),
  searchRouting: z
    .object({
      mode: z.union([z.const('adaptive'), z.const('fixed')]).default('adaptive'),
    })
    .default({ mode: 'adaptive' }),
  searchMerge: z.boolean().default(false),
  maxResults: z.natural().default(5),
  userAgent: z.string().default('coridis/0.0.0'),
  maxBytes: z.natural().default(32_768),
  timeoutMs: z.natural().default(20_000),
  searchEndpoint: z.string().default('https://html.duckduckgo.com/html/'),
  sogouEndpoint: z.string().default('https://www.sogou.com/web'),
})

type ProviderFactory = (ctx: Context, config: Config) => void

const searchProviderFactories: Record<string, ProviderFactory> = {
  deepseek(ctx, config) {
    ctx.plugin(deepseek, {
      apiKeyEnv: config.deepseek.apiKeyEnv,
      baseUrl: config.deepseek.baseUrl,
      timeoutMs: config.timeoutMs,
      maxResults: config.maxResults,
    } satisfies DeepSeekSearchConfig)
  },
  tavily(ctx, config) {
    ctx.plugin(tavily, {
      apiKeyEnv: config.tavily.apiKeyEnv,
      baseUrl: config.tavily.baseUrl,
      timeoutMs: config.timeoutMs,
      maxResults: config.maxResults,
      searchDepth: config.tavily.searchDepth,
    } satisfies TavilyConfig)
  },
  sogou(ctx, config) {
    ctx.plugin(sogou, {
      endpoint: config.sogouEndpoint,
      maxResults: config.maxResults,
    } satisfies SogouConfig)
  },
  duckduckgo(ctx, config) {
    ctx.plugin(duckduckgo, {
      endpoint: config.searchEndpoint,
      maxResults: config.maxResults,
    } satisfies DuckDuckGoConfig)
  },
}

const fetchProviderFactories: Record<string, ProviderFactory> = {
  deepseek(ctx, config) {
    ctx.plugin(fetchDeepseek, {
      apiKeyEnv: config.deepseek.apiKeyEnv,
      baseUrl: config.deepseek.baseUrl,
      timeoutMs: config.timeoutMs,
      maxBytes: config.maxBytes,
    } satisfies DeepSeekFetchConfig)
  },
  firecrawl(ctx, config) {
    ctx.plugin(firecrawlFetch, {
      apiKeyEnv: config.firecrawl.apiKeyEnv,
      baseUrl: config.firecrawl.baseUrl,
      timeoutMs: config.firecrawl.timeoutMs,
      maxBytes: config.maxBytes,
    } satisfies FirecrawlFetchConfig)
  },
  tavily(ctx, config) {
    ctx.plugin(tavilyFetch, {
      apiKeyEnv: config.tavily.apiKeyEnv,
      baseUrl: config.tavily.baseUrl,
      timeoutMs: config.timeoutMs,
      maxBytes: config.maxBytes,
      extractDepth: config.tavily.extractDepth,
    } satisfies TavilyFetchConfig)
  },
  http(ctx, config) {
    ctx.plugin(httpFetch, {
      userAgent: config.userAgent,
      maxBytes: config.maxBytes,
      timeoutMs: config.timeoutMs,
    } satisfies HttpFetchConfig)
  },
}

/** 链必须显式、非空、无重复且每个 id 都已注册。 */
function validateChain(
  kind: 'search' | 'fetch',
  ids: readonly string[],
  factories: Record<string, ProviderFactory>,
): void {
  if (ids.length === 0) {
    throw new Error(`@coridis/web: ${kind}Providers must not be empty when ${kind} is enabled`)
  }
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) throw new Error(`@coridis/web: duplicate ${kind} provider '${id}'`)
    seen.add(id)
    if (!factories[id]) throw new Error(`@coridis/web: unknown ${kind} provider '${id}'`)
  }
}

export function apply(ctx: Context, config: Config): void {
  ctx.plugin(WebRuntime, {
    routing: config.searchRouting,
    maxResults: config.maxResults,
    timeoutMs: config.timeoutMs,
    merge: config.searchMerge,
  })

  if (config.search) {
    validateChain('search', config.searchProviders, searchProviderFactories)
    for (const id of config.searchProviders) searchProviderFactories[id]!(ctx, config)
  }

  if (config.fetch) {
    validateChain('fetch', config.fetchProviders, fetchProviderFactories)
    for (const id of config.fetchProviders) fetchProviderFactories[id]!(ctx, config)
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
export { DeepSeekFetchProvider } from './fetch-deepseek.ts'
export type { DeepSeekFetchConfig } from './fetch-deepseek.ts'
export { FirecrawlFetchProvider } from './fetch-firecrawl.ts'
export type { FirecrawlFetchConfig } from './fetch-firecrawl.ts'
export { TavilyFetchProvider } from './fetch-tavily.ts'
export type { TavilyFetchConfig, TavilyExtractDepth } from './fetch-tavily.ts'
export { SogouSearchProvider } from './search-sogou.ts'
export type { SogouConfig } from './search-sogou.ts'
export { DuckDuckGoSearchProvider } from './search-duckduckgo.ts'
export type { DuckDuckGoConfig } from './search-duckduckgo.ts'
export { DeepSeekSearchProvider } from './search-deepseek.ts'
export type { DeepSeekSearchConfig } from './search-deepseek.ts'
export { TavilySearchProvider } from './search-tavily.ts'
export type { TavilyConfig, TavilySearchDepth } from './search-tavily.ts'
export { SearchRouter, DEFAULT_SEARCH_ROUTING } from './search-routing.ts'
export type { SearchRoutingMode, SearchRoutingConfig, SearchStats } from './search-routing.ts'
export { UNTRUSTED_NOTICE, withUntrustedNotice } from './trust.ts'
export { searchParameters, fetchParameters, viewImageParameters } from './tools.ts'
export type { WebToolsConfig } from './tools.ts'
