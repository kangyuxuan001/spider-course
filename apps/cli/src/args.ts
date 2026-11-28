/** `dsh` 命令行参数。 */

export const DEFAULT_CONFIG_PATH = 'cordis.yml'

/** 用法错误；由入口映射为退出码 2。 */
export class UsageError extends Error {}

interface CommonOptions {
  /** Cordis 配置路径；默认仓库根的 `cordis.yml`。 */
  readonly configPath: string
  /** 覆盖配置里 `@coridis/llm` 的 `model`。 */
  readonly model?: string
  /** 选择 agent preset；缺省用 presets.yml 的 default。 */
  readonly preset?: string
  /** 打印组合后的插件行后退出。 */
  readonly dumpConfig: boolean
}

export interface ChatOptions extends CommonOptions {
  readonly mode: 'chat'
}

export interface PromptOptions extends CommonOptions {
  readonly mode: 'prompt'
  /** 一次性任务文本。 */
  readonly prompt: string
}

export type CliOptions = ChatOptions | PromptOptions

/** 解析 argv（不含 node 与脚本路径）。 */
export function parseArgs(argv: readonly string[]): CliOptions {
  let configPath = DEFAULT_CONFIG_PATH
  let model: string | undefined
  let preset: string | undefined
  let dumpConfig = false
  let index = 0

  for (; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === 'prompt') break
    if (arg === '--config') {
      const value = argv[++index]
      if (!value) throw new UsageError('--config requires a path')
      configPath = value
    } else if (arg.startsWith('--config=')) {
      configPath = arg.slice('--config='.length)
    } else if (arg === '--model') {
      const value = argv[++index]
      if (!value) throw new UsageError('--model requires a model id')
      model = value
    } else if (arg.startsWith('--model=')) {
      model = arg.slice('--model='.length)
    } else if (arg === '--preset') {
      const value = argv[++index]
      if (!value) throw new UsageError('--preset requires an id')
      preset = value
    } else if (arg.startsWith('--preset=')) {
      preset = arg.slice('--preset='.length)
    } else if (arg === '--dump-config') {
      dumpConfig = true
    } else if (arg.startsWith('-')) {
      throw new UsageError(`unknown option: ${arg}`)
    } else {
      throw new UsageError(`未知命令 "${arg}"；一次性任务请用 dsh prompt "${arg}"`)
    }
  }

  const common = {
    ...(model ? { model } : {}),
    ...(preset ? { preset } : {}),
    configPath,
    dumpConfig,
  }

  if (index >= argv.length) return { mode: 'chat', ...common }

  const prompt = argv.slice(index + 1).join(' ')
  if (!prompt) throw new UsageError('prompt 缺少任务文本；用法：dsh prompt "…"')
  return { mode: 'prompt', prompt, ...common }
}
