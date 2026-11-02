/**
 * 工具注册表与调用流水线。
 *
 * 工具定义只是 schema + execute；准入（`when`）、截断、审批都通过
 * `tools/pre-execute` / `tools/post-execute` 这两个 waterfall 叠加。
 *
 * @module @coridis/core/tools
 */

import { Context, Service } from 'cordis'
import type { JsonSchema, ToolSchema } from '@coridis/llm'

export interface ToolExecutionContext {
  readonly signal: AbortSignal
  readonly callId: string
  /** 发起调用的 agent；工具可据此读取会话或工作区。 */
  readonly agent?: unknown
}

export interface ToolResult {
  readonly content: string
  readonly isError?: boolean
  readonly presentationMeta?: Readonly<Record<string, unknown>>
}

export interface ToolOutput<Value = unknown> {
  render(value: Value): string
  presentationMeta?(value: Value): Readonly<Record<string, unknown>>
}

export interface ToolDefinition<Value = unknown> {
  readonly name: string
  readonly description: string
  readonly parameters: JsonSchema
  readonly timeoutMs?: number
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

export class ToolsService extends Service {
  static inject = ['systemPrompt']

  constructor(ctx: Context) {
    super(ctx, 'tools')
  }

  /** 注册工具；返回精确的 disposer。重名直接抛错。 */
  register(_definition: ToolDefinition, _options: ToolRegistrationOptions = {}): () => void {
    throw new Error('@coridis/core: ToolsService.register() is not implemented')
  }

  unregister(_name: string): void {
    throw new Error('@coridis/core: ToolsService.unregister() is not implemented')
  }

  get(_name: string): RegisteredTool | undefined {
    throw new Error('@coridis/core: ToolsService.get() is not implemented')
  }

  list(_context: ToolActivationContext = {}): readonly RegisteredTool[] {
    throw new Error('@coridis/core: ToolsService.list() is not implemented')
  }

  /** 交给 provider 的 schema，只包含本 step 准入的工具。 */
  schemas(_context: ToolActivationContext = {}): readonly ToolSchema[] {
    throw new Error('@coridis/core: ToolsService.schemas() is not implemented')
  }

  /** 执行一次调用：校验参数 → pre-execute → execute → post-execute。 */
  execute(_name: string, _args: unknown, _context: ToolExecutionContext): Promise<ToolResult> {
    throw new Error('@coridis/core: ToolsService.execute() is not implemented')
  }
}
