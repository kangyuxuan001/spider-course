/** `coridis` 命令行参数。 */

export const DEFAULT_CONFIG_PATH = 'cordis.yml'

export interface CliOptions {
  /** 一次性的用户输入；省略时进入交互式 REPL。 */
  readonly prompt?: string
  /** 覆盖配置里 `@coridis/llm` 的 `model`。 */
  readonly model?: string
  /** Cordis 配置路径；默认仓库根的 `cordis.yml`。 */
  readonly configPath: string
  /** 打印组合后的插件行后退出。 */
  readonly dumpConfig: boolean
}

/** 解析 argv（不含 node 与脚本路径）。 */
export function parseArgs(_argv: readonly string[]): CliOptions {
  throw new Error('@coridis/cli: parseArgs() is not implemented')
}
