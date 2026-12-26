import { afterEach, describe, expect, it } from 'vitest'
import { DeepSeekProvider, parseDsmlToolCalls } from '../packages/llm/src/deepseek.ts'
import type { StreamChunk } from '../packages/llm/src/types.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  delete process.env.CORIDIS_BENCH_BASE_URL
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

  it('parses the bench gateway JSON response instead of SSE', async () => {
    process.env.CORIDIS_BENCH_BASE_URL = 'https://bench.test/v1'
    let body: Record<string, unknown> | undefined
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '42' }, finish_reason: 'stop' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch

    const chunks: StreamChunk[] = []
    for await (const chunk of provider().stream({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    })) {
      chunks.push(chunk)
    }

    expect(body!.stream).toBe(false)
    expect(body!.temperature).toBe(0)
    expect(chunks).toEqual([
      { type: 'text-delta', text: '42' },
      { type: 'done', finishReason: 'stop' },
    ])
  })

  it('parses DSML tool-call markup from assistant content', () => {
    const dsml = `<｜｜DSML｜｜calls>
<｜｜DSML｜｜invoke name="web_fetch">
<｜｜DSML｜｜parameter name="provider" string="true">firecrawl</｜｜DSML｜｜parameter>
<｜｜DSML｜｜parameter name="url" string="true">https://www.zhihu.com/question/1923801092208157132?x=1&amp;y=2</｜｜DSML｜｜parameter>
<｜｜DSML｜｜parameter name="limit" string="false">5</｜｜DSML｜｜parameter>
</｜｜DSML｜｜invoke>
<｜｜DSML｜｜invoke name="web_search">
<｜｜DSML｜｜parameter name="query" string="true">竞技体育</｜｜DSML｜｜parameter>
</｜｜DSML｜｜invoke>
</｜｜DSML｜｜calls>`

    expect(parseDsmlToolCalls(dsml)).toEqual({
      text: '',
      calls: [
        {
          name: 'web_fetch',
          arguments:
            '{"provider":"firecrawl","url":"https://www.zhihu.com/question/1923801092208157132?x=1&y=2","limit":5}',
        },
        { name: 'web_search', arguments: '{"query":"竞技体育"}' },
      ],
    })
  })

  it('turns DSML content into tool-call chunks in bench mode', async () => {
    process.env.CORIDIS_BENCH_BASE_URL = 'https://bench.test/v1'
    const dsml = `先查一下。
<｜｜DSML｜｜calls>
<｜｜DSML｜｜invoke name="web_fetch">
<｜｜DSML｜｜parameter name="provider" string="true">firecrawl</｜｜DSML｜｜parameter>
<｜｜DSML｜｜parameter name="url" string="true">https://example.com</｜｜DSML｜｜parameter>
</｜｜DSML｜｜invoke>
</｜｜DSML｜｜calls>`
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: dsml }, finish_reason: 'stop' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch

    const chunks: StreamChunk[] = []
    for await (const chunk of provider().stream({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    })) {
      chunks.push(chunk)
    }

    expect(chunks).toEqual([
      { type: 'text-delta', text: '先查一下。' },
      {
        type: 'tool-call-delta',
        index: 0,
        name: 'web_fetch',
        argumentsDelta: '{"provider":"firecrawl","url":"https://example.com"}',
      },
      { type: 'done', finishReason: 'tool-calls' },
    ])
  })

  it('retries bench requests on 502', async () => {
    process.env.CORIDIS_BENCH_BASE_URL = 'https://bench.test/v1'
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls <= 2) return new Response('bad gateway', { status: 502 })
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch

    const chunks: StreamChunk[] = []
    for await (const chunk of provider().stream({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    })) {
      chunks.push(chunk)
    }

    expect(calls).toBe(3)
    expect(chunks).toEqual([
      { type: 'text-delta', text: 'ok' },
      { type: 'done', finishReason: 'stop' },
    ])
  }, 10_000)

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
