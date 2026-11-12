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
import type {
  ContentPart,
  FinishReason,
  GenerateOptions,
  LlmProvider,
  StreamChunk,
} from './types.ts'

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

interface ChatMessage {
  role: string
  content: string | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
}

interface StreamPayload {
  choices?: {
    delta?: {
      content?: string | null
      tool_calls?: {
        index: number
        id?: string
        function?: { name?: string; arguments?: string }
      }[]
    }
    finish_reason?: string | null
  }[]
}

function textOf(parts: readonly ContentPart[]): string {
  return parts.filter((part) => part.type === 'text').map((part) => part.text).join('')
}

/** 把会话消息展开成 OpenAI 兼容的 role/content 行。 */
function toChatMessages(options: GenerateOptions): ChatMessage[] {
  const result: ChatMessage[] = []
  if (options.system) result.push({ role: 'system', content: options.system })

  for (const message of options.messages) {
    if (message.role === 'tool') {
      for (const part of message.content) {
        if (part.type === 'tool-result') {
          result.push({ role: 'tool', content: part.content, tool_call_id: part.callId })
        }
      }
      continue
    }

    if (message.role === 'assistant') {
      const toolCalls = message.content.filter((part) => part.type === 'tool-call')
      const text = textOf(message.content)
      if (!text && !toolCalls.length) continue
      const entry: ChatMessage = { role: 'assistant', content: text || null }
      if (toolCalls.length) {
        entry.tool_calls = toolCalls.map((part) => ({
          id: part.callId,
          type: 'function',
          function: { name: part.name, arguments: part.arguments },
        }))
      }
      result.push(entry)
      continue
    }

    result.push({ role: message.role, content: textOf(message.content) })
  }
  return result
}

function finishReasonOf(reason: string | null | undefined): FinishReason {
  if (reason === 'tool_calls') return 'tool-calls'
  if (reason === 'length') return 'length'
  return 'stop'
}

export class DeepSeekProvider implements LlmProvider {
  readonly id = 'deepseek'
  readonly models = ['deepseek-chat', 'deepseek-reasoner']

  constructor(readonly config: DeepSeekConfig) {}

  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const apiKey = process.env[this.config.apiKeyEnv]
    if (!apiKey) throw new Error(`@coridis/llm: environment variable ${this.config.apiKeyEnv} is not set`)

    const url = `${this.config.baseUrl.replace(/\/$/, '')}/chat/completions`
    const body = {
      model: options.model ?? this.config.model,
      messages: toChatMessages(options),
      stream: true,
      ...(options.tools?.length
        ? {
            tools: options.tools.map((tool) => ({
              type: 'function',
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            })),
            tool_choice: 'auto',
          }
        : {}),
      ...(options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens }),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: options.signal ?? null,
    })

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500)
      throw new Error(`@coridis/llm: DeepSeek HTTP ${response.status}: ${detail}`)
    }
    if (!response.body) throw new Error('@coridis/llm: DeepSeek returned an empty body')

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let finish: FinishReason = 'stop'
    let ended = false

    try {
      while (!ended) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        let newline: number
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '')
          buffer = buffer.slice(newline + 1)
          if (!line.startsWith('data:')) continue

          const data = line.slice(5).trim()
          if (!data) continue
          if (data === '[DONE]') {
            ended = true
            break
          }

          const payload = JSON.parse(data) as StreamPayload
          const choice = payload.choices?.[0]
          if (!choice) continue

          if (choice.delta?.content) {
            yield { type: 'text-delta', text: choice.delta.content }
          }
          for (const call of choice.delta?.tool_calls ?? []) {
            yield {
              type: 'tool-call-delta',
              index: call.index,
              ...(call.id ? { callId: call.id } : {}),
              ...(call.function?.name ? { name: call.function.name } : {}),
              ...(call.function?.arguments ? { argumentsDelta: call.function.arguments } : {}),
            }
          }
          if (choice.finish_reason) finish = finishReasonOf(choice.finish_reason)
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }

    yield { type: 'done', finishReason: finish }
  }
}

export function apply(ctx: Context, config: DeepSeekConfig): void {
  const provider = new DeepSeekProvider(config)
  ctx.effect(() => ctx.llm.register(provider))
}
