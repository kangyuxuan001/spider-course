/**
 * Anthropic Messages provider。
 *
 * 只把 `GenerateOptions` 翻译成 Messages 请求，并把流事件映射为 `StreamChunk`；
 * 不读写会话，也不组装 prompt。
 *
 * 已知限制：会话投影只保留文本与工具调用，不保留 thinking 块；需要严格续接
 * thinking 的模型请显式选择不启用 thinking 的型号。
 *
 * @module @coridis/llm/anthropic
 */

import Anthropic from '@anthropic-ai/sdk'
import type { Context } from 'cordis'
import z from 'schemastery'
import type {
  FinishReason,
  GenerateOptions,
  ImagePart,
  LlmProvider,
  Message,
  StreamChunk,
  ToolChoice,
} from './types.ts'

export const name = 'llm-anthropic'

export const inject = ['llm']

export interface AnthropicConfig {
  /** 读取 API key 的环境变量名；未设置时交给 SDK 的凭据链。 */
  apiKeyEnv: string
  baseUrl: string
  model: string
  maxTokens: number
}

export const AnthropicConfig: z<AnthropicConfig> = z.object({
  apiKeyEnv: z.string().default('ANTHROPIC_API_KEY'),
  baseUrl: z.string().default('https://api.anthropic.com'),
  model: z.string().default('claude-opus-5-5'),
  maxTokens: z.natural().default(64_000),
})

function imageBlock(part: ImagePart): Anthropic.ImageBlockParam {
  if (part.source.type === 'url') {
    return { type: 'image', source: { type: 'url', url: part.source.url } }
  }
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: part.source.mediaType,
      data: part.source.data,
    },
  }
}

/** 历史里的工具参数是字符串；Anthropic 需要结构化 input。 */
function toolInput(raw: string): unknown {
  if (!raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

/** 连续的 tool 消息合并为一个 user 消息，符合 Messages 的 tool_result 规则。 */
function toMessages(messages: readonly Message[]): Anthropic.MessageParam[] {
  const result: Anthropic.MessageParam[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!

    if (message.role === 'tool') {
      const blocks: Anthropic.ToolResultBlockParam[] = []
      while (index < messages.length && messages[index]!.role === 'tool') {
        for (const part of messages[index]!.content) {
          if (part.type !== 'tool-result') continue
          blocks.push({
            type: 'tool_result',
            tool_use_id: part.callId,
            content: part.content,
            ...(part.isError ? { is_error: true } : {}),
          })
        }
        index += 1
      }
      index -= 1
      if (blocks.length) result.push({ role: 'user', content: blocks })
      continue
    }

    if (message.role === 'assistant') {
      const blocks: Anthropic.ContentBlockParam[] = []
      for (const part of message.content) {
        if (part.type === 'text') {
          if (part.text) blocks.push({ type: 'text', text: part.text })
        } else if (part.type === 'tool-call') {
          blocks.push({
            type: 'tool_use',
            id: part.callId,
            name: part.name,
            input: toolInput(part.arguments),
          })
        }
      }
      if (blocks.length) result.push({ role: 'assistant', content: blocks })
      continue
    }

    const blocks: Anthropic.ContentBlockParam[] = []
    for (const part of message.content) {
      if (part.type === 'text') {
        if (part.text) blocks.push({ type: 'text', text: part.text })
      } else if (part.type === 'image') {
        blocks.push(imageBlock(part))
      }
    }
    if (blocks.length) result.push({ role: 'user', content: blocks })
  }
  return result
}

/** 当前 Claude 型号不接受强制 tool_choice，降级为 auto 并用 system 指令引导。 */
function toolChoiceOf(choice: ToolChoice): Anthropic.ToolChoice {
  if (choice === 'none') return { type: 'none' }
  return { type: 'auto' }
}

function forceHint(choice: ToolChoice): string | undefined {
  if (choice === 'required') return 'You must call at least one tool in this turn.'
  if (typeof choice === 'object') return `You must call the tool "${choice.name}" in this turn.`
  return undefined
}

function finishReasonOf(reason: Anthropic.StopReason | null): FinishReason {
  switch (reason) {
    case 'tool_use':
      return 'tool-calls'
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'length'
    case 'refusal':
      return 'error'
    default:
      return 'stop'
  }
}

/** 测试可注入的最小客户端面；默认使用真实 SDK。 */
export type AnthropicClient = Pick<Anthropic, 'messages'>

export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic'

  private readonly client: AnthropicClient
  private readonly config: AnthropicConfig

  constructor(config: AnthropicConfig, client?: AnthropicClient) {
    this.config = config
    const apiKey = process.env[config.apiKeyEnv]
    this.client =
      client ??
      new Anthropic({
        ...(apiKey ? { apiKey } : {}),
        baseURL: config.baseUrl,
      })
  }

  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const hint = options.toolChoice ? forceHint(options.toolChoice) : undefined
    const system = [options.system, hint].filter(Boolean).join('\n\n') || undefined
    const tools = options.tools?.length
      ? options.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: {
            ...tool.parameters,
            type: 'object',
          } as Anthropic.Tool.InputSchema,
        }))
      : undefined

    // 当前 Claude 型号拒绝 temperature / top_p，因此不转发 GenerateOptions.temperature。
    const stream = this.client.messages.stream(
      {
        model: options.model ?? this.config.model,
        max_tokens: options.maxTokens ?? this.config.maxTokens,
        ...(system ? { system } : {}),
        messages: toMessages(options.messages),
        ...(tools ? { tools } : {}),
        ...(options.toolChoice ? { tool_choice: toolChoiceOf(options.toolChoice) } : {}),
      },
      options.signal ? { signal: options.signal } : undefined,
    )

    let finish: FinishReason = 'stop'
    for await (const event of stream) {
      if (event.type === 'content_block_start') {
        if (event.content_block.type === 'tool_use') {
          yield {
            type: 'tool-call-delta',
            index: event.index,
            callId: event.content_block.id,
            name: event.content_block.name,
          }
        }
      } else if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') {
          yield { type: 'text-delta', text: event.delta.text }
        } else if (event.delta.type === 'input_json_delta') {
          yield {
            type: 'tool-call-delta',
            index: event.index,
            argumentsDelta: event.delta.partial_json,
          }
        }
      } else if (event.type === 'message_delta') {
        finish = finishReasonOf(event.delta.stop_reason)
      }
    }
    yield { type: 'done', finishReason: finish }
  }
}

export function apply(ctx: Context, config: AnthropicConfig): void {
  const provider = new AnthropicProvider(config)
  ctx.effect(() => ctx.llm.register(provider))
}
