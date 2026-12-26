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
  /** 发起本次装配的 Agent；preset 工具用它做准入判断。 */
  readonly agent?: unknown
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

  private readonly personaPrefix: string
  private readonly sections = new Map<string, PromptSection>()
  private readonly providers = new Set<ToolSchemaProvider>()

  constructor(ctx: Context, config: SystemPromptConfig = {}) {
    super(ctx, 'systemPrompt')
    this.personaPrefix = config.personaPrefix ?? 'You are a helpful software engineer assistant.'
  }

  /** 注册一段系统提示；返回精确的 disposer。 */
  section(section: PromptSection): () => void {
    if (this.sections.has(section.name)) {
      throw new Error(`@coridis/core: prompt section '${section.name}' is already registered`)
    }
    this.sections.set(section.name, section)
    this.ctx.emit('system-prompt/change')
    return () => {
      if (this.sections.get(section.name) === section) this.sections.delete(section.name)
      this.ctx.emit('system-prompt/change')
    }
  }

  /** 注册工具 schema 提供者；返回精确的 disposer。 */
  tools(provider: ToolSchemaProvider): () => void {
    this.providers.add(provider)
    this.ctx.emit('system-prompt/change')
    return () => {
      this.providers.delete(provider)
      this.ctx.emit('system-prompt/change')
    }
  }

  async assemble(context: AssembleContext = {}): Promise<PromptAssembly> {
    const registered = [...this.sections.values()].sort((a, b) => a.order - b.order)
    const complete = registered.find((section) => section.complete)
    const chosen = complete ? [complete] : registered
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const sections: PromptSection[] = [
      { name: 'persona', order: Number.NEGATIVE_INFINITY, text: this.personaPrefix },
      {
        name: 'current-date',
        order: -1_000_000,
        text: `Current date: ${today} (${zone}). The current year is ${now.getFullYear()} and the current month is ${now.getMonth() + 1}. Your training data may be older; when live tool results conflict with your memory, trust the tool results and their dates.`,
      },
      ...chosen,
      {
        name: 'answer-format',
        order: 1_000_000,
        text: 'Final answer format: give the requested value directly. If the user asks for a count, number, date, name, or yes/no, output only that value (e.g., "16"), optionally followed by one short sentence naming the source and date. Always answer in the same language and script as the user question unless the user asks otherwise. If the user asks for a field, domain, category or type, lead with one specific standard label in that language and script, converting terms from sources rather than copying a different script. Do not include headings, tables, bullet lists, methodology, or extra commentary unless the user asks for them.',
      },
    ]

    let tools = [...this.providers].flatMap((provider) => provider(context))
    if (context.toolNames) {
      const allowed = new Set(context.toolNames)
      tools = tools.filter((tool) => allowed.has(tool.name))
    }

    const text = sections
      .map((section) => (typeof section.text === 'function' ? section.text(context) : section.text))
      .filter(Boolean)
      .join('\n\n')

    const assembly: PromptAssembly = { sections, tools, text }
    return this.ctx.waterfall('system-prompt/assemble', assembly, context, () => assembly)
  }
}
