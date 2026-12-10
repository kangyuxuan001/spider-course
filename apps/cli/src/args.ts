/** `dsh` 命令行参数。 */

export const DEFAULT_CONFIG_PATH = 'agent.cordis.yml'

/** 用法错误；由入口映射为退出码 2。 */
export class UsageError extends Error {}

/** Harness Bench 每道题传入的模型端点与临时凭据。 */
export interface BenchEndpoint {
  readonly baseUrl: string
  readonly key: string
}

interface CommonOptions {
  /** Cordis 配置路径；默认仓库根的 `agent.cordis.yml`。 */
  readonly configPath: string
  /** 覆盖配置里 `model` 绑定指向的模型。 */
  readonly model?: string
  /** 选择 agent preset；缺省用配置里的 default。 */
  readonly preset?: string
  /** prompt 模式附加的图片路径。 */
  readonly images: readonly string[]
  /** 打印组合后的插件行后退出。 */
  readonly dumpConfig: boolean
  /** 每轮强制先搜索，适合查实时资料。 */
  readonly fresh?: boolean
  /** 出现 `--baseurl` 与 `--key` 时进入 Harness Bench 模式。 */
  readonly bench?: BenchEndpoint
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
  let baseUrl: string | undefined
  let key: string | undefined
  const images: string[] = []
  let dumpConfig = false
  let fresh = false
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
    } else if (arg === '--image') {
      const value = argv[++index]
      if (!value) throw new UsageError('--image requires a path')
      images.push(value)
    } else if (arg.startsWith('--image=')) {
      images.push(arg.slice('--image='.length))
    } else if (arg === '--dump-config') {
      dumpConfig = true
    } else if (arg === '--fresh') {
      fresh = true
    } else if (arg === '--baseurl') {
      const value = argv[++index]
      if (!value) throw new UsageError('--baseurl requires a URL')
      baseUrl = value
    } else if (arg.startsWith('--baseurl=')) {
      baseUrl = arg.slice('--baseurl='.length)
    } else if (arg === '--key') {
      const value = argv[++index]
      if (!value) throw new UsageError('--key requires a credential')
      key = value
    } else if (arg.startsWith('--key=')) {
      key = arg.slice('--key='.length)
    } else if (arg.startsWith('-')) {
      throw new UsageError(`unknown option: ${arg}`)
    } else {
      throw new UsageError(`未知命令 "${arg}"；一次性任务请用 dsh prompt "${arg}"`)
    }
  }

  if (baseUrl !== undefined && !baseUrl) throw new UsageError('--baseurl requires a URL')
  if (key !== undefined && !key) throw new UsageError('--key requires a credential')
  if ((baseUrl === undefined) !== (key === undefined)) {
    throw new UsageError('--baseurl 与 --key 必须同时提供')
  }
  const bench = baseUrl !== undefined && key !== undefined ? { baseUrl, key } : undefined

  const common = {
    ...(model ? { model } : {}),
    ...(preset ? { preset } : {}),
    ...(bench ? { bench } : {}),
    ...(fresh ? { fresh } : {}),
    configPath,
    images,
    dumpConfig,
  }

  if (index >= argv.length) {
    if (bench) throw new UsageError('--baseurl/--key 只能与 prompt 子命令一起使用')
    if (images.length) throw new UsageError('--image 只能与 prompt 一起使用；交互模式请用 /image')
    return { mode: 'chat', ...common }
  }

  const prompt = argv.slice(index + 1).join(' ')
  if (!prompt) throw new UsageError('prompt 缺少任务文本；用法：dsh prompt "…"')
  return { mode: 'prompt', prompt, ...common }
}
