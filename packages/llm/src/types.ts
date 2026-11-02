/**
 * Provider 无关的 LLM 类型。
 *
 * message / tool schema 都使用可直接序列化为 JSON 的形状；provider 适配器负责
 * 转换成各家 API 的字段。任何模型可见内容都必须先进入会话日志。
 *
 * @module @coridis/llm/types
 */

export interface JsonSchema {
  readonly type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null'
  readonly description?: string
  readonly properties?: Readonly<Record<string, JsonSchema>>
  readonly required?: readonly string[]
  readonly items?: JsonSchema
  readonly enum?: readonly unknown[]
  readonly additionalProperties?: boolean | JsonSchema
}

export interface ToolSchema {
  readonly name: string
  readonly description: string
  readonly parameters: JsonSchema
}

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool'

export interface TextPart {
  readonly type: 'text'
  readonly text: string
}

export interface ToolCallPart {
  readonly type: 'tool-call'
  readonly callId: string
  readonly name: string
  readonly arguments: string
}

export interface ToolResultPart {
  readonly type: 'tool-result'
  readonly callId: string
  readonly content: string
  readonly isError?: boolean
}

export type ContentPart = TextPart | ToolCallPart | ToolResultPart

export interface Message {
  readonly role: MessageRole
  readonly content: readonly ContentPart[]
}

export interface GenerateOptions {
  readonly model?: string
  /** 系统提示；由 `ctx.systemPrompt.assemble()` 产出。 */
  readonly system?: string
  readonly messages: readonly Message[]
  readonly tools?: readonly ToolSchema[]
  readonly maxTokens?: number
  readonly temperature?: number
  readonly signal?: AbortSignal
}

export type FinishReason = 'stop' | 'tool-calls' | 'length' | 'error'

export interface TextDelta {
  readonly type: 'text-delta'
  readonly text: string
}

/** 增量 tool call；`index` 相同的 chunk 属于同一次调用。 */
export interface ToolCallDelta {
  readonly type: 'tool-call-delta'
  readonly index: number
  readonly callId?: string
  readonly name?: string
  readonly argumentsDelta?: string
}

export interface StreamEnd {
  readonly type: 'done'
  readonly finishReason: FinishReason
}

export type StreamChunk = TextDelta | ToolCallDelta | StreamEnd

export interface LlmProvider {
  readonly id: string
  /** 已知模型 id，用于校验与补全；缺省表示接受任意 model。 */
  readonly models?: readonly string[]
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>
}
