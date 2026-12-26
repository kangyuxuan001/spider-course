# Coridis Architecture

本文是 `packages/` 的架构约定。它借用 DeepSeek Harness 的分层方式，但按领域合并成 4 个包，范围缩小到最小 agent。

## Cordis

[Cordis](https://github.com/cordiverse/cordis) 是底层插件框架：插件向共享 context 贡献 service、类型化事件和可回滚效果。

- **插件**可以是带 `name` / `inject` / `Config` / `apply(ctx)` 的函数对象，也可以是继承 `Service` 的类。
- **context 是 service 仓库**：`ctx.tools`、`ctx.llm` 等 key 由 service 认领，其他插件按 key 查找，而不是 import 具体实现。
- **`inject` 声明依赖**：插件等所需 service 就绪后再激活，加载顺序由依赖表达。
- **类型化事件**：通过 `declare module 'cordis' { interface Events { ... } }` 合并事件表；按语义选择 `emit`、`waterfall`、`parallel`、`serial`、`bail`。
- **注册即效果**：prompt section、工具 schema、provider、监听器都通过 `ctx.effect()` / `ctx.on()` 安装，卸载时自动撤销。

从空 Context 到持续采集 agent 的分步示例见 [cordis-tutorial.md](cordis-tutorial.md)。

## 组合

没有 profile，也没有 bundle patch。根组合是仓库根的普通 Cordis 配置：

```yaml
plugins:
  - id: core
    name: '@coridis/core'
    config: { personaPrefix: '...', maxStepsPerTurn: 32 }
  - id: llm
    name: '@coridis/llm'
    config:
      provider: deepseek
      model: deepseek-chat
      providers:
        deepseek: { apiKeyEnv: DEEPSEEK_API_KEY, baseUrl: https://api.deepseek.com }
        anthropic: { apiKeyEnv: ANTHROPIC_API_KEY, baseUrl: https://api.anthropic.com }
  - id: preset
    name: '@coridis/preset'
    config: { path: agent.cordis.yml }
model:
  entry: llm
```

`apps/cli` 把它交给 `@cordisjs/plugin-loader`。每一行直接对应一个包的 group plugin；`--config` 指向另一份文件即可换根组合。插件说明符只出现在配置里，app 不 import 具体插件；以 `.` 开头的说明符按配置文件目录解析。

Agent 能力由同一文件的 `presets` 段声明。每个 preset 的 `plugins` 也是普通 Cordis 插件行；`@coridis/preset` 为它创建隔离 realm，挂载独立的 `SystemPrompt` 与 `ToolsService`，再加载子插件。Agent 创建时绑定 preset，`agent.systemPrompt` / `agent.tools` 只包含该组合；根 context 的同名服务只作为无 preset 时的回退。

每个 group plugin（`src/index.ts`）只做两件事：用 `ctx.plugin()` 挂载本包内的 seam / provider / consumer，把 group 配置分发下去。

## 包与角色

| Package | 文件 | 角色 | 对外 |
|---|---|---|---|
| `@coridis/core` | `session.ts` | Definition + 内存 store | `ctx.sessions` |
| | `system-prompt.ts` | Definition + 默认装配 | `ctx.systemPrompt` |
| | `tools.ts` | Definition + 注册表 | `ctx.tools` |
| | `agent.ts` | Definition + 注册表 | `ctx.agents` |
| | `agent-loop.ts` | 默认循环 | `ctx.agentLoop` |
| `@coridis/llm` | `types.ts` | 词汇 | — |
| | `index.ts` | Service Definition | `ctx.llm` |
| | `deepseek.ts` | Provider | — |
| `@coridis/fs` | `filesystem.ts` | Service Definition | `ctx.fs` |
| | `local.ts` | Provider | — |
| | `read.ts` | Consumer（工具） | — |
| `@coridis/web` | `types.ts` | 词汇与 `WebError` | — |
| | `web.ts` | Service Definition | `ctx.web` |
| | `search-routing.ts` | 搜索 provider 的自适应排序 | — |
| | `http-fetch.ts` | Provider | — |
| | `fetch-deepseek.ts` | Provider | — |
| | `fetch-firecrawl.ts` | Provider | — |
| | `search-deepseek.ts` | Provider | — |
| | `search-tavily.ts` | Provider | — |
| | `search-sogou.ts` | Provider | — |
| | `search-duckduckgo.ts` | Provider | — |
| | `tools.ts` | Consumer（工具） | — |
| `@coridis/preset` | `index.ts` | 声明式 preset 注册表 + 隔离挂载 | `ctx.presets` |

seam 的价值在于 provider 替换：把 `ctx.fs` 换成远程沙箱实现，`read` 工具和 agent loop 不需要任何改动。判断一个领域是否成 seam，看它是否同时有 Definition、Provider、Consumer；只有角色之一不构成 seam。

## 事件

| 事件 | 模式 | 含义 |
|---|---|---|
| `session/event` | emit | 会话事件已提交，只读 |
| `session/created` | emit | 新会话已创建 |
| `system-prompt/assemble` | waterfall | 围绕一次 prompt 装配，可短路 |
| `system-prompt/change` | emit | prompt provider 变化 |
| `tools/pre-execute` | waterfall | 参数校验后、执行前 |
| `tools/post-execute` | waterfall | 执行后、结果进日志前 |
| `tools/change` | emit | 工具集合变化 |
| `agent/created` / `agent/disposed` | emit | agent 生命周期 |
| `agent/prompt` | waterfall | 每轮开始前改写用户输入 |
| `agent/turn-end` | emit | turn 结束 |
| `llm/stream` | waterfall | 围绕一次模型流式请求 |

归域规则：

- **Session 事件**是可持久化事实，追加到 `SessionEvent` 日志；模型历史只能从日志投影。交互式 CLI 按会话把事件追加到工作区 `.cordis/sessions/<id>.jsonl`，每次启动新建会话，`/resume` 可切换历史；core 的 store 本身仍只在内存中。
- **Agent 事件**携带 live `Agent`，用于观察或拦截进行中的工作。
- **能力事件**（`tools/*`、`llm/stream`）把策略挂到 seam 上，不 import loop。

## Turn flow

**step** 是一次模型请求加它触发的工具调用。**turn** 是零个或多个 step：在首个输入被 claim 前开始，在没有欠账后结束。若 core 配置了 `firstStepTool` 且该工具在本 step 可用，第一个 step 通过 `tool_choice` 强制调用它；后续 step 恢复 `auto`。调用方可通过 `RunOptions.firstStepTool` 覆盖本轮（`null` 表示不强制），并用 `maxSearches` / `maxFetches` 限制工具次数；超预算的调用不执行，返回一条模型可见的 `tool/result`。带 `maxCallsPerTurn` 的工具会在每步系统提示的 `[budget]` 行显示剩余次数；同参重复调用复用本轮缓存结果，不再请求也不消耗预算。系统提示固定包含 persona 与当前日期，再接该 preset 注册的 section。

```text
turn/start
  claim 用户输入
  用 agent 绑定的 preset 组装 system prompt + 本 step 准入的工具 schema
  step/start
  调用 ctx.llm.stream()  -> llm/stream 事件
  assistant/message 落地
  tool/call* -> tools/pre-execute -> execute -> tools/post-execute -> tool/result*
  step/end
  工具欠下一次请求，或新输入到达 -> 下一个 step
turn/end
```

`turn/*`、`step/*`、`user/message`、`assistant/message`、`tool/*` 是持久会话事件；其余是运行时事件。waterfall 监听器不调用 `next()` 即短路。

## 新行为放在哪里

| 目标 | 机制 |
|---|---|
| 增加模型 provider | 在 `@coridis/llm` 加一个 adapter 文件，并注册到 group 的 `providers` 表；配置只改 `provider` / `model` |
| 增加模型可见能力 | 在 `ctx.tools` 注册工具；schema 会进入 prompt 装配 |
| 改变 Agent 能力组合 | 改 `agent.cordis.yml` 的 `presets`，或新增 preset；CLI 用 `--preset` 选择 |
| 增加文件访问或策略 | 替换 `ctx.fs` provider，或监听相关事件 |
| 增加搜索/抓取来源 | 在 `ctx.web` 注册 search / fetch provider |
| 拦截请求、工具或 turn | 使用对应的 `agent/*`、`tools/*`、`llm/stream` 事件 |
| 给模型增加上下文 | 增加 `SessionEvent` 并在消息投影中读取 |
| 改变默认组合 | 改 `agent.cordis.yml` 的 `plugins`，或新增一份配置文件 |

## 实现顺序

每一步都应同时补测试与 README 契约。

1. `@coridis/llm`：一次非流式请求。
2. `core/session.ts` + `core/system-prompt.ts`：消息与 prompt 装配。
3. `core/tools.ts` + `@coridis/fs`：第一个工具 `read`。
4. `@coridis/web`：`web_search`、`web_fetch`。
5. `core/agent.ts` + `core/agent-loop.ts`：step/turn 与工具调用闭环。
6. `apps/cli` + `agent.cordis.yml`：组合并启动一次性任务或交互式聊天。
7. `@coridis/preset` + `agent.cordis.yml` 的 `presets`：声明式 Agent 能力组合与隔离挂载。
8. 权限、压缩、子 agent 等，按独立包加入。

第 1–7 步已实现；第 8 步未开始。
