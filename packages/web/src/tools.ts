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
          'Search the web and return titles, URLs and snippets. Use web_fetch to read a result.',
        ),
        parameters: searchParameters,
        async execute() {
          throw new Error('@coridis/web: web_search tool is not implemented')
        },
        output: {
          render() {
            throw new Error('@coridis/web: web_search tool is not implemented')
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
        async execute() {
          throw new Error('@coridis/web: web_fetch tool is not implemented')
        },
        output: {
          render() {
            throw new Error('@coridis/web: web_fetch tool is not implemented')
          },
        },
      }),
    )
  }
}
