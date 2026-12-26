/**
 * 工具注册表与调用流水线。
 *
 * 工具定义只是 schema + execute；准入（`when`）、截断、审批都通过
 * `tools/pre-execute` / `tools/post-execute` 这两个 waterfall 叠加。
 *
 * @module @coridis/core/tools
 */

import { Context, Service } from 'cordis'
import type { ImagePart, JsonSchema, ToolSchema } from '@coridis/llm'

export interface ToolExecutionContext {
  readonly signal: AbortSignal
  readonly callId: string
  /** 发起调用的 agent；工具可据此读取会话或工作区。 */
  readonly agent?: unknown
}

export interface ToolResult {
  readonly content: string
  readonly isError?: boolean
  /** 工具想交给模型的图片；agent loop 会把它们作为下一条用户消息附上。 */
  readonly images?: readonly ImagePart[]
  readonly presentationMeta?: Readonly<Record<string, unknown>>
}

export interface ToolOutput<Value = unknown> {
  render(value: Value): string
  images?(value: Value): readonly ImagePart[]
  presentationMeta?(value: Value): Readonly<Record<string, unknown>>
}

export interface ToolDefinition<Value = unknown> {
  readonly name: string
  readonly description: string
  readonly parameters: JsonSchema
  readonly timeoutMs?: number
  /** 每轮最多调用次数；达到后该工具不再出现在模型可见的工具列表里。 */
  readonly maxCallsPerTurn?: number
  execute(context: ToolExecutionContext, args: unknown): Promise<Value>
  readonly output: ToolOutput<Value>
}

export interface ToolActivationContext {
  readonly agent?: unknown
}

export interface ToolRegistrationOptions {
  /** 缺省始终准入；返回 false 时该工具对本 step 不可见。 */
  readonly when?: (context: ToolActivationContext) => boolean
}

export interface RegisteredTool {
  readonly definition: ToolDefinition
  readonly schema: ToolSchema
  readonly active: boolean
}

declare module 'cordis' {
  interface Context {
    tools: ToolsService
  }

  interface Events {
    /**
     * 参数校验之后、`execute()` 之前。可以改写 args 或直接给出结果。
     * @mode waterfall
     */
    'tools/pre-execute'(
      call: { readonly definition: ToolDefinition; readonly args: unknown },
      context: ToolExecutionContext,
      next: () => Promise<{ readonly definition: ToolDefinition; readonly args: unknown }>,
    ): Promise<{ readonly definition: ToolDefinition; readonly args: unknown }>

    /**
     * `execute()` 之后、结果进入日志之前。可以截断、脱敏或替换结果。
     * @mode waterfall
     */
    'tools/post-execute'(
      result: ToolResult,
      call: { readonly definition: ToolDefinition; readonly args: unknown },
      context: ToolExecutionContext,
      next: () => Promise<ToolResult>,
    ): Promise<ToolResult>

    /**
     * 工具集合变化（注册、卸载、准入切换）。
     * @mode emit
     */
    'tools/change'(): void
  }
}

interface ToolEntry {
  readonly definition: ToolDefinition
  readonly options: ToolRegistrationOptions
}

function checkType(name: string, schema: JsonSchema, value: unknown): void {
  if (value === undefined || value === null) {
    if (schema.type && schema.type !== 'null') throw new Error(`argument "${name}" must be ${schema.type}`)
    return
  }
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') throw new Error(`argument "${name}" must be a string`)
      break
    case 'number':
      if (typeof value !== 'number') throw new Error(`argument "${name}" must be a number`)
      break
    case 'integer':
      if (!Number.isInteger(value)) throw new Error(`argument "${name}" must be an integer`)
      break
    case 'boolean':
      if (typeof value !== 'boolean') throw new Error(`argument "${name}" must be a boolean`)
      break
    case 'array':
      if (!Array.isArray(value)) throw new Error(`argument "${name}" must be an array`)
      break
    case 'object':
      if (typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`argument "${name}" must be an object`)
      }
      break
  }
}

function validateArgs(schema: JsonSchema, args: unknown): unknown {
  if (schema.type !== 'object') return args
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    throw new Error('tool arguments must be an object')
  }
  const record = args as Record<string, unknown>
  for (const key of schema.required ?? []) {
    if (!(key in record)) throw new Error(`missing required argument "${key}"`)
  }
  for (const [key, value] of Object.entries(record)) {
    const property = schema.properties?.[key]
    if (!property) {
      if (schema.additionalProperties === false) throw new Error(`unexpected argument "${key}"`)
      continue
    }
    checkType(key, property, value)
  }
  return args
}

export class ToolsService extends Service {
  static inject = ['systemPrompt']

  private readonly tools = new Map<string, ToolEntry>()

  constructor(ctx: Context) {
    super(ctx, 'tools')
    ctx.effect(() => ctx.systemPrompt.tools((context) => this.schemas({ agent: context.agent })))
  }

  /** 注册工具；返回精确的 disposer。重名直接抛错。 */
  register<Value>(definition: ToolDefinition<Value>, options: ToolRegistrationOptions = {}): () => void {
    if (this.tools.has(definition.name)) {
      throw new Error(`@coridis/core: tool '${definition.name}' is already registered`)
    }
    // 注册表只需要类型无关的工具形状；执行时 Value 由各自的 output 闭环。
    const entry: ToolEntry = { definition: definition as ToolDefinition, options }
    this.tools.set(definition.name, entry)
    this.ctx.emit('tools/change')
    return () => {
      if (this.tools.get(definition.name) === entry) this.tools.delete(definition.name)
      this.ctx.emit('tools/change')
    }
  }

  unregister(name: string): void {
    if (this.tools.delete(name)) this.ctx.emit('tools/change')
  }

  get(name: string): RegisteredTool | undefined {
    const entry = this.tools.get(name)
    if (!entry) return undefined
    return {
      definition: entry.definition,
      schema: {
        name: entry.definition.name,
        description: entry.definition.description,
        parameters: entry.definition.parameters,
      },
      active: true,
    }
  }

  list(context: ToolActivationContext = {}): readonly RegisteredTool[] {
    const result: RegisteredTool[] = []
    for (const entry of this.tools.values()) {
      if (entry.options.when && !entry.options.when(context)) continue
      result.push({
        definition: entry.definition,
        schema: {
          name: entry.definition.name,
          description: entry.definition.description,
          parameters: entry.definition.parameters,
        },
        active: true,
      })
    }
    return result
  }

  /** 交给 provider 的 schema，只包含本 step 准入的工具。 */
  schemas(context: ToolActivationContext = {}): readonly ToolSchema[] {
    return this.list(context).map((tool) => tool.schema)
  }

  /** 执行一次调用：校验参数 → pre-execute → execute → post-execute。 */
  async execute(name: string, args: unknown, context: ToolExecutionContext): Promise<ToolResult> {
    const entry = this.tools.get(name)
    if (!entry) throw new Error(`@coridis/core: unknown tool '${name}'`)

    const validated = validateArgs(entry.definition.parameters, args)
    const call = await this.ctx.waterfall(
      'tools/pre-execute',
      { definition: entry.definition, args: validated },
      context,
      async () => ({ definition: entry.definition, args: validated }),
    )

    let result: ToolResult
    try {
      const signal = call.definition.timeoutMs
        ? AbortSignal.any([context.signal, AbortSignal.timeout(call.definition.timeoutMs)])
        : context.signal
      const value = await call.definition.execute({ ...context, signal }, call.args)
      result = {
        content: call.definition.output.render(value),
        ...(call.definition.output.images
          ? { images: call.definition.output.images(value) }
          : {}),
        ...(call.definition.output.presentationMeta
          ? { presentationMeta: call.definition.output.presentationMeta(value) }
          : {}),
      }
    } catch (error) {
      result = {
        content: error instanceof Error ? error.message : String(error),
        isError: true,
      }
    }

    return this.ctx.waterfall('tools/post-execute', result, call, context, async () => result)
  }
}
