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
export function parseArgs(argv: readonly string[]): CliOptions {
  const prompt: string[] = []
  let configPath = DEFAULT_CONFIG_PATH
  let model: string | undefined
  let dumpConfig = false

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === '--config') {
      const value = argv[++index]
      if (!value) throw new Error('--config requires a path')
      configPath = value
    } else if (arg.startsWith('--config=')) {
      configPath = arg.slice('--config='.length)
    } else if (arg === '--model') {
      const value = argv[++index]
      if (!value) throw new Error('--model requires a model id')
      model = value
    } else if (arg.startsWith('--model=')) {
      model = arg.slice('--model='.length)
    } else if (arg === '--dump-config') {
      dumpConfig = true
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`unknown option: ${arg}`)
    } else {
      prompt.push(arg)
    }
  }

  return {
    ...(prompt.length ? { prompt: prompt.join(' ') } : {}),
    ...(model ? { model } : {}),
    configPath,
    dumpConfig,
  }
}
