import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context, Service } from 'cordis'

/**
 * 最小 Cordis 集成测试：两个 provider 插件提供 web / llm，一个 agent 插件
 * 注入二者，完成一次 search → LLM 请求。全部是内存假实现，不依赖 API key
 * 或网络。
 *
 * 运行：
 *   ./.local/node/bin/node --import tsx --test tests/cordis.spec.ts
 */

interface SearchSource {
  readonly title: string
  readonly url: string
  readonly snippet?: string
}

interface SearchResult {
  readonly query: string
  readonly sources: readonly SearchSource[]
}

interface LlmRequest {
  readonly messages: readonly {
    readonly role: 'user'
    readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  }[]
}

type Chunk =
  | { readonly type: 'text-delta'; readonly text: string }
  | { readonly type: 'done'; readonly finishReason: 'stop' }

declare module 'cordis' {
  interface Context {
    web: FakeWeb
    llm: FakeLlm
    miniAgent: MiniAgent
  }

  interface Events {
    'agent/reply'(text: string): void
  }
}

class FakeWeb extends Service {
  readonly queries: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'web')
  }

  async search(request: { query: string }): Promise<SearchResult> {
    this.queries.push(request.query)
    return {
      query: request.query,
      sources: [
        {
          title: 'Cordis',
          url: 'https://example.com/cordis',
          snippet: 'Cordis is a plugin framework.',
        },
      ],
    }
  }
}

class FakeLlm extends Service {
  readonly requests: LlmRequest[] = []

  constructor(ctx: Context) {
    super(ctx, 'llm')
  }

  async *stream(request: LlmRequest): AsyncIterable<Chunk> {
    this.requests.push(request)
    yield { type: 'text-delta', text: 'Cordis ' }
    yield { type: 'text-delta', text: 'works.' }
    yield { type: 'done', finishReason: 'stop' }
  }
}

class MiniAgent extends Service {
  static inject = ['web', 'llm']

  constructor(ctx: Context) {
    super(ctx, 'miniAgent')
  }

  async run(query: string): Promise<string> {
    const { sources } = await this.ctx.web.search({ query })
    const context = sources.map((source) => `${source.title}: ${source.snippet ?? ''}`).join('\n')
    let reply = ''

    for await (const chunk of this.ctx.llm.stream({
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: `${query}\n\n${context}` }],
        },
      ],
    })) {
      if (chunk.type === 'text-delta') reply += chunk.text
    }

    this.ctx.emit('agent/reply', reply)
    return reply
  }
}

test('cordis: web search feeds one llm request', async () => {
  const ctx = new Context()
  const replies: string[] = []
  ctx.on('agent/reply', (text) => replies.push(text))

  // agent 先注册，靠 inject 等 web / llm 两个 service 就绪。
  const agentFiber = ctx.plugin(MiniAgent)
  const webFiber = ctx.plugin(FakeWeb)
  const llmFiber = ctx.plugin(FakeLlm)
  await agentFiber

  try {
    const reply = await ctx.miniAgent.run('what is cordis?')

    assert.equal(reply, 'Cordis works.')
    assert.deepEqual(replies, ['Cordis works.'])
    assert.deepEqual(ctx.web.queries, ['what is cordis?'])
    assert.equal(ctx.llm.requests.length, 1)

    const prompt = ctx.llm.requests[0]!.messages[0]!.content[0]!.text
    assert.match(prompt, /Cordis is a plugin framework\./)
  } finally {
    await agentFiber.dispose()
    assert.equal(ctx.get('miniAgent'), undefined)
    await webFiber.dispose()
    await llmFiber.dispose()
    assert.equal(ctx.get('web'), undefined)
    assert.equal(ctx.get('llm'), undefined)
  }
})
