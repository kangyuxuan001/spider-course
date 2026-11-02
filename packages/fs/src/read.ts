/**
 * `read` 工具 —— fs seam 的 Consumer。
 *
 * 工具只调用 `ctx.fs.readText()`；路径校验、越界拒绝、大小限制都在 provider。
 *
 * @module @coridis/fs/read
 */

import type { Context } from 'cordis'
import z from 'schemastery'
// 仅为加载 `ctx.tools` / `ctx.fs` 的类型声明。
import type {} from '@coridis/core'
import type { JsonSchema, ToolSchema } from '@coridis/llm'

export const name = 'tool-read'

export const inject = ['tools', 'fs']

export interface ReadToolConfig {
  maxBytes: number
}

export const ReadToolConfig: z<ReadToolConfig> = z.object({
  maxBytes: z.natural().default(1_000_000),
})

const parameters: JsonSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', description: 'Path relative to the workspace root.' },
  },
  required: ['path'],
  additionalProperties: false,
}

const schema: ToolSchema = {
  name: 'read',
  description: 'Read a UTF-8 text file from the workspace. Returns an error result when out of root.',
  parameters,
}

export const ReadTool = {
  name,
  inject,
  Config: ReadToolConfig,
  apply(ctx: Context, _config: ReadToolConfig): void {
    ctx.effect(() =>
      ctx.tools.register({
        name: schema.name,
        description: schema.description,
        parameters,
        async execute() {
          throw new Error('@coridis/fs: read tool is not implemented')
        },
        output: {
          render() {
            throw new Error('@coridis/fs: read tool is not implemented')
          },
        },
      }),
    )
  },
}
