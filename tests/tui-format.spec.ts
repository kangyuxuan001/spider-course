import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  resultSummary,
  sanitize,
  summarizeArgs,
  truncate,
  visibleWidth,
  wrap,
} from '../apps/cli/src/tui/format.ts'

test('sanitize removes terminal controls but keeps newlines and tabs', () => {
  const input = '\x1b[31mred\x1b[0m\x1b]0;title\x07\r\nnext\tline\x07'
  assert.equal(sanitize(input), 'red\nnext\tline')
})

test('visibleWidth follows East Asian width', () => {
  assert.equal(visibleWidth('abc'), 3)
  assert.equal(visibleWidth('中文'), 4)
  assert.equal(visibleWidth('é'), 1)
  assert.equal(visibleWidth('\x1b[32mok\x1b[0m'), 2)
})

test('wrap breaks by display width and keeps explicit newlines', () => {
  assert.deepEqual(wrap('中文中文', 4), ['中文', '中文'])
  assert.deepEqual(wrap('a\n\nb', 10), ['a', '', 'b'])
  assert.deepEqual(wrap('abc', 10), ['abc'])
})

test('truncate reserves one column for the ellipsis', () => {
  assert.equal(truncate('abcdef', 4), 'abc…')
  assert.equal(truncate('中文字', 5), '中文…')
  assert.equal(truncate('abc', 3), 'abc')
  assert.equal(truncate('abc', 0), '')
})

test('summarizeArgs prefers path, url and query', () => {
  assert.equal(summarizeArgs('{"path":"README.md","limit":10}'), 'README.md')
  assert.equal(summarizeArgs('{"url":"https://example.com"}'), 'https://example.com')
  assert.equal(summarizeArgs('{"query":"天气"}'), '天气')
  assert.equal(summarizeArgs('{"a":1}'), '{"a":1}')
  assert.equal(summarizeArgs('not json'), 'not json')
})

test('resultSummary reports the first line and remaining count', () => {
  assert.deepEqual(resultSummary('first\nsecond\nthird'), { line: 'first', extra: 2 })
  assert.deepEqual(resultSummary(''), { line: '', extra: 0 })
  assert.deepEqual(resultSummary('\x1b[31mred\x1b[0m'), { line: 'red', extra: 0 })
})
