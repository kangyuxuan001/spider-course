import { test } from 'vitest'
import assert from 'node:assert/strict'
import { parseArgs, UsageError } from '../apps/cli/src/args.ts'

test('bare invocation starts chat mode', () => {
  assert.deepEqual(parseArgs([]), {
    mode: 'chat',
    configPath: 'agent.cordis.yml',
    images: [],
    dumpConfig: false,
  })
})

test('parses options before the prompt subcommand', () => {
  assert.deepEqual(parseArgs(['--config', 'a.yml', '--model=deepseek-reasoner', 'prompt', '你好']), {
    mode: 'prompt',
    prompt: '你好',
    configPath: 'a.yml',
    model: 'deepseek-reasoner',
    images: [],
    dumpConfig: false,
  })
})

test('joins the task text and stops parsing options after prompt', () => {
  assert.deepEqual(parseArgs(['prompt', '解释', '--model', 'x']), {
    mode: 'prompt',
    prompt: '解释 --model x',
    configPath: 'agent.cordis.yml',
    images: [],
    dumpConfig: false,
  })
})

test('rejects positional task text without the prompt subcommand', () => {
  assert.throws(() => parseArgs(['总结一下']), (error: unknown) => {
    assert.ok(error instanceof UsageError)
    assert.match(error.message, /dsh prompt/)
    return true
  })
})

test('rejects prompt without text and unknown options', () => {
  assert.throws(() => parseArgs(['prompt']), UsageError)
  assert.throws(() => parseArgs(['--wat']), UsageError)
  assert.throws(() => parseArgs(['--config']), UsageError)
  assert.throws(() => parseArgs(['--model']), UsageError)
  assert.throws(() => parseArgs(['--preset']), UsageError)
})

test('parses preset selection before the prompt subcommand', () => {
  assert.deepEqual(parseArgs(['--preset', 'minimal', 'prompt', 'hi']), {
    mode: 'prompt',
    prompt: 'hi',
    configPath: 'agent.cordis.yml',
    preset: 'minimal',
    images: [],
    dumpConfig: false,
  })
  assert.equal(parseArgs(['--preset=minimal']).preset, 'minimal')
})

test('collects --image only for the prompt subcommand', () => {
  const parsed = parseArgs(['--image', 'a.png', '--image=b.jpg', 'prompt', '看图'])
  assert.equal(parsed.mode, 'prompt')
  assert.deepEqual(parsed.images, ['a.png', 'b.jpg'])
  assert.throws(() => parseArgs(['--image', 'a.png']), /只能与 prompt/)
  assert.throws(() => parseArgs(['--image']), UsageError)
})

test('dump-config works in both modes', () => {
  assert.equal(parseArgs(['--dump-config']).dumpConfig, true)
  assert.equal(parseArgs(['--dump-config', 'prompt', 'hi']).dumpConfig, true)
})

test('parses --fresh in both modes', () => {
  assert.equal(parseArgs(['--fresh']).fresh, true)
  assert.deepEqual(parseArgs(['--fresh', 'prompt', 'hi']), {
    mode: 'prompt',
    prompt: 'hi',
    configPath: 'agent.cordis.yml',
    images: [],
    dumpConfig: false,
    fresh: true,
  })
})
