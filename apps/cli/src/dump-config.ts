/** `dsh --dump-config`：打印将要加载的插件行，便于诊断。 */

import type { CliOptions } from './args.ts'
import { loadConfig } from './config.ts'

export function dumpConfig(options: CliOptions): void {
  const { entries } = loadConfig(options.configPath, options.model)
  console.log(JSON.stringify(entries, null, 2))
}
