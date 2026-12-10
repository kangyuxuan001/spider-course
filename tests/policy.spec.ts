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

test('factual questions force a search', () => {
  assert.equal(planTurn('巴菲特生前办过几次“巴菲特午餐”？').firstStepTool, 'web_search')
  assert.equal(planTurn('这家公司现在有多少员工').firstStepTool, 'web_search')
})

test('always mode forces a search regardless of the prompt', () => {
  assert.deepEqual(planTurn('19 与 23 的和', 0, 'always'), {
    firstStepTool: 'web_search',
    maxSearches: 4,
    maxFetches: 6,
  })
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
