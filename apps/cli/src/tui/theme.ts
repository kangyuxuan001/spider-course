/** TUI 的 SGR token；颜色只是增强，禁用时全部退化为原文。 */

export interface Theme {
  readonly accent: (text: string) => string
  readonly success: (text: string) => string
  readonly danger: (text: string) => string
  readonly warning: (text: string) => string
  readonly dim: (text: string) => string
}

const identity = (text: string): string => text

export function createTheme(enabled: boolean): Theme {
  if (!enabled) {
    return { accent: identity, success: identity, danger: identity, warning: identity, dim: identity }
  }
  const paint = (code: number) => (text: string): string => `\x1b[${code}m${text}\x1b[0m`
  return {
    accent: paint(36),
    success: paint(32),
    danger: paint(31),
    warning: paint(33),
    dim: paint(2),
  }
}

export function colorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NO_COLOR === undefined && env.TERM !== 'dumb'
}
