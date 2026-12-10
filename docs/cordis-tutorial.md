# Cordis 教程：构建较高并发、持续获取网络信息的 Agent

本教程从一个空 `Context` 开始，为 agent 增加两条网络信息获取路径：

- 模型主动调用 `fetch_many`，一次抓取多个 URL；
- 后台插件按固定间隔搜索主题，并发抓取结果，并持续发布事件。

两条路径共用一个 `FetchPool`，因此并发上限、取消和错误处理只实现一次。最终结构是三个子插件加一行配置。

> 本文的 Cordis 指底层插件框架；示例按本仓库 `@coridis/core`、`@coridis/web` 的接口编写。`ctx.web` 已有 DuckDuckGo 搜索与 HTTP 抓取 provider，示例可以接入。

## 1. 最小插件

```ts
import { Context } from 'cordis'

const ctx = new Context()
ctx.plugin({
  name: 'hello',
  apply(ctx) {
    console.log('hello from cordis')
  },
})
```

`Context` 是 service 与事件的共享容器，插件是向容器添加能力的最小单位。`ctx.plugin()` 返回一个 fiber，它既是加载句柄，也是所有权边界：插件通过 `ctx.effect()`、`ctx.on()` 建立的东西，都会随这个 fiber 卸载。

## 2. Service：把并发抓取封成能力

```ts
import { Context, Service } from 'cordis'
import type { WebFetchResult } from '@coridis/web'

declare module 'cordis' {
  interface Context {
    fetchPool: FetchPool
  }
}

export class FetchPool extends Service {
  static inject = ['web']

  constructor(ctx: Context) {
    super(ctx, 'fetchPool')
  }

  async fetchAll(
    urls: readonly string[],
    { signal, limit = 6 }: { signal: AbortSignal; limit?: number },
  ): Promise<readonly WebFetchResult[]> {
    const results: WebFetchResult[] = []
    let next = 0

    const worker = async () => {
      while (next < urls.length) {
        const url = urls[next++]!
        try {
          results.push(await this.ctx.web.fetch({ url, signal }))
        } catch (error) {
          if (!signal.aborted) this.ctx.logger.warn(error)
        }
      }
    }

    const workers = Math.min(Math.max(limit, 1), urls.length)
    await Promise.all(Array.from({ length: workers }, () => worker()))
    return results
  }
}
```

`Service` 构造时用 `super(ctx, 'fetchPool')` 认领 `ctx.fetchPool`，`declare module` 只是补上类型。`static inject = ['web']` 让 Cordis 等 `ctx.web` 就绪后再构造这个 Service，而不是依赖调用方的加载顺序。

并发上限是 worker 数量，不是 URL 数量：每个 worker 循环领取下一个 URL，队列再长也只有 `limit` 个请求在途。单个 URL 失败只记录并跳过，不会取消整批；`signal` 一路传给 provider，卸载时可以中止在途请求。

## 3. 持续轮询：inject、effect 与事件

```ts
import type { Plugin } from 'cordis'
import type { WebFetchResult } from '@coridis/web'

declare module 'cordis' {
  interface Events {
    'research/result'(result: WebFetchResult): void
  }
}

interface ScannerConfig {
  query: string
  intervalMs: number
  concurrency: number
}

export const Scanner: Plugin.Object<ScannerConfig> = {
  name: 'research-scanner',
  inject: ['web', 'fetchPool'],
  apply(ctx, config) {
    ctx.effect(() => {
      const ac = new AbortController()
      let timer: NodeJS.Timeout | undefined

      const tick = async () => {
        try {
          const { sources } = await ctx.web.search({
            query: config.query,
            signal: ac.signal,
          })
          const results = await ctx.fetchPool.fetchAll(
            sources.map((source) => source.url),
            { signal: ac.signal, limit: config.concurrency },
          )
          for (const result of results) ctx.emit('research/result', result)
        } catch (error) {
          if (!ac.signal.aborted) ctx.logger.warn(error)
        } finally {
          if (!ac.signal.aborted) timer = setTimeout(tick, config.intervalMs)
        }
      }

      void tick()

      return () => {
        if (timer) clearTimeout(timer)
        ac.abort()
      }
    })
  },
}
```

`inject` 让 Scanner 等 `web` 和 `fetchPool` 就绪；即使 `fetchPool` 由同组的另一个插件提供，也不需要手动排序。

`setTimeout` 在上一次 tick 完成后才安排下一次，所以慢请求不会叠出第二份并发；这比固定频率的 `setInterval` 更适合网络任务。`ctx.effect` 返回的清理函数负责停表并 abort；tick 的 `finally` 看到 aborted 后不再安排下一次。

事件类型来自 `Events` 合并，消费者只依赖契约：

```ts
ctx.on('research/result', (result) => {
  console.log('new page:', result.url)
})
```

监听器随注册它的 fiber 卸载，不需要手动 `off`。它可以把结果写入检索索引、数据库或会话，而 Scanner 不需要知道这些下游。

## 4. 注册成 Agent 工具

```ts
import type { Plugin } from 'cordis'
import type {} from '@coridis/core'
import { withUntrustedNotice } from '@coridis/web'

export const FetchManyTool: Plugin.Object<{ limit: number }> = {
  name: 'fetch-many-tool',
  inject: ['tools', 'fetchPool'],
  apply(ctx, config) {
    ctx.effect(() =>
      ctx.tools.register({
        name: 'fetch_many',
        description: withUntrustedNotice(
          'Fetch multiple absolute URLs concurrently and return their text.',
        ),
        parameters: {
          type: 'object',
          properties: {
            urls: {
              type: 'array',
              items: { type: 'string' },
              description: 'Absolute http(s) URLs.',
            },
          },
          required: ['urls'],
          additionalProperties: false,
        },
        async execute(toolCtx, args) {
          const { urls } = args as { urls: string[] }
          const results = await ctx.fetchPool.fetchAll(urls, {
            signal: toolCtx.signal,
            limit: config.limit,
          })
          return withUntrustedNotice(
            results.map((result) => `## ${result.url}\n\n${result.text}`).join('\n\n'),
          )
        },
        output: {
          render(value) {
            return String(value)
          },
        },
      }),
    )
  },
}
```

`inject: ['tools', 'fetchPool']` 保证注册表与抓取能力都已就绪。注册放在 `ctx.effect()` 里：工具 schema 会进入下一次 prompt 装配，插件卸载时工具也从注册表消失。

`toolCtx.signal` 来自当前 turn，用户中止时所有在途抓取一起取消。`withUntrustedNotice` 同时包住工具描述和返回内容，提示模型网页是不可信输入。执行仍然经过 `ctx.tools.execute()`，所以 `tools/pre-execute` / `tools/post-execute` 上的权限、截断、审计策略不需要改这个插件。

## 5. 组合与配置

```ts
import type { Context } from 'cordis'
import { FetchPool } from './fetch-pool.ts'
import { Scanner } from './scanner.ts'
import { FetchManyTool } from './fetch-many-tool.ts'

export const name = 'research'

export interface Config {
  query: string
  intervalMs: number
  concurrency: number
}

export function apply(ctx: Context, config: Config) {
  ctx.plugin(FetchPool)
  ctx.plugin(Scanner, config)
  ctx.plugin(FetchManyTool, { limit: config.concurrency })
}
```

group plugin 只做组合；子插件仍然只通过 `ctx` key 取能力，不 import 彼此的实现。在 `agent.cordis.yml` 中增加一行就启用，删除一行就移除：

```yaml
- name: '@coridis/core'
- name: '@coridis/llm'
  config: { provider: deepseek, model: deepseek-chat }
- name: '@coridis/web'
  config: { search: true, fetch: true, maxResults: 10 }
- name: './src/research.ts'
  config: { query: 'Cordis agent', intervalMs: 30000, concurrency: 6 }
```

`Scanner` 和工具通过 `inject` 等待依赖，配置行顺序不是调度契约；但 `@coridis/web` 必须存在，否则 `FetchPool` 不会激活。`concurrency: 6` 只是示例，实际值要按目标站点的限流和内存调整。

## 6. 卸载

```ts
import { Context } from 'cordis'
import * as Research from './src/research.ts'

const ctx = new Context()
const fiber = ctx.plugin(Research, {
  query: 'Cordis agent',
  intervalMs: 30_000,
  concurrency: 6,
})

await fiber.dispose()
```

`dispose()` 是异步的，会等待清理完成。整棵插件子树按依赖关系卸载：定时器停止、在途请求被 abort、工具从注册表移除、事件监听器撤销。长时间运行的采集能力必须建立在这条性质上，而不是散落的 `clearInterval` 和 `removeListener`。

## 7. 为什么这个结构适合 Agent

- **并发只有一个边界。** 主动工具和后台扫描都走 `FetchPool`，调参、限流和取消策略不会分叉。
- **持续任务只有一个 owner。** Scanner 的定时器、AbortController 和生命周期在同一个 `ctx.effect` 里。
- **采集与消费解耦。** Scanner 只发 `research/result`；索引、入库、提示词注入都是独立监听器，可以分别替换。
- **provider 可替换。** 换搜索或抓取实现只需替换 `ctx.web` 的 provider，Scanner 和工具不 import 具体实现。
- **模型能力可回滚。** 工具是插件效果，卸载即从 schema 中消失，不会留下幽灵工具。

后台结果要进入模型上下文，可以在 `research/result` 监听器里写入自己的索引或会话，再在 prompt 装配时读取；如果只需要按需抓取，让模型调用 `fetch_many` 即可。

## 边界与下一步

本例只演示结构，不包含 URL 去重、持久化、指数退避、`ETag` / `Last-Modified` 条件请求和按域名限流。真实采集需要把这些策略加到 `FetchPool` 或 `ctx.web` provider，而不是加到 agent loop。

仓库现有的 `ctx.web` 已实现 `search()` 和 `fetch()`；示例可以直接替换为真实 provider，但去重、退避与限流仍需自行补上。
