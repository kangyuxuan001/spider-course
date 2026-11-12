/** `coridis --dump-config`：打印将要加载的插件行，便于诊断。 */

import type { CliOptions } from './args.ts'
import { loadEntries } from './config.ts'

export function dumpConfig(options: CliOptions): void {
  const entries = loadEntries(options.configPath, options.model)
  console.log(JSON.stringify(entries, null, 2))
}
