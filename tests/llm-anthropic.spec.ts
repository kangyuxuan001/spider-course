import { describe, expect, it } from 'vitest'
import {
  AnthropicProvider,
  type AnthropicClient,
} from '../packages/llm/src/anthropic.ts'

const config = {
  apiKeyEnv: 'ANTHROPIC_API_KEY',
  baseUrl: 'https://example.test',
  model: 'claude-opus-5-5',
  maxTokens: 1234,
}

function fakeClient(events: object[], bodies: Record<string, unknown>[]): AnthropicClient {
  return {
    messages: {
      stream: (body: Record<string, unknown>) => {
        bodies.push(body)
        return (async function* () {
          yield* events
        })()
      },
    },
  } as unknown as AnthropicClient
}

async function collect(
  provider: AnthropicProvider,
  options: Parameters<AnthropicProvider['stream']>[0],
) {
  const chunks = []
  for await (const chunk of provider.stream(options)) chunks.push(chunk)
  return chunks
}

describe('@coridis/llm anthropic provider', () => {
  it('maps text, tool calls and tool results to the Messages shape', async () => {
    const bodies: Record<string, unknown>[] = []
    const events = [
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'toolu_1', name: 'read', input: {} },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"path":"README.md"}' },
      },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'hello' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ]

    const chunks = await collect(new AnthropicProvider(config, fakeClient(events, bodies)), {
      system: 'sys',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'calling' },
            { type: 'tool-call', callId: 'toolu_1', name: 'read', arguments: '{"path":"README.md"}' },
          ],
        },
        { role: 'tool', content: [{ type: 'tool-result', callId: 'toolu_1', content: 'ok' }] },
        {
          role: 'tool',
          content: [{ type: 'tool-result', callId: 'toolu_2', content: 'bad', isError: true }],
        },
      ],
      tools: [
        {
          name: 'read',
          description: 'read a file',
          parameters: {
            type: 'object',
            properties: { path: { type: 'string' } },
            required: ['path'],
          },
        },
      ],
      toolChoice: 'auto',
    })

    expect(chunks).toEqual([
      { type: 'tool-call-delta', index: 0, callId: 'toolu_1', name: 'read' },
      { type: 'tool-call-delta', index: 0, argumentsDelta: '{"path":"README.md"}' },
      { type: 'text-delta', text: 'hello' },
      { type: 'done', finishReason: 'tool-calls' },
    ])

    const body = bodies[0]!
    expect(body.model).toBe('claude-opus-5-5')
    expect(body.max_tokens).toBe(1234)
    expect(body.system).toBe('sys')
    expect(body.tool_choice).toEqual({ type: 'auto' })
    expect(body.tools).toEqual([
      {
        name: 'read',
        description: 'read a file',
        input_schema: expect.objectContaining({ type: 'object', required: ['path'] }),
      },
    ])
    expect(body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'calling' },
          { type: 'tool_use', id: 'toolu_1', name: 'read', input: { path: 'README.md' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' },
          { type: 'tool_result', tool_use_id: 'toolu_2', content: 'bad', is_error: true },
        ],
      },
    ])
  })

  it('maps user images to Anthropic image blocks', async () => {
    const bodies: Record<string, unknown>[] = []
    const provider = new AnthropicProvider(config, fakeClient([], bodies))

    await collect(provider, {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'look' },
            {
              type: 'image',
              name: 'a.png',
              source: { type: 'base64', mediaType: 'image/png', data: 'QUJD' },
            },
            { type: 'image', source: { type: 'url', url: 'https://example.com/b.png' } },
          ],
        },
      ],
    })

    expect(bodies[0]!.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
          { type: 'image', source: { type: 'url', url: 'https://example.com/b.png' } },
        ],
      },
    ])
  })

  it('downgrades forced tool choice and adds a system hint', async () => {
    const bodies: Record<string, unknown>[] = []
    const provider = new AnthropicProvider(
      config,
      fakeClient([{ type: 'message_delta', delta: { stop_reason: 'end_turn' } }], bodies),
    )

    await collect(provider, {
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      toolChoice: { name: 'read' },
    })

    const body = bodies[0]!
    expect(body.tool_choice).toEqual({ type: 'auto' })
    expect(body.system).toContain('must call the tool "read"')
  })
})
