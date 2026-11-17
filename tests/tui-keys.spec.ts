import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isNewlineSequence, kittyAction } from '../apps/cli/src/tui/keys.ts'

test('parses kitty Enter and Shift+Enter', () => {
  assert.equal(kittyAction('\x1b[13u'), 'submit')
  assert.equal(kittyAction('\x1b[13;2u'), 'newline')
  assert.equal(kittyAction('\x1b[13;3u'), 'newline')
  assert.equal(kittyAction('\x1b[13;6u'), 'newline')
})

test('parses kitty control keys', () => {
  assert.equal(kittyAction('\x1b[27u'), 'escape')
  assert.equal(kittyAction('\x1b[9u'), 'tab')
  assert.equal(kittyAction('\x1b[127u'), 'backspace')
  assert.equal(kittyAction('\x1b[99;5u'), 'ctrl-c')
  assert.equal(kittyAction('\x1b[100;5u'), 'ctrl-d')
  assert.equal(kittyAction('\x1b[108;5u'), 'ctrl-l')
  assert.equal(kittyAction('\x1b[106;5u'), 'newline')
  assert.equal(kittyAction('\x1b[97;3u'), 'ignore')
})

test('ignores non-kitty sequences and recognizes compatibility forms', () => {
  assert.equal(kittyAction(undefined), undefined)
  assert.equal(kittyAction('a'), undefined)
  assert.equal(kittyAction('\r'), undefined)
  assert.equal(isNewlineSequence('\x1b[13;2~'), true)
  assert.equal(isNewlineSequence('\x1b[27;2;13~'), true)
  assert.equal(isNewlineSequence('\x1b[13;2u'), false)
})
