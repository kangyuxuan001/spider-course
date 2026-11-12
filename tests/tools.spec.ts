import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import { SystemPrompt } from '../packages/core/src/system-prompt.ts'
import { ToolsService } from '../packages/core/src/tools.ts'

describe('@coridis/core tool schemas', () => {
  it('passes registered tools into prompt assembly', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolsService)
    ctx.tools.register({
      name: 'echo',
      description: 'echo text',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      async execute(_context, args) {
        return args
      },
      output: { render: (value) => JSON.stringify(value) },
    })

    const assembly = await ctx.systemPrompt.assemble()
    expect(assembly.tools.map((tool) => tool.name)).toEqual(['echo'])
  })
})
