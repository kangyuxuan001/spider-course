/** 终端文本的清洗、宽度、折行与截断；全部是纯函数。 */

/* oxlint-disable eslint/no-control-regex, eslint/no-misleading-character-class -- 清洗终端控制序列与计算组合字符宽度必须直接匹配码点 */
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const C1_OSC = /\x9d[^\x07\x9c]*(?:\x07|\x9c)/g

/** 删除终端控制序列与除 `\n`、`\t` 外的控制字符。 */
export function sanitize(text: string): string {
  return text
    .replace(OSC, '')
    .replace(C1_OSC, '')
    .replace(ANSI, '')
    .replace(/\x1b[@-_]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(/\r/g, '')
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '')
}

const WIDE =
  /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿가-힣豈-﫿︐-︙︰-﹯＀-｠￠-￦\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u
const ZERO = /[\p{M}​‍︀-️]/u

/** 单个码位的终端列宽。 */
export function charWidth(char: string): number {
  if (ZERO.test(char)) return 0
  return WIDE.test(char) ? 2 : 1
}

/** 可见宽度；忽略 SGR，制表符按 4 列计。 */
export function visibleWidth(text: string): number {
  let width = 0
  for (const char of stripAnsi(text)) {
    width += char === '\t' ? 4 : charWidth(char)
  }
  return width
}

/** 按可见宽度截断，超出时补 `…`。 */
export function truncate(text: string, width: number): string {
  const expanded = text.replace(/\t/g, '    ')
  if (visibleWidth(expanded) <= width) return expanded
  if (width <= 0) return ''
  let result = ''
  let used = 0
  for (const char of expanded) {
    const size = charWidth(char)
    if (used + size > width - 1) break
    result += char
    used += size
  }
  return `${result}…`
}

/** 从左侧截断，保留尾部。 */
export function truncateLeft(text: string, width: number): string {
  const expanded = text.replace(/\t/g, '    ')
  if (visibleWidth(expanded) <= width) return expanded
  if (width <= 0) return ''
  let result = ''
  let used = 0
  const chars = [...expanded]
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    const size = charWidth(chars[index]!)
    if (used + size > width - 1) break
    result = chars[index]! + result
    used += size
  }
  return `…${result}`
}

/** 按宽度折行；保留空行，不合并空白。 */
export function wrap(text: string, width: number): string[] {
  const limit = Math.max(1, width)
  const lines: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\t/g, '    ')
    if (!line) {
      lines.push('')
      continue
    }
    let current = ''
    let used = 0
    for (const char of line) {
      const size = charWidth(char)
      if (used + size > limit && current) {
        lines.push(current)
        current = ''
        used = 0
      }
      current += char
      used += size
    }
    lines.push(current)
  }
  return lines
}

/** 带首行/续行前缀的折行块。 */
export function wrapBlock(
  text: string,
  width: number,
  firstPrefix: string,
  nextPrefix = '  ',
): string[] {
  const prefixWidth = Math.max(visibleWidth(firstPrefix), visibleWidth(nextPrefix))
  const content = wrap(text, Math.max(1, width - prefixWidth))
  return content.map((line, index) => `${index === 0 ? firstPrefix : nextPrefix}${line}`)
}

/** 工具参数摘要：优先 path / url / query，否则压缩 JSON。 */
export function summarizeArgs(raw: string): string {
  const text = raw.trim()
  if (!text) return ''
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      for (const key of ['path', 'url', 'query']) {
        const value = record[key]
        if (typeof value === 'string' && value) return truncate(value, 60)
      }
    }
    const compact = JSON.stringify(parsed)
    return compact ? truncate(compact, 60) : ''
  } catch {
    return truncate(text.replace(/\s+/g, ' '), 60)
  }
}

/** 工具结果的首行与剩余行数。 */
export function resultSummary(content: string): { line: string; extra: number } {
  const lines = sanitize(content).split('\n')
  return { line: (lines[0] ?? '').trimEnd(), extra: Math.max(0, lines.length - 1) }
}
