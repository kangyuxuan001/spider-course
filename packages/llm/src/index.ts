/**
 * `@coridis/llm` —— LLM seam。
 *
 * `ctx.llm` 保存 provider 注册表并暴露统一的流式接口；DeepSeek 适配器在同一
 * 包里以子插件形式挂载。换 provider 只需替换 `Config.provider` 对应的子插件。
 *
 * @module @coridis/llm
 */

import { Context, Service } from 'cordis'
import z from 'schemastery'
import type { GenerateOptions, LlmProvider, StreamChunk } from './types.ts'
import { apply as applyDeepSeek } from './deepseek.ts'

export const name = 'llm'

export interface Config {
  /** 目前只有 `deepseek`；新 provider 作为同包子插件接入。 */
  provider: string
  apiKeyEnv: string
  baseUrl: string
  model: string
}

export const Config: z<Config> = z.object({
  provider: z.string().default('deepseek'),
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrl: z.string().default('https://api.deepseek.com'),
  model: z.string().default('deepseek-chat'),
})

declare module 'cordis' {
  interface Context {
    llm: LlmRuntime
  }

  interface Events {
    /**
     * 围绕一次流式请求的 waterfall；监听器可以不调用 `next()` 直接返回自己的流。
     * @mode waterfall
     */
    'llm/stream'(
      options: GenerateOptions,
      next: () => AsyncIterable<StreamChunk>,
    ): AsyncIterable<StreamChunk>
  }
}

export class LlmRuntime extends Service {
  constructor(ctx: Context) {
    super(ctx, 'llm')
  }

  /** 注册 provider；返回精确的 disposer。重名直接抛错。 */
  register(_provider: LlmProvider): () => void {
    throw new Error('@coridis/llm: LlmRuntime.register() is not implemented')
  }

  get(_id: string): LlmProvider | undefined {
    throw new Error('@coridis/llm: LlmRuntime.get() is not implemented')
  }

  list(): readonly LlmProvider[] {
    throw new Error('@coridis/llm: LlmRuntime.list() is not implemented')
  }

  stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    throw new Error('@coridis/llm: LlmRuntime.stream() is not implemented')
  }
}

export function apply(ctx: Context, config: Config): void {
  ctx.plugin(LlmRuntime)

  switch (config.provider) {
    case 'deepseek':
      ctx.plugin(applyDeepSeek, {
        apiKeyEnv: config.apiKeyEnv,
        baseUrl: config.baseUrl,
        model: config.model,
      })
      break
    default:
      throw new Error(`@coridis/llm: unknown provider '${config.provider}'`)
  }
}

export * from './types.ts'
export { DeepSeekProvider } from './deepseek.ts'
export type { DeepSeekConfig } from './deepseek.ts'
export { DeepSeekConfig as DeepSeekConfigSchema } from './deepseek.ts'
