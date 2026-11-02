/**
 * DeepSeek provider（OpenAI 兼容接口）。
 *
 * 插件只把请求翻译成 `https://api.deepseek.com/chat/completions` 的调用，并
 * 把 SSE 片段映射成 `StreamChunk`；不读写会话，也不组装 prompt。
 *
 * @module @coridis/llm/deepseek
 */

import type { Context } from 'cordis'
import z from 'schemastery'
import type { GenerateOptions, LlmProvider, StreamChunk } from './types.ts'

export const name = 'llm-deepseek'

export const inject = ['llm']

export interface DeepSeekConfig {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv: string
  baseUrl: string
  /** 未在 `GenerateOptions.model` 指定时使用。 */
  model: string
}

export const DeepSeekConfig: z<DeepSeekConfig> = z.object({
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrl: z.string().default('https://api.deepseek.com'),
  model: z.string().default('deepseek-chat'),
})

export class DeepSeekProvider implements LlmProvider {
  readonly id = 'deepseek'
  readonly models = ['deepseek-chat', 'deepseek-reasoner']

  constructor(readonly config: DeepSeekConfig) {}

  stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    throw new Error('@coridis/llm: DeepSeekProvider.stream() is not implemented')
  }
}

export function apply(ctx: Context, config: DeepSeekConfig): void {
  const provider = new DeepSeekProvider(config)
  ctx.effect(() => ctx.llm.register(provider))
}
