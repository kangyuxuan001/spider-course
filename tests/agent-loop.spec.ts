import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import * as core from '../packages/core/src/index.ts'
import { LlmRuntime } from '../packages/llm/src/index.ts'
import type { GenerateOptions, LlmProvider, StreamChunk } from '../packages/llm/src/types.ts'

class FakeLlm implements LlmProvider {
  readonly id = 'fake'
  readonly requests: GenerateOptions[] = []

  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    this.requests.push(options)
    if (typeof options.toolChoice === 'object') {
      yield {
        type: 'tool-call-delta',
        index: 0,
        callId: 'call-1',
        name: options.toolChoice.name,
        argumentsDelta: '{"query":"cordis"}',
      }
      yield { type: 'done', finishReason: 'tool-calls' }
      return
    }
    yield { type: 'text-delta', text: 'final answer' }
    yield { type: 'done', finishReason: 'stop' }
  }
}

async function setup(firstStepTool: string, registerSearch: boolean) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  const provider = new FakeLlm()
  ctx.llm.register(provider)
  await ctx.plugin(core, {
    personaPrefix: 'test',
    maxStepsPerTurn: 4,
    firstStepTool,
  })

  if (registerSearch) {
    ctx.tools.register({
      name: 'web_search',
      description: 'search',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
      async execute(_context, args) {
        return (args as { query: string }).query
      },
      output: { render: (query: string) => `result for ${query}` },
    })
  }

  // 跳过 AgentRegistry：无 preset 时的回退路径要求调用方已注入 tools。
  const agent: core.Agent = {
    id: 'test-agent' as core.AgentId,
    session: ctx.sessions.create(),
    model: undefined,
    maxStepsPerTurn: 4,
    preset: 'default',
    tools: ctx.tools,
    systemPrompt: ctx.systemPrompt,
  }
  return { ctx, provider, agent }
}

class BudgetLlm implements LlmProvider {
  readonly id = 'budget'
  calls = 0

  async *stream(): AsyncGenerator<StreamChunk> {
    this.calls += 1
    if (this.calls <= 2) {
      yield {
        type: 'tool-call-delta',
        index: 0,
        callId: `call-${this.calls}`,
        name: 'web_search',
        argumentsDelta: '{"query":"x"}',
      }
      yield { type: 'done', finishReason: 'tool-calls' }
      return
    }
    yield { type: 'text-delta', text: 'answer' }
    yield { type: 'done', finishReason: 'stop' }
  }
}

class AbortableLlm implements LlmProvider {
  readonly id = 'abortable'

  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    yield { type: 'text-delta', text: 'partial' }
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted) return resolve()
      options.signal?.addEventListener('abort', () => resolve(), { once: true })
    })
  }
}

describe('agent loop abort', () => {
  it('returns the partial answer when the turn is aborted', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.register(new AbortableLlm())
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 4, firstStepTool: '' })
    // core 的子插件在下一拍激活；等待 agentLoop 注册完成。
    await new Promise((resolve) => setTimeout(resolve, 0))

    const agent: core.Agent = {
      id: 'test-agent' as core.AgentId,
      session: ctx.sessions.create(),
      model: undefined,
      maxStepsPerTurn: 4,
      preset: 'default',
      tools: ctx.tools,
      systemPrompt: ctx.systemPrompt,
    }

    const controller = new AbortController()
    setTimeout(() => controller.abort(), 10)
    const result = await ctx.agentLoop.run(agent, 'hi', { signal: controller.signal })

    expect(result.truncated).toBe(true)
    const assistant = result.events.find((event) => event.type === 'assistant/message')
    expect(assistant).toMatchObject({
      message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }] },
    })
  })
})

describe('agent loop per-turn policy', () => {
  it('tells the model to search before answering factual questions', async () => {
    const { ctx, agent } = await setup('', false)
    const assembly = await ctx.systemPrompt.assemble({ agent })
    expect(assembly.text).toContain('search the web before answering')
  })

  it('lets the caller disable the configured first-step tool', async () => {
    const { ctx, provider, agent } = await setup('web_search', true)
    const result = await ctx.agentLoop.run(agent, 'hi', { firstStepTool: null })

    expect(provider.requests).toHaveLength(1)
    expect(provider.requests[0]!.toolChoice).toBeUndefined()
    expect(result.steps).toBe(1)
  })

  it('blocks tool calls beyond the per-turn budget', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.register(new BudgetLlm())
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 5, firstStepTool: '' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    let executions = 0
    ctx.tools.register({
      name: 'web_search',
      description: 'search',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
      async execute() {
        executions += 1
        return 'ok'
      },
      output: { render: (value: string) => value },
    })

    const agent: core.Agent = {
      id: 'test-agent' as core.AgentId,
      session: ctx.sessions.create(),
      model: undefined,
      maxStepsPerTurn: 5,
      preset: 'default',
      tools: ctx.tools,
      systemPrompt: ctx.systemPrompt,
    }

    const result = await ctx.agentLoop.run(agent, 'q', {
      firstStepTool: null,
      maxSearches: 1,
    })

    expect(executions).toBe(1)
    const results = result.events.filter((event) => event.type === 'tool/result')
    expect(results).toHaveLength(2)
    expect(results[1]!).toMatchObject({ content: expect.stringContaining('上限') })
  })
})

describe('agent loop first-step tool', () => {
  it('forces the tool once, then restores auto for the next step', async () => {
    const { ctx, provider, agent } = await setup('web_search', true)
    const result = await ctx.agentLoop.run(agent, '最新消息')

    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[0]!.toolChoice).toEqual({ name: 'web_search' })
    expect(provider.requests[1]!.toolChoice).toBeUndefined()
    expect(result.steps).toBe(2)

    const toolResult = result.events.find((event) => event.type === 'tool/result')
    expect(toolResult).toMatchObject({ content: 'result for cordis', isError: false })
  })

  it('does not force a tool that is not available', async () => {
    const { ctx, provider, agent } = await setup('web_search', false)
    const result = await ctx.agentLoop.run(agent, 'hi')

    expect(provider.requests).toHaveLength(1)
    expect(provider.requests[0]!.toolChoice).toBeUndefined()
    expect(result.steps).toBe(1)
  })

  it('adds images to the user message', async () => {
    const { ctx, provider, agent } = await setup('', false)
    const image = {
      type: 'image' as const,
      name: 'a.png',
      source: { type: 'base64' as const, mediaType: 'image/png' as const, data: 'QUJD' },
    }
    const result = await ctx.agentLoop.run(agent, '看图', { images: [image] })

    const user = result.events.find((event) => event.type === 'user/message')
    expect(user).toMatchObject({
      message: { role: 'user', content: [{ type: 'text', text: '看图' }, image] },
    })
    expect(provider.requests[0]!.messages[0]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: '看图' }, image],
    })
  })
})
