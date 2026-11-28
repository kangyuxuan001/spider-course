# Coridis Agent Harness 实验报告

> 课程：__________  
> 姓名：__________  
> 学号：__________  
> 日期：2026-11-19

## 摘要

本实验在 Coridis——一个基于 Cordis 插件框架的最小 agent harness——上完成了三项工作：

1. 构建 `web_search` 工具，接入 DeepSeek / Tavily Search API，并以搜狗、DuckDuckGo 作为免费回退；
2. 阅读 DeepSeek Harness（DSH）的 `agent-preset` / `agent-preset-registry` 源码，在自己的项目中实现声明式 preset 插件管理；
3. 构建命令行 TUI，并实际完成一次由 `web_search` 工具驱动的对话回复。

最终项目包含 5 个包，16 个测试文件、92 个测试用例全部通过，`tsc -b` 与 `oxlint` 通过。

## 1. 实验目的与环境

### 1.1 实验目的

- 理解 agent 中“模型可见工具”的接入方式；
- 理解 DSH 如何用 preset 管理不同 Agent 的插件组合，并把这一机制落地；
- 完成从 TUI 输入、模型决策、工具调用到结果展示的完整闭环。

### 1.2 实验环境

| 项 | 值 |
|---|---|
| Node.js | 24.9.0 |
| pnpm | 11.28.5 |
| 框架 | Cordis 4.0.0-rc.12 |
| 语言 | TypeScript 6 |
| 模型 | DeepSeek `deepseek-chat` |
| 搜索 | DeepSeek Search API；搜狗 / DuckDuckGo HTML 端点 |
| 测试 | Vitest |

## 2. 实验一：构建 websearch tool

### 2.1 设计

`web_search` 不直接绑定某个搜索服务，而是通过 `ctx.web` seam 访问一组 provider。工具层只负责参数校验和结果渲染，provider 负责实际请求：

```text
模型 → web_search(query, limit?)
     → ctx.web.search()
     → 按 searchProviders 顺序尝试
     → deepseek → tavily → sogou → duckduckgo
```

DeepSeek provider 实现位于 `packages/web/src/search-deepseek.ts`，使用原始 Search JSON API：

```text
POST https://api.deepseek.com/v1/tools/search
Authorization: Bearer <DEEPSEEK_API_KEY>
Content-Type: application/json

{"query":"...","count":5,"need_content":false}
```

响应中的 `results[]` 映射为统一的 `WebSearchSource`：

- `title` → 标题；
- `url` → 链接，只接受 `http(s)`；
- `summary` 优先、`snippet` 回退为摘要；
- `content` 不使用，正文交给 `web_fetch`，避免一次搜索把大量正文塞进上下文。

### 2.2 Provider 链与失败切换

provider 链在 `packages/web/src/index.ts` 中显式配置，注册顺序就是尝试顺序：

```yaml
searchProviders:
  - deepseek
  - tavily
  - sogou
  - duckduckgo
deepseek:
  apiKeyEnv: DEEPSEEK_API_KEY
  baseUrl: https://api.deepseek.com
```

运行时的切换规则：

| 情况 | 行为 |
|---|---|
| 缺 key | `available()` 返回 false，跳过，不冷却 |
| 超时、网络错误、解析错误 | 记录失败，冷却 60 秒，换下一个 |
| HTTP 401/402/403/408/429/5xx | 冷却，换下一个 |
| HTTP 400/404/413 | 只换源，不冷却 |
| HTTP 200 + 空结果 | 正常成功，不换源 |
| 调用方取消 | 立即终止整条链，不冷却 |

空链、重复 id、未知 id 会在启动时报错，而不是等到第一次搜索。

### 2.3 真实调用结果

真实加载配置后，三个 provider 均可用：

```text
searchReady: true
providers: deepseek:available, sogou:available, duckduckgo:available
```

一次真实搜索（query: `cordis plugin framework github`，limit 3）返回了 3 条结果，包括 GitHub 仓库与 DeepSeek Harness 的 Cordis vendor 文档。单次调用的费用约为 ¥0.005。

## 3. 实验二：DSH preset 插件管理

### 3.1 DSH 源码中的原理

参考 DeepSeek Harness 提交 `fcc0ad4` 中的 `packages/preset/agent-preset` 与 `packages/preset/agent-preset-registry`，其机制可以概括为：

1. **声明式定义**：`@dsh-agent-preset` 在普通 Cordis YAML 中声明 `id + plugins[]`；一个进程可以声明多个 preset。
2. **注册表与默认值**：`@dsh-agent-preset-registry` 持有 `default`，未显式选择时使用默认 preset。
3. **隔离挂载**：每个定义在启动时创建注册表拥有的 scope 与内存 Loader 树；工具、提示词、技能都注册在该树内。
4. **按 Agent 绑定**：会话记录 preset ID；Agent 只看到自己绑定组合的插件。
5. **失败隔离**：某个 preset 导入或激活失败只禁用该定义的新绑定，已有 Agent 保留原组合，其他 preset 不受影响。
6. **可检查**：`inspectCompositions()` 读取实际挂载的插件；注册表提供 roster。

核心思想是：**preset 不是一份静态配置文件，而是一棵可独立挂载、可被 Agent 选择、失败时彼此隔离的插件树。**

### 3.2 本项目的落地

新增 `@coridis/preset` 包，根组合只加载注册表：

```yaml
# cordis.yml
- name: '@coridis/core'
  config: { personaPrefix: '...', maxStepsPerTurn: 32 }
- name: '@coridis/llm'
  config: { provider: deepseek, model: deepseek-chat }
- name: '@coridis/preset'
  config: { path: presets.yml }
```

preset 定义：

```yaml
# presets.yml
default: standard

presets:
  - id: minimal
    name: 最小
    description: 只读工作区文件
    plugins:
      - name: '@coridis/fs'
        config: { root: ., read: true }

  - id: standard
    name: 标准
    description: 读文件、搜索并抓取网页
    plugins:
      - name: '@coridis/fs'
        config: { root: ., read: true }
      - name: '@coridis/web'
        config:
          search: true
          fetch: true
          searchProviders: [deepseek, tavily, sogou, duckduckgo]
```

挂载时，每个 preset 使用独立的 Cordis realm：

```ts
const scope = this.ctx
  .isolate('tools', Symbol(`${id}:tools`))
  .isolate('systemPrompt', Symbol(`${id}:systemPrompt`))
  .isolate('loader', Symbol(`${id}:loader`))

await scope.plugin(SystemPrompt, { personaPrefix })
await scope.plugin(ToolsService)
await scope.plugin(Loader, { baseUrl })
// 加载 definition.plugins
```

Agent 创建时绑定 preset：

```ts
const binding = ctx.presets.resolve(options.preset)
const agent = { ...binding, session, model, /* ... */ }
```

`AgentLoop` 不再使用全局的 `ctx.tools` / `ctx.systemPrompt`，而是使用 `agent.tools` / `agent.systemPrompt`。因此同一个 loop 可以服务不同 preset 的 Agent。

### 3.3 与 DSH 的对应关系

| DSH | 本仓库 |
|---|---|
| YAML 中的 `@dsh-agent-preset` 行 | `presets.yml` 的 `presets[]` |
| 注册表的 `default` | `presets.yml` 的 `default` |
| 每个 preset 的独立 scope + Loader 树 | `ctx.isolate()` 的 tools/systemPrompt/loader realm + 独立 Loader |
| 会话记录 preset ID | Agent 持有 `preset` 字段（尚未持久化） |
| 激活审计、代际、泄漏检查 | 只检查导入/激活失败并标记 `broken` |
| Web/桌面端选择 | CLI `--preset`；TUI `/clear` 保留当前 preset |

### 3.4 失败隔离验证

测试用一份包含不存在插件的 preset 定义验证：

- `list()` 仍然返回 `broken` preset 及其原因；
- `resolve('broken')` 拒绝选择；
- 同一文件里的 `good` preset 继续可用。

### 3.5 实现中遇到的问题

1. **Cordis isolate label 冲突**：`ctx.isolate(name, label)` 的 label 直接作为隔离服务的 symbol。如果 `tools` 与 `systemPrompt` 使用同一个 label，会报 `service "tools" has been registered`。解决方法是每个服务使用独立 label。
2. **Loader 吞掉导入错误**：子插件 import 失败时，Loader 只写日志并留下没有 fiber 的 entry，不会 reject。需要在 `loader.await()` 后遍历 entries，检查 `fiber` 是否存在、状态是否为 `FAILED`，才能把 preset 标记为 broken。

## 4. 实验三：TUI 中完成一次 websearch 回复

### 4.1 TUI 结构

TUI 位于 `apps/cli/src/tui/`，不进入 `packages/`，也不修改 core 契约：

| 文件 | 职责 |
|---|---|
| `format.ts` | 纯函数：ANSI 清洗、CJK 宽度、折行、截断、参数摘要 |
| `render.ts` | 纯函数：会话事件 → 文本行；输出/输入面板 |
| `keys.ts` | kitty 键盘协议解析（Enter / Shift+Enter / Esc 等） |
| `run.ts` | raw mode、按键、历史、命令、订阅、turn 生命周期、重绘 |
| `theme.ts` | 颜色 token；`NO_COLOR` / `TERM=dumb` 退化 |

数据来源分离：

- 权威转录只来自 `session/event`（`user/message`、`assistant/message`、`tool/call`、`tool/result`）；
- 实时预览来自 `llm/stream` 的 `text-delta`；
- 收到 `assistant/message` 后丢弃 live 块，避免重复。

### 4.2 真实运行

在伪终端中启动 `./dsh`，输入：

```text
你必须先调用 web_search 搜索 DeepSeek 的最新消息，然后用一句话回答你搜到了什么。
```

终端实际输出（已去掉 ANSI 控制序列，保留 TUI 符号）：

```text
› 你必须先调用 web_search 搜索 DeepSeek 的最新消息，然后用一句话回答你搜到了什么。

  ↳ web_search DeepSeek 最新消息
    └ 1. DeepSeek 发布全家桶应用 API | DeepSeek API Docs (+229 行) ✓

• 我搜到的最新消息是：DeepSeek 正式开放了“全家桶”应用 API，把联网搜索、深度
  思考搜索、文件输入、链接阅读、模型安全、OCR、ASR、TTS 等原本 App 内的能力
  开放给开发者，可在 V4.1-Flash 模型上通过参数调用，甚至 1:1 复刻完整的 Dee
  pSeek App，同时公布了按次收费的工具调用定价。
```

其中：

- `↳` 表示一次工具调用，参数摘要为 `DeepSeek 最新消息`；
- `└` 表示工具结果，`✓` 表示成功，`(+229 行)` 表示结果被折叠；
- `•` 表示最终 assistant 回答；
- 状态行显示 `step 2`，说明第二轮模型请求使用了工具结果。

运行命令：

```sh
./dsh
# 输入 prompt 后回车
```

本实验在无图形界面的环境中通过伪终端执行：

```sh
script -qec "./dsh" /tmp/dsh-tui.log
```

若需要提交截图，请在真实终端中运行 `./dsh` 并对上述工具调用与回答截图。

## 5. 测试与质量

| 检查 | 结果 |
|---|---|
| `pnpm build`（`tsc -b`） | 通过 |
| `pnpm test`（Vitest） | 16 个文件、92 个用例全部通过 |
| `pnpm lint`（oxlint） | 通过 |

测试覆盖：

- `cli-args.spec.ts`：`--config` / `--model` / `--preset` 位置与用法错误；
- `preset.spec.ts`：默认 preset、隔离工具、Agent 绑定、未知 preset、broken preset、非法定义文件；
- `web-search-deepseek.spec.ts`：请求形状、`count` 夹取、`summary` 映射、空结果、HTTP 状态、缺 key、链顺序、冷却、取消、配置校验；
- `smoke.spec.ts`：`cordis.yml` 组合、工具 schema、`read` waterfall、不可信提示、会话投影；
- `web.spec.ts` / `web-fetch.spec.ts`：本地 HTTP 服务上的抓取、重定向、截断与搜狗解析；
- `tui-*.spec.ts`：格式化、按键解析、渲染与面板布局。

## 6. 结论与不足

### 6.1 完成情况

| 要求 | 完成情况 |
|---|---|
| 构建 websearch tool | 完成：DeepSeek Search + 搜狗 + DuckDuckGo，含失败切换与冷却 |
| 理解并落地 DSH preset 插件管理 | 完成：声明式定义、默认选择、隔离挂载、Agent 绑定、失败隔离 |
| TUI + 一次 websearch 回复 | 完成：真实运行中调用 `web_search` 并展示结果与回答 |

### 6.2 不足

- preset 选择尚未持久化，退出进程后不保留；
- 没有实现 DSH 的 preset 代际、激活审计与服务泄漏检查；
- TUI 暂不支持在会话中切换 preset（只能启动时 `--preset`，`/clear` 保留当前选择）；
- DeepSeek 搜索结果 URL 可能带 `#1` 片段，当前未清洗；不影响 `web_fetch`；
- 会话持久化按工作区、按会话分文件保存（`.cordis/sessions/`）；尚无会话命名、搜索与删除。

## 附录：复现步骤

```sh
pnpm bootstrap                 # 安装依赖并构建
cp .env.example .env           # 填入 DEEPSEEK_API_KEY
./dsh                          # 交互式聊天，默认 standard preset
./dsh --preset minimal         # 只读文件组合
./dsh --preset minimal prompt "只回复 OK"
pnpm test
```

关键文件：

```text
packages/web/src/search-deepseek.ts   DeepSeek Search provider
packages/web/src/web.ts               provider 选路与冷却
packages/preset/src/index.ts          preset 注册表与隔离挂载
packages/core/src/agent.ts            Agent 绑定 preset
packages/core/src/agent-loop.ts       loop 使用 agent.tools / agent.systemPrompt
presets.yml                           声明式 preset 定义
apps/cli/src/tui/                     TUI
tests/                                92 个测试用例
```
