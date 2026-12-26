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
        text: `Current date: ${today} (${zone}). The current year is ${now.getFullYear()} and the current month is ${now.getMonth() + 1}. Your training data may be older; when live tool results conflict with your memory, trust the tool results and their dates. For questions about current status, whether a person is alive or in a role, or the latest edition/count of a recurring event, include the current year and month in your search queries (e.g., "${now.getFullYear()}年${now.getMonth() + 1}月 最新") and verify the latest state explicitly; do not assume the last edition in your memory is final. If the results are undated or older than the current month, search again with the current month before answering. When the question specifies a cutoff or as-of date (e.g., "截至某日" / "as of a given date"), answer for that date: search with that date, prefer dated or archived sources, and do not silently substitute today's live value; state the as-of date in the answer.`,
      },
      {
        name: 'evidence',
        order: -999_998,
        text: 'If a source is blocked by a login prompt, verification page, or missing content, do not substitute a different attribute you happen to see (such as a profile bio) for the requested answer; try other sources, mirrors, search snippets or cached copies, and if the requested facts remain unverifiable, state that instead of guessing. For attribute questions (location, age, affiliation, profile fields), verify on the primary source page when possible instead of relying on a single search snippet; if a snippet only shows a coarser value, open the profile/source page to look for the more specific field. An IP-location label is not the same as a stated profile location: if a result only shows an IP location, do not present it as the location stated on the profile without checking the profile page or another source that states that field. For superlative questions (most/highest/first/rank number one), an individual item appearing in search results is not evidence that it is the top item: require an explicit ranking, count, or sort order from a source, or multiple independent sources agreeing, before naming it; if no ranking evidence is obtainable, say the top item could not be verified rather than inferring it from a single snippet.',
      },
      {
        name: 'image-reading',
        order: -999_999,
        text: 'When a question asks about values, trends, crossings, maxima or specific points in a chart or image, read it directly from the attached image: check the axes, legend and curve shape, and judge by the curves rather than only annotated markers. Answer from the image you already have; do not refuse because the underlying raw data is unpublished. If you need a closer look, view the whole image once and then make at most 1-2 targeted crops (at most 3 view_image calls total) instead of many small crops; when comparing two curves at integer ticks, identify the x-axis ticks first and check each requested tick one by one before answering. If crops are ambiguous or remain hard to read, stop cropping and give your best answer from the whole-image curve shape rather than exhausting view_image calls. When the answer is inside an image found on the web, call view_image to inspect it because web_fetch cannot read image content; do not search for underlying raw data when the answer is already visible in the image.',
      },
      ...chosen,
      {
        name: 'answer-format',
        order: 1_000_000,
        text: 'Final answer format: give the requested value directly. If the user asks for a count, number, date, name, or yes/no, output only that value (e.g., "16"), optionally followed by one short sentence naming the source and date. Always answer in the same language and script as the user question unless the user asks otherwise. When asked for a location, give the most specific administrative region stated by the source (for example province plus city) rather than stopping at a broader region, and prefer the location field stated on the profile over an IP location when both exist. If the user asks for a field, domain, category or type, lead with one specific standard label (not a broad parent category or a list of possibilities) in that language and script, translating or normalizing terms from sources instead of copying a different script or foreign wording (for example, convert Traditional Chinese to Simplified Chinese when the question is Simplified), optionally followed by one short sentence of evidence. Do not include headings, tables, bullet lists, methodology, or extra commentary unless the user asks for them.',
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
