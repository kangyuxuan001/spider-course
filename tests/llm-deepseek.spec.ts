import { afterEach, describe, expect, it } from 'vitest'
import { DeepSeekProvider } from '../packages/llm/src/deepseek.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function provider(): DeepSeekProvider {
  process.env.CORIDIS_TEST_KEY = 'test'
  return new DeepSeekProvider({
    apiKeyEnv: 'CORIDIS_TEST_KEY',
    baseUrl: 'https://example.test',
    model: 'test-model',
  })
}

async function capture(options: Parameters<DeepSeekProvider['stream']>[0]) {
  const bodies: Record<string, unknown>[] = []
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return new Response('data: [DONE]\n\n', { status: 200 })
  }) as typeof fetch
  for await (const _chunk of provider().stream(options)) {
    // 只关心请求体。
  }
  return bodies
}

describe('@coridis/llm deepseek provider', () => {
  it('keeps text-only user messages as strings', async () => {
    const bodies = await capture({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    })
    expect(bodies[0]!.messages).toEqual([{ role: 'user', content: 'hi' }])
  })

  it('maps images to OpenAI image_url content parts', async () => {
    const bodies = await capture({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'look' },
            {
              type: 'image',
              source: { type: 'base64', mediaType: 'image/png', data: 'QUJD' },
            },
            { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } },
          ],
        },
      ],
    })
    expect(bodies[0]!.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
          { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
        ],
      },
    ])
  })
})
