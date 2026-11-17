/** 终端增强按键：解析 kitty keyboard protocol 的 CSI u 序列。 */

/* oxlint-disable eslint/no-control-regex -- 按键序列必须以 ESC 开头 */
export type KeyAction =
  | 'submit'
  | 'newline'
  | 'escape'
  | 'backspace'
  | 'tab'
  | 'ctrl-c'
  | 'ctrl-d'
  | 'ctrl-l'
  | 'ignore'

const CSI_U = /^\x1b\[(\d+)(?:;(\d+))?u$/

/**
 * 启用 kitty keyboard protocol 后，Enter、Tab、Backspace、Escape 与 Ctrl 组合
 * 会编码为 CSI u。返回 undefined 表示不是该协议，交给原有按键逻辑。
 */
export function kittyAction(sequence: string | undefined): KeyAction | undefined {
  if (!sequence) return undefined
  const match = CSI_U.exec(sequence)
  if (!match) return undefined
  const code = Number(match[1])
  const modifiers = Number(match[2] ?? 1) - 1
  const shift = (modifiers & 1) !== 0
  const alt = (modifiers & 2) !== 0
  const ctrl = (modifiers & 4) !== 0

  switch (code) {
    case 13:
      return shift || alt ? 'newline' : 'submit'
    case 27:
      return 'escape'
    case 9:
      return shift ? 'ignore' : 'tab'
    case 127:
      return 'backspace'
    case 99:
      return ctrl ? 'ctrl-c' : 'ignore'
    case 100:
      return ctrl ? 'ctrl-d' : 'ignore'
    case 106:
      return ctrl ? 'newline' : 'ignore'
    case 108:
      return ctrl ? 'ctrl-l' : 'ignore'
    default:
      return 'ignore'
  }
}

/** 未启用协议时，部分终端仍会发送的 Shift+Enter 兼容序列。 */
export function isNewlineSequence(sequence: string | undefined): boolean {
  return sequence === '\x1b[13;2~' || sequence === '\x1b[27;2;13~'
}
