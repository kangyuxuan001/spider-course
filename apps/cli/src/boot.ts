/** 启动器：加载标准 Cordis 配置并驱动 agent。 */

import type { CliOptions } from './args.ts'

/**
 * 计划：
 * 1. 读取 `options.configPath`（默认 `cordis.yml`），得到有序插件行；
 * 2. 有 `--model` 时只改写 `@coridis/llm` 行的 `config.model`；
 * 3. 创建 root Context，挂载 `@cordisjs/plugin-loader` 并加载这些行；
 * 4. 等待 `ctx.agents` 就绪，用 `ctx.sessions.create()` 建会话并创建 agent；
 * 5. 有 prompt 时 `ctx.agentLoop.run()` 跑一个 turn，否则进入 REPL；
 * 6. 第一次 `SIGINT` 中止当前 turn，第二次退出进程。
 *
 * 这里没有 profile / patch 机制：要改组合就改配置文件，或用 `--config` 指向另一份。
 */
export async function boot(_options: CliOptions): Promise<void> {
  throw new Error('@coridis/cli: boot() is not implemented')
}
