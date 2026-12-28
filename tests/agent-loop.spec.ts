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
        argumentsDelta: JSON.stringify({ query: `x${this.calls}` }),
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

describe('agent loop hard deadline', () => {
  it('waits for the in-flight request and starts nothing after the deadline', async () => {
    class LateToolLlm implements LlmProvider {
      readonly id = 'late-tool'
      calls = 0
      abortedDuring = false

      async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
        this.calls += 1
        await new Promise((resolve) => setTimeout(resolve, 20))
        if (options.signal?.aborted) this.abortedDuring = true
        yield {
          type: 'tool-call-delta',
          index: 0,
          callId: 'c1',
          name: 'web_search',
          argumentsDelta: '{"query":"late"}',
        }
        yield { type: 'done', finishReason: 'tool-calls' }
      }
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const provider = new LateToolLlm()
    ctx.llm.register(provider)
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 4, firstStepTool: '' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    let toolCalls = 0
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
        toolCalls += 1
        return 'ok'
      },
      output: { render: (value: string) => value },
    })
    const agent: core.Agent = {
      id: 'test-agent' as core.AgentId,
      session: ctx.sessions.create(),
      model: undefined,
      maxStepsPerTurn: 4,
      preset: 'default',
      tools: ctx.tools,
      systemPrompt: ctx.systemPrompt,
    }

    const result = await ctx.agentLoop.run(agent, 'hi', { hardDeadlineMs: 5 })

    expect(provider.abortedDuring).toBe(false)
    expect(provider.calls).toBe(1)
    expect(toolCalls).toBe(0)
    expect(result.truncated).toBe(true)
  })
})

describe('agent loop per-turn policy', () => {
  it('keeps the system prompt minimal and leaves specialized guidance to tools', async () => {
    const { ctx, agent } = await setup('', false)
    const assembly = await ctx.systemPrompt.assemble({ agent })
    expect(assembly.text).toContain('Current date:')
    expect(assembly.text).toContain('same language and script as the user question')
    expect(assembly.text).not.toContain('read it directly from the attached image')
    expect(assembly.text).not.toContain('For superlative questions')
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
    expect(results[1]!.content).toContain('不是账户额度')
  })
})

describe('agent loop step limit', () => {
  it('makes a final no-tool call when steps are exhausted with pending tool results', async () => {
    const { ctx, provider, agent } = await setup('web_search', true)
    const result = await ctx.agentLoop.run(agent, 'hi', { maxSteps: 1 })

    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[1]!.tools ?? []).toHaveLength(0)
    expect(result.truncated).toBe(true)
    const last = result.events.filter((event) => event.type === 'assistant/message').at(-1)
    expect(last).toMatchObject({
      message: { role: 'assistant', content: [{ type: 'text', text: 'final answer' }] },
    })
  })
})

describe('agent loop soft deadline', () => {
  it('answers without tools once the soft deadline has passed', async () => {
    const { ctx, provider, agent } = await setup('web_search', true)
    const result = await ctx.agentLoop.run(agent, 'hi', { softDeadlineMs: 0 })

    expect(provider.requests).toHaveLength(1)
    expect(provider.requests[0]!.tools ?? []).toHaveLength(0)
    expect(result.events.some((event) => event.type === 'tool/call')).toBe(false)
    const assistant = result.events.find((event) => event.type === 'assistant/message')
    expect(assistant).toMatchObject({
      message: { role: 'assistant', content: [{ type: 'text', text: 'final answer' }] },
    })
  })
})

describe('agent loop empty responses', () => {
  it('retries empty replies with a plain-text instruction', async () => {
    class EmptyThenTextLlm implements LlmProvider {
      readonly id = 'empty-then-text'
      calls = 0

      async *stream(): AsyncGenerator<StreamChunk> {
        this.calls += 1
        if (this.calls < 3) {
          yield { type: 'done', finishReason: 'stop' }
          return
        }
        yield { type: 'text-delta', text: 'recovered answer' }
        yield { type: 'done', finishReason: 'stop' }
      }
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const provider = new EmptyThenTextLlm()
    ctx.llm.register(provider)
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 4, firstStepTool: '' })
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

    const result = await ctx.agentLoop.run(agent, 'hi')

    expect(provider.calls).toBe(3)
    const last = result.events.filter((event) => event.type === 'assistant/message').at(-1)
    expect(last).toMatchObject({
      message: { role: 'assistant', content: [{ type: 'text', text: 'recovered answer' }] },
    })
  })
})

describe('agent loop soft deadline after tool use', () => {
  it('does not issue a second final request after the wrapping answer', async () => {
    class WrapLlm implements LlmProvider {
      readonly id = 'wrap'
      calls = 0
      async *stream(): AsyncGenerator<StreamChunk> {
        this.calls += 1
        if (this.calls === 1) {
          yield { type: 'tool-call-delta', index: 0, callId: 'c1', name: 'slow', argumentsDelta: '{}' }
          yield { type: 'done', finishReason: 'tool-calls' }
          return
        }
        yield { type: 'text-delta', text: 'wrapped answer' }
        yield { type: 'done', finishReason: 'stop' }
      }
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const provider = new WrapLlm()
    ctx.llm.register(provider)
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 4, firstStepTool: '' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    ctx.tools.register({
      name: 'slow',
      description: 'slow',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return 'ok'
      },
      output: { render: (value: string) => value },
    })
    const agent: core.Agent = {
      id: 'test-agent' as core.AgentId,
      session: ctx.sessions.create(),
      model: undefined,
      maxStepsPerTurn: 4,
      preset: 'default',
      tools: ctx.tools,
      systemPrompt: ctx.systemPrompt,
    }
    const result = await ctx.agentLoop.run(agent, 'hi', { softDeadlineMs: 1 })
    expect(provider.calls).toBe(2)
    const last = result.events.filter((event) => event.type === 'assistant/message').at(-1)
    expect(last).toMatchObject({
      message: { role: 'assistant', content: [{ type: 'text', text: 'wrapped answer' }] },
    })
  })
})

describe('agent loop tool images', () => {
  it('attaches images returned by a tool as a follow-up user message', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.register(new FakeLlm())
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 4, firstStepTool: 'shot' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    ctx.tools.register({
      name: 'shot',
      description: 'shot',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
      async execute() {
        return 'ok'
      },
      output: {
        render: () => 'image loaded',
        images: () => [{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'QUJD' } }],
      },
    })
    const agent: core.Agent = {
      id: 'test-agent' as core.AgentId,
      session: ctx.sessions.create(),
      model: undefined,
      maxStepsPerTurn: 4,
      preset: 'default',
      tools: ctx.tools,
      systemPrompt: ctx.systemPrompt,
    }
    const result = await ctx.agentLoop.run(agent, 'hi')
    const users = result.events.filter((event) => event.type === 'user/message')
    expect(users).toHaveLength(2)
    expect(users[1]!.message.content.some((part) => part.type === 'image')).toBe(true)
  })
})

describe('agent loop empty answer retry', () => {
  it('makes a final text request when the model returns no text and no tool call', async () => {
    class SilentLlm implements LlmProvider {
      readonly id = 'silent'
      calls = 0
      async *stream(): AsyncGenerator<StreamChunk> {
        this.calls += 1
        if (this.calls === 1) {
          yield { type: 'done', finishReason: 'stop' }
          return
        }
        yield { type: 'text-delta', text: 'final text' }
        yield { type: 'done', finishReason: 'stop' }
      }
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const provider = new SilentLlm()
    ctx.llm.register(provider)
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 4, firstStepTool: '' })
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
    const result = await ctx.agentLoop.run(agent, 'hi')
    expect(provider.calls).toBe(2)
    const last = result.events.filter((event) => event.type === 'assistant/message').at(-1)
    expect(last).toMatchObject({
      message: { role: 'assistant', content: [{ type: 'text', text: 'final text' }] },
    })
  })
})

describe('agent loop per-tool call cap', () => {
  it('hides the tool and rejects calls after maxCallsPerTurn', async () => {
    class LoopLlm implements LlmProvider {
      readonly id = 'loop'
      readonly requests: GenerateOptions[] = []
      calls = 0
      async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
        this.calls += 1
        this.requests.push(options)
        yield {
          type: 'tool-call-delta',
          index: 0,
          callId: `c${this.calls}`,
          name: 'shot',
          argumentsDelta: JSON.stringify({ n: this.calls }),
        }
        yield { type: 'done', finishReason: 'tool-calls' }
      }
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const provider = new LoopLlm()
    ctx.llm.register(provider)
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 4, firstStepTool: '' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    let executions = 0
    ctx.tools.register({
      name: 'shot',
      description: 'shot',
      maxCallsPerTurn: 1,
      parameters: {
        type: 'object',
        properties: { n: { type: 'integer' } },
        additionalProperties: false,
      },
      async execute() {
        executions += 1
        return 'pong'
      },
      output: { render: (value: string) => value },
    })
    const agent: core.Agent = {
      id: 'test-agent' as core.AgentId,
      session: ctx.sessions.create(),
      model: undefined,
      maxStepsPerTurn: 4,
      preset: 'default',
      tools: ctx.tools,
      systemPrompt: ctx.systemPrompt,
    }
    const result = await ctx.agentLoop.run(agent, 'hi')
    expect(executions).toBe(1)
    expect(provider.requests[0]!.tools?.some((tool) => tool.name === 'shot')).toBe(true)
    expect(provider.requests[0]!.system).toContain('[budget] 本轮剩余调用次数：shot 1/1')
    expect(provider.requests[1]!.tools?.some((tool) => tool.name === 'shot')).toBe(false)
    const errors = result.events.filter((event) => event.type === 'tool/result' && event.isError)
    expect(errors.length).toBeGreaterThanOrEqual(1)
    expect(errors[0]).toMatchObject({ content: expect.stringContaining('最多调用 1 次') })
  })
})

describe('agent loop repeat cache', () => {
  it('reuses the result for identical tool calls without re-executing', async () => {
    class LoopLlm implements LlmProvider {
      readonly id = 'loop'
      async *stream(): AsyncGenerator<StreamChunk> {
        yield { type: 'tool-call-delta', index: 0, callId: 'c', name: 'ping', argumentsDelta: '{}' }
        yield { type: 'done', finishReason: 'tool-calls' }
      }
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.register(new LoopLlm())
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 5, firstStepTool: '' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    let executions = 0
    ctx.tools.register({
      name: 'ping',
      description: 'ping',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        executions += 1
        return 'pong'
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
    const result = await ctx.agentLoop.run(agent, 'hi')
    expect(executions).toBe(1)
    const results = result.events.filter((event) => event.type === 'tool/result')
    expect(results[1]).toMatchObject({ content: expect.stringContaining('[cached]') })
  })
})

describe('agent loop repeat cache with call cap', () => {
  it('counts cached repeats toward maxCallsPerTurn so a model cannot loop forever', async () => {
    class LoopLlm implements LlmProvider {
      readonly id = 'loop'
      async *stream(): AsyncGenerator<StreamChunk> {
        yield { type: 'tool-call-delta', index: 0, callId: 'c', name: 'ping', argumentsDelta: '{}' }
        yield { type: 'done', finishReason: 'tool-calls' }
      }
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.register(new LoopLlm())
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 5, firstStepTool: '' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    let executions = 0
    ctx.tools.register({
      name: 'ping',
      description: 'ping',
      maxCallsPerTurn: 2,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        executions += 1
        return 'pong'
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
    const result = await ctx.agentLoop.run(agent, 'hi')
    expect(executions).toBe(1)
    const results = result.events.filter((event) => event.type === 'tool/result')
    expect(results[1]).toMatchObject({ content: expect.stringContaining('[cached]') })
    expect(results[2]).toMatchObject({ content: expect.stringContaining('最多调用 2 次') })
  })
})

describe('agent loop parallel tool images', () => {
  it('keeps all tool results before the image user message', async () => {
    class TwoCallLlm implements LlmProvider {
      readonly id = 'two'
      calls = 0
      async *stream(): AsyncGenerator<StreamChunk> {
        this.calls += 1
        if (this.calls === 1) {
          yield { type: 'tool-call-delta', index: 0, callId: 'c1', name: 'shot', argumentsDelta: '{"query":"a"}' }
          yield { type: 'tool-call-delta', index: 1, callId: 'c2', name: 'shot', argumentsDelta: '{"query":"b"}' }
          yield { type: 'done', finishReason: 'tool-calls' }
          return
        }
        yield { type: 'text-delta', text: 'done' }
        yield { type: 'done', finishReason: 'stop' }
      }
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.register(new TwoCallLlm())
    await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 4, firstStepTool: '' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    ctx.tools.register({
      name: 'shot',
      description: 'shot',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
      async execute() {
        return 'ok'
      },
      output: {
        render: () => 'image loaded',
        images: () => [{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'QUJD' } }],
      },
    })
    const agent: core.Agent = {
      id: 'test-agent' as core.AgentId,
      session: ctx.sessions.create(),
      model: undefined,
      maxStepsPerTurn: 4,
      preset: 'default',
      tools: ctx.tools,
      systemPrompt: ctx.systemPrompt,
    }
    const result = await ctx.agentLoop.run(agent, 'hi')
    const roles = result.events.map((event) => event.type)
    const toolResults = roles.flatMap((type, index) => (type === 'tool/result' ? [index] : []))
    const imageMessage = result.events.findIndex(
      (event) => event.type === 'user/message' && event.message.content.some((part) => part.type === 'image'),
    )
    expect(toolResults).toHaveLength(2)
    expect(imageMessage).toBeGreaterThan(Math.max(...toolResults))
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
