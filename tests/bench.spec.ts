import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'vitest'
import { parseArgs, UsageError } from '../apps/cli/src/args.ts'
import {
  renderBenchResult,
  snapshotWorkspace,
  TRACE_FILENAME,
  writeBenchResult,
} from '../apps/cli/src/bench.ts'
import { extractImageUrls } from '../apps/cli/src/image.ts'
import type { SessionEvent } from '../packages/core/src/session.ts'

const events: SessionEvent[] = [
  { type: 'turn/start', turnId: 'turn-1', seq: 1, at: 100 },
  {
    type: 'user/message',
    message: { role: 'user', content: [{ type: 'text', text: '求 19 与 23 的和' }] },
    seq: 2,
    at: 101,
  },
  { type: 'step/start', stepId: 'step-1', seq: 3, at: 102 },
  { type: 'tool/call', callId: 'call-1', name: 'web_search', arguments: '{"query":"19+23"}', seq: 4, at: 103 },
  { type: 'tool/result', callId: 'call-1', content: '搜索结果', isError: false, seq: 5, at: 104 },
  {
    type: 'assistant/message',
    message: { role: 'assistant', content: [{ type: 'text', text: '42' }] },
    seq: 6,
    at: 105,
  },
  { type: 'step/end', stepId: 'step-1', seq: 7, at: 106 },
  { type: 'turn/end', turnId: 'turn-1', seq: 8, at: 107 },
]

test('parses Harness Bench flags only with the prompt subcommand', () => {
  const parsed = parseArgs(['--baseurl', 'http://127.0.0.1/v1', '--key', 'k', 'prompt', '你好'])
  assert.equal(parsed.mode, 'prompt')
  assert.deepEqual(parsed.bench, { baseUrl: 'http://127.0.0.1/v1', key: 'k' })
  assert.equal(parsed.prompt, '你好')

  assert.throws(() => parseArgs(['--baseurl', 'http://x', 'prompt', 'hi']), UsageError)
  assert.throws(() => parseArgs(['--key', 'k', 'prompt', 'hi']), UsageError)
  assert.throws(() => parseArgs(['--baseurl', 'http://x', '--key', 'k']), /prompt/)
  assert.throws(() => parseArgs(['--baseurl=', '--key=k', 'prompt', 'hi']), UsageError)
})

test('writes a trace and reports only files created or changed by the run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coridis-bench-'))
  try {
    writeFileSync(join(dir, 'attachment.txt'), '题目附件\n')
    const before = snapshotWorkspace(dir)

    writeFileSync(join(dir, 'answer.txt'), '19 与 23 的求和结果\n')
    const result = writeBenchResult(events, dir, before)

    assert.equal(result.answer, '42')
    assert.equal(result.trace, resolve(dir, TRACE_FILENAME))
    assert.deepEqual(
      result.outputs.map((output) => output.path),
      ['answer.txt'],
    )
    assert.equal(result.outputs[0]?.content, '19 与 23 的求和结果')

    const records = readFileSync(result.trace, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    assert.equal(records.length, 3)
    assert.deepEqual(
      records.map((record) => record.seq),
      [0, 1, 2],
    )
    assert.ok(records.every((record) => record.turn === 1))
    assert.equal(records[1]?.role, 'tool')
    assert.equal(records[1]?.name, 'web_search')
    assert.deepEqual(records[1]?.arguments, { query: '19+23' })
    assert.equal(records[1]?.result, '搜索结果')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('falls back to a non-empty answer when the model produced no text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coridis-bench-'))
  try {
    const before = snapshotWorkspace(dir)
    const emptyEvents: SessionEvent[] = [
      { type: 'turn/start', turnId: 'turn-1', seq: 1, at: 100 },
      {
        type: 'assistant/message',
        message: { role: 'assistant', content: [{ type: 'text', text: '   ' }] },
        seq: 2,
        at: 101,
      },
      { type: 'turn/end', turnId: 'turn-1', seq: 3, at: 102 },
    ]
    const result = writeBenchResult(emptyEvents, dir, before)
    assert.ok(result.answer.trim().length > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extracts Markdown image attachments without duplicates', () => {
  const prompt =
    '根据 ![附件 1](https://bench/a.png?ticket=1) 和 ![附件 2](https://bench/a.png?ticket=1) 以及 ![](https://bench/b.jpg)'
  assert.deepEqual(extractImageUrls(prompt), ['https://bench/a.png?ticket=1', 'https://bench/b.jpg'])
})

test('renders exactly one JSON object inside the markers', () => {
  const rendered = renderBenchResult({
    answer: '</hb_result>',
    outputs: [],
    trace: '/tmp/trace.jsonl',
  })
  assert.equal(rendered.split('</hb_result>').length, 2)
  assert.ok(rendered.startsWith('<hb_result>\n'))
  const start = '<hb_result>\n'.length
  const end = rendered.indexOf('\n</hb_result>')
  const parsed = JSON.parse(rendered.slice(start, end)) as { answer: string }
  assert.equal(parsed.answer, '</hb_result>')
})
