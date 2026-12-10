/**
 * `@coridis/llm` —— LLM seam。
 *
 * `ctx.llm` 保存 provider 注册表并暴露统一的流式接口；DeepSeek 适配器在同一
 * 包里以子插件形式挂载。换 provider 只需替换 `Config.provider` 对应的子插件。
 *
 * @module @coridis/llm
 */

import { Context, Service, type Plugin } from 'cordis'
import z from 'schemastery'
import * as anthropic from './anthropic.ts'
import * as deepseek from './deepseek.ts'
import type { GenerateOptions, LlmProvider, StreamChunk } from './types.ts'

export const name = 'llm'

export interface Config {
  /** 选中的 provider id；由同包注册表解析。 */
  provider: string
  /** 覆盖所选 provider 的 model；缺省用 provider 自身配置。 */
  model?: string
  /** 每个 provider 的配置；键是 provider id。 */
  providers: Record<string, unknown>
}

export const Config: z<Config> = z.object({
  provider: z.string().default('deepseek'),
  model: z.string(),
  providers: z.dict(z.any()).default({}),
})

const providers: Record<string, Plugin> = { deepseek, anthropic }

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
  private readonly providers = new Map<string, LlmProvider>()

  constructor(ctx: Context) {
    super(ctx, 'llm')
  }

  /** 注册 provider；返回精确的 disposer。重名直接抛错。 */
  register(provider: LlmProvider): () => void {
    if (this.providers.has(provider.id)) {
      throw new Error(`@coridis/llm: provider '${provider.id}' is already registered`)
    }
    this.providers.set(provider.id, provider)
    return () => {
      if (this.providers.get(provider.id) === provider) this.providers.delete(provider.id)
    }
  }

  get(id: string): LlmProvider | undefined {
    return this.providers.get(id)
  }

  list(): readonly LlmProvider[] {
    return [...this.providers.values()]
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.ctx.waterfall('llm/stream', options, () => this.providerStream(options))
  }

  private async *providerStream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const provider = this.providers.values().next().value
    if (!provider) throw new Error('@coridis/llm: no provider registered')
    yield* provider.stream(options)
  }
}

export function apply(ctx: Context, config: Config): void {
  ctx.plugin(LlmRuntime)

  const provider = providers[config.provider]
  if (!provider) {
    throw new Error(
      `@coridis/llm: unknown provider '${config.provider}' (available: ${Object.keys(providers).join(', ')})`,
    )
  }

  const settings = config.providers[config.provider]
  ctx.plugin(provider, {
    ...(settings && typeof settings === 'object' ? settings : {}),
    ...(config.model ? { model: config.model } : {}),
  })
}

export * from './types.ts'
export { DeepSeekProvider } from './deepseek.ts'
export type { DeepSeekConfig } from './deepseek.ts'
export { DeepSeekConfig as DeepSeekConfigSchema } from './deepseek.ts'
export { AnthropicProvider } from './anthropic.ts'
export type { AnthropicConfig } from './anthropic.ts'
export { AnthropicConfig as AnthropicConfigSchema } from './anthropic.ts'
