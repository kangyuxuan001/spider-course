import assert from 'node:assert/strict'
import { test } from 'vitest'
import { planTurn } from '../apps/cli/src/policy.ts'

test('attachments skip the forced first search', () => {
  assert.deepEqual(planTurn('根据 ![附件 1](https://bench/a.png) 回答'), {
    firstStepTool: null,
    maxSearches: 2,
    maxFetches: 3,
  })
  assert.deepEqual(planTurn('看图', 1), {
    firstStepTool: null,
    maxSearches: 2,
    maxFetches: 3,
  })
})

test('time-sensitive prompts force a search', () => {
  assert.deepEqual(planTurn('2027 考研最新分数线'), {
    firstStepTool: 'web_search',
    maxSearches: 3,
    maxFetches: 5,
  })
  assert.equal(planTurn('latest news').firstStepTool, 'web_search')
})

test('plain and URL prompts do not force a search', () => {
  assert.deepEqual(planTurn('19 与 23 的和'), {
    firstStepTool: null,
    maxSearches: 3,
    maxFetches: 4,
  })
  assert.deepEqual(planTurn('总结 https://example.com 的内容'), {
    firstStepTool: null,
    maxSearches: 1,
    maxFetches: 3,
  })
})
