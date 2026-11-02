/**
 * `coridis` 启动入口的库形态；`bin.ts` 只负责把 argv 交给 `main()`。
 *
 * @module @coridis/cli
 */

import type { CliOptions } from './args.ts'
import { parseArgs } from './args.ts'
import { boot } from './boot.ts'
import { dumpConfig } from './dump-config.ts'

export * from './args.ts'
export * from './boot.ts'
export * from './dump-config.ts'

export async function main(argv: readonly string[]): Promise<void> {
  const options: CliOptions = parseArgs(argv)
  if (options.dumpConfig) {
    dumpConfig(options)
    return
  }
  await boot(options)
}
