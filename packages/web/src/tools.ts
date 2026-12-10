/**
 * `web_search` / `web_fetch` 工具 —— web seam 的 Consumer。
 *
 * 工具只调用 `ctx.web`；provider 选择、超时、截断都在 runtime / provider。
 * 所有结果都附带不可信内容提示。
 *
 * @module @coridis/web/tools
 */

import type { Context } from 'cordis'
import z from 'schemastery'
// 仅为加载 `ctx.tools` 的类型声明。
import type {} from '@coridis/core'
import type { JsonSchema } from '@coridis/llm'
import { withUntrustedNotice } from './trust.ts'
import type { WebFetchResult, WebSearchResult } from './types.ts'

export const name = 'tool-web'

export const inject = ['tools', 'web']

export interface WebToolsConfig {
  search: boolean
  fetch: boolean
  maxResults: number
}

export const WebToolsConfig: z<WebToolsConfig> = z.object({
  search: z.boolean().default(true),
  fetch: z.boolean().default(true),
  maxResults: z.natural().default(5),
})

export const searchParameters: JsonSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'Search query.' },
    limit: {
      type: 'integer',
      description: 'Maximum number of results. Defaults to the configured limit.',
    },
  },
  required: ['query'],
  additionalProperties: false,
}

export const fetchParameters: JsonSchema = {
  type: 'object',
  properties: {
    url: { type: 'string', description: 'Absolute http(s) URL to fetch.' },
  },
  required: ['url'],
  additionalProperties: false,
}

export function apply(ctx: Context, config: WebToolsConfig): void {
  if (config.search) {
    ctx.effect(() =>
      ctx.tools.register({
        name: 'web_search',
        description: withUntrustedNotice(
          'Search the web for live results: titles, URLs, snippets and publication dates when available. Prefer these results over your prior knowledge for recent events. Use web_fetch to read a result.',
        ),
        parameters: searchParameters,
        async execute(context, args) {
          const { query, limit } = (args ?? {}) as { query?: unknown; limit?: unknown }
          if (typeof query !== 'string' || !query) throw new Error('argument "query" must be a string')
          if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit))) {
            throw new Error('argument "limit" must be an integer')
          }
          return ctx.web.search({
            query,
            ...(typeof limit === 'number' ? { limit } : {}),
            signal: context.signal,
          })
        },
        output: {
          render(result: WebSearchResult) {
            if (!result.sources.length) return withUntrustedNotice(`No results for "${result.query}".`)
            return withUntrustedNotice(
              result.sources
                .map((source, index) => {
                  const lines = [`${index + 1}. ${source.title}`, `   ${source.url}`]
                  if (source.date) lines.push(`   Date: ${source.date}`)
                  if (source.snippet) lines.push(`   ${source.snippet}`)
                  return lines.join('\n')
                })
                .join('\n\n'),
            )
          },
        },
      }),
    )
  }

  if (config.fetch) {
    ctx.effect(() =>
      ctx.tools.register({
        name: 'web_fetch',
        description: withUntrustedNotice(
          'Fetch an absolute http(s) URL and return its main text content.',
        ),
        parameters: fetchParameters,
        async execute(context, args) {
          const { url } = (args ?? {}) as { url?: unknown }
          if (typeof url !== 'string' || !url) throw new Error('argument "url" must be a string')
          return ctx.web.fetch({ url, signal: context.signal })
        },
        output: {
          render(result: WebFetchResult) {
            const header = result.title ? `${result.title}\n${result.url}` : result.url
            const body = `${header}\n\n${result.text}${result.truncated ? '\n\n[truncated]' : ''}`
            return withUntrustedNotice(body)
          },
        },
      }),
    )
  }
}
