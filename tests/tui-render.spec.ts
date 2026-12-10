import { test } from 'vitest'
import assert from 'node:assert/strict'
import type { SessionEvent } from '@coridis/core'
import { renderAvatar } from '../apps/cli/src/tui/avatar.ts'
import { avatarImageSequence, supportsInlineImages } from '../apps/cli/src/tui/avatar-image.ts'
import { visibleWidth } from '../apps/cli/src/tui/format.ts'
import {
  layoutInput,
  renderAssistant,
  renderEvent,
  renderHeader,
  renderIntro,
  renderNotice,
  renderPanelBottom,
  renderPanelLine,
  renderPanelTop,
  renderToolCall,
  renderToolResult,
  type Layout,
} from '../apps/cli/src/tui/render.ts'
import { createTheme } from '../apps/cli/src/tui/theme.ts'

const layout: Layout = { columns: 80, theme: createTheme(false) }

test('renders a user message with the prompt glyph', () => {
  const event: SessionEvent = {
    seq: 1,
    at: 1,
    type: 'user/message',
    message: { role: 'user', content: [{ type: 'text', text: '你好' }] },
  }
  assert.deepEqual(renderEvent(event, layout), ['› 你好'])
})

test('renders image attachments in user messages', () => {
  const event: SessionEvent = {
    seq: 1,
    at: 1,
    type: 'user/message',
    message: {
      role: 'user',
      content: [
        { type: 'text', text: '看图' },
        {
          type: 'image',
          name: 'a.png',
          source: { type: 'base64', mediaType: 'image/png', data: '' },
        },
      ],
    },
  }
  assert.deepEqual(renderEvent(event, layout), ['› 看图', '  [image: a.png]'])
})

test('renders assistant text as an indented block', () => {
  assert.deepEqual(renderAssistant('第一行\n第二行', layout), ['• 第一行', '  第二行'])
})

test('picks the largest avatar variant that fits the terminal', () => {
  assert.equal(renderAvatar(42, 40), undefined)
  assert.equal(renderAvatar(100, 21), undefined)

  for (const [columns, rows, height, width] of [
    [43, 22, 12, 38],
    [53, 25, 15, 48],
    [59, 27, 17, 54],
    [69, 30, 20, 64],
  ] as const) {
    const avatar = renderAvatar(columns, rows)
    assert.ok(avatar)
    assert.equal(avatar.lines.length, height)
    assert.equal(avatar.width, width)
    assert.equal(avatar.cellRows, height)
    assert.ok(avatar.lines.every((line) => visibleWidth(line) === width))
  }
  assert.ok(renderAvatar(69, 30)!.lines.some((line) => line.includes('\x1b[38;2;')))
})

test('shifts avatar pixels for idle animation frames', () => {
  const base = renderAvatar(100, 30)
  const shifted = renderAvatar(100, 30, 2)
  assert.ok(base && shifted)
  assert.equal(shifted.lines.length, base.lines.length)
  assert.notEqual(shifted.lines.join('\n'), base.lines.join('\n'))
})

test('builds an iTerm2 inline image sequence sized in cells', () => {
  const sequence = avatarImageSequence(54, 17)
  assert.ok(sequence.startsWith('\x1b]1337;File=inline=1;width=54;height=17;'))
  assert.ok(sequence.endsWith('\x07'))
  assert.ok(sequence.length > 10_000)
})

test('detects terminals that support inline images', () => {
  assert.equal(supportsInlineImages({ TERM_PROGRAM: 'vscode' }), true)
  assert.equal(supportsInlineImages({ TERM_PROGRAM: 'iTerm.app' }), true)
  assert.equal(supportsInlineImages({ WEZTERM_EXECUTABLE: '/usr/bin/wezterm' }), true)
  assert.equal(supportsInlineImages({ TERM_PROGRAM: 'xterm-256color' }), false)
})

test('renders the agent introduction with its preset name', () => {
  assert.deepEqual(renderIntro('小吴', layout), [
    '• 我是 小吴，可以帮你搜索网页、读取文件并回答问题。',
  ])
})

test('renders tool calls with a compact argument summary', () => {
  assert.deepEqual(renderToolCall('read', '{"path":"README.md"}', layout), ['  ↳ read README.md'])
})

test('renders tool results with status and remaining line count', () => {
  assert.deepEqual(renderToolResult('ok\nmore', false, layout), ['    └ ok (+1 行) ✓'])
  assert.deepEqual(renderToolResult('boom', true, layout), ['    └ boom ✗'])
  assert.deepEqual(renderToolResult('', false, layout), ['    └ (空) ✓'])
})

test('renders notices with the warning glyph', () => {
  assert.deepEqual(renderNotice('已中断', layout), ['! 已中断'])
})

test('frames transcript and input panels with a one-column safety margin', () => {
  const panel: Layout = { columns: 20, theme: createTheme(false) }
  const top = renderPanelTop('输出', panel)
  assert.equal(visibleWidth(top), 19)
  assert.ok(top.startsWith('┌─ 输出 '))
  assert.ok(top.endsWith('┐'))

  const input = renderPanelTop('输入', panel, '(o_o)')
  assert.equal(visibleWidth(input), 19)
  assert.ok(input.includes('(o_o) 输入'))

  assert.equal(visibleWidth(renderPanelBottom(panel)), 19)
  const line = renderPanelLine('› hello', panel)
  assert.equal(visibleWidth(line), 19)
  assert.ok(line.startsWith('│ › hello '))
  assert.ok(line.endsWith(' │'))
})

test('sanitizes model-controlled header, tool name and arguments', () => {
  assert.equal(
    renderHeader('m\x1b[31m', '/tmp/\x1b[31mred', layout),
    'dsh 0.0.0 · m · /tmp/red',
  )
  assert.deepEqual(renderToolCall('re\x1b]0;x\x07ad', '{"path":"a\\u001b[31mb"}', layout), [
    '  ↳ read ab',
  ])
})

test('lays out input wrapping and cursor position', () => {
  const wide = layoutInput('中文ab', 2, layout)
  assert.deepEqual(wide.lines, ['› 中文ab'])
  assert.equal(wide.row, 0)
  assert.equal(wide.column, 6)

  const wrapped = layoutInput('ab cd', 5, { columns: 5, theme: createTheme(false) })
  assert.deepEqual(wrapped.lines, ['› ab ', '  cd'])
  assert.equal(wrapped.row, 1)
  assert.equal(wrapped.column, 4)

  const emoji = layoutInput('😀😀', 0, { columns: 5, theme: createTheme(false) })
  assert.deepEqual(emoji.lines, ['› 😀', '  😀'])

  const multiline = layoutInput('ab\ncd', 5, layout)
  assert.deepEqual(multiline.lines, ['› ab', '  cd'])
  assert.equal(multiline.row, 1)
  assert.equal(multiline.column, 4)

  const blank = layoutInput('a\n\nb', 4, layout)
  assert.deepEqual(blank.lines, ['› a', '  ', '  b'])
  assert.equal(blank.row, 2)
  assert.equal(blank.column, 3)
})
