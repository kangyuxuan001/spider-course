/** `coridis --dump-config`：打印将要加载的插件行，便于诊断。 */

import type { CliOptions } from './args.ts'

export function dumpConfig(_options: CliOptions): void {
  throw new Error('@coridis/cli: dumpConfig() is not implemented')
}
