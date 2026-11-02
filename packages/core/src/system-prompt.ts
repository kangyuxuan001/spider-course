/**
 * 系统提示装配：有序 section 与工具 schema。
 *
 * section 由插件注册，工具 schema 在装配时向 `ctx.tools` 请求；provider 不理解
 * prompt 结构，工具也不自行渲染 prompt。
 *
 * @module @coridis/core/system-prompt
 */

import { Context, Service } from 'cordis'
import z from 'schemastery'
import type { ToolSchema } from '@coridis/llm'

export interface AssembleContext {
  readonly signal?: AbortSignal
  /** 本 step 准入的工具名；缺省表示请求全部已注册工具。 */
  readonly toolNames?: readonly string[]
}

export interface PromptSection {
  readonly name: string
  readonly order: number
  readonly text: string | ((context: AssembleContext) => string)
  /** 为 true 时替换其余 section。 */
  readonly complete?: boolean
}

export type ToolSchemaProvider = (context: AssembleContext) => readonly ToolSchema[]

export interface PromptAssembly {
  readonly sections: readonly PromptSection[]
  readonly tools: readonly ToolSchema[]
  readonly text: string
}

export interface SystemPromptConfig {
  /** 固定身份前缀。 */
  personaPrefix?: string
}

export const SystemPromptConfig: z<SystemPromptConfig> = z.object({
  personaPrefix: z.string().default('You are a helpful software engineer assistant.'),
})

declare module 'cordis' {
  interface Context {
    systemPrompt: SystemPrompt
  }

  interface Events {
    /**
     * 围绕一次 prompt 装配的 waterfall；不调用 `next()` 即短路。
     * @mode waterfall
     */
    'system-prompt/assemble'(
      assembly: PromptAssembly,
      context: AssembleContext,
      next: () => PromptAssembly | Promise<PromptAssembly>,
    ): PromptAssembly | Promise<PromptAssembly>

    /**
     * 任一 prompt provider 变化后广播。
     * @mode emit
     */
    'system-prompt/change'(): void
  }
}

export class SystemPrompt extends Service {
  static Config = SystemPromptConfig

  constructor(ctx: Context, _config: SystemPromptConfig = {}) {
    super(ctx, 'systemPrompt')
  }

  /** 注册一段系统提示；返回精确的 disposer。 */
  section(_section: PromptSection): () => void {
    throw new Error('@coridis/core: SystemPrompt.section() is not implemented')
  }

  /** 注册工具 schema 提供者；返回精确的 disposer。 */
  tools(_provider: ToolSchemaProvider): () => void {
    throw new Error('@coridis/core: SystemPrompt.tools() is not implemented')
  }

  assemble(_context: AssembleContext = {}): Promise<PromptAssembly> {
    throw new Error('@coridis/core: SystemPrompt.assemble() is not implemented')
  }
}
