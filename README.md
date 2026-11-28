# Coridis

一个基于 [Cordis](https://github.com/cordiverse/cordis) 的最小 agent harness，架构风格对齐 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)，但按其领域合并成了 5 个包。

> **状态：M0 可运行。** 对话循环、`read` / `web_search` / `web_fetch` 工具、声明式 preset 与命令行聊天界面已接通；交互会话按会话保存到工作区的 `.cordis/sessions/`，可新开与切换。尚无权限与压缩，后续范围见 [docs/architecture.md](docs/architecture.md#实现顺序)。
>
> 产品目标与首期范围见 [docs/product-requirements.md](docs/product-requirements.md)。

## 目标

最小可用 agent：一个模型对话循环，加上三个模型可见工具。

| 工具 | 能力 seam | 默认 provider | 所在包 |
|---|---|---|---|
| `read` | `ctx.fs` | 本地文件系统 | `@coridis/fs` |
| `web_search` | `ctx.web` | DeepSeek / Tavily Search（有 key 时）；搜狗 / DuckDuckGo 回退；自适应排序 | `@coridis/web` |
| `web_fetch` | `ctx.web` | DeepSeek Fetch（有 key 时）；HTTP 抓取回退 | `@coridis/web` |

## 设计原则

- **Everything is a plugin.** 模型适配器、工具注册表、会话日志、agent loop 本身都是 Cordis 插件，没有需要打补丁的特权内核。
- **一个包一个领域，seam 三角色用文件区分.** Service Definition、Provider、Consumer 不合成一个文件；同领域可以同包，但 consumer 只通过 `ctx` key 使用能力，不 import 同包的 provider 实现。
- **组合是普通 Cordis 配置，Agent 能力由 preset 声明.** 根组合在 `cordis.yml`；每个 preset 在 [presets.yml](presets.yml) 里列自己的插件行，由 `@coridis/preset` 在隔离 realm 中挂载。没有 profile 或 bundle patch，`--preset` 只选择组合。
- **事件是扩展点.** 会话事件是可持久化事实；`agent/*`、`tools/*`、`llm/stream` 是运行时拦截点；waterfall 监听器必须调用 `next()` 才会继续委派。
- **注册即效果.** 所有注册通过 `ctx.effect()` / `ctx.on()` 安装，插件卸载时自动回滚。
- **Model-visible means logged.** 模型能看到的输入必须能从会话日志重建。

## 目录

```text
.
├── apps/
│   └── cli/                  # dsh / coridis 可执行入口
├── dsh                         # 可直接执行的启动脚本
├── docs/
│   ├── architecture.md        # 架构总览
│   ├── cordis-tutorial.md     # Cordis 案例教程
│   ├── preset.md              # preset 插件管理设计
│   ├── product-requirements.md # 产品需求
│   ├── tui-style.md           # 命令行聊天与 TUI 设计
│   ├── web-search-design.md   # DeepSeek 搜索 provider 设计
│   └── web-search-routing.md  # Tavily provider 与自适应路由设计
├── packages/
│   ├── core/                 # 会话 / prompt / 工具 / agent / loop
│   │   └── src/
│   │       ├── session.ts
│   │       ├── system-prompt.ts
│   │       ├── tools.ts
│   │       ├── agent.ts
│   │       ├── agent-loop.ts
│   │       └── index.ts      # group plugin
│   ├── llm/                  # LLM seam + DeepSeek provider
│   ├── fs/                   # fs seam + 本地 provider + read 工具
│   ├── web/                  # web seam + fetch/search provider + web 工具
│   └── preset/               # 声明式 preset 注册表与隔离挂载
├── presets.yml               # Agent 能力组合
├── tests/                    # 跨包契约测试
├── .env.example              # 环境变量模板（复制为 .env）
├── .node-version             # 项目内 Node 版本
├── .npmrc                    # npm peer 解析兼容
└── cordis.yml                # 默认组合
```

## 包地图

| Package | 文件 | `ctx` key |
|---|---|---|
| `@coridis/core` | `session.ts` | `ctx.sessions` |
| | `system-prompt.ts` | `ctx.systemPrompt` |
| | `tools.ts` | `ctx.tools` |
| | `agent.ts` | `ctx.agents` |
| | `agent-loop.ts` | `ctx.agentLoop` |
| `@coridis/llm` | `types.ts` / `index.ts` | `ctx.llm` |
| | `deepseek.ts` | provider `deepseek` |
| `@coridis/fs` | `filesystem.ts` | `ctx.fs` |
| | `local.ts` | provider |
| | `read.ts` | 工具 `read` |
| `@coridis/web` | `web.ts` | `ctx.web` |
| | `http-fetch.ts` / `fetch-deepseek.ts` / `search-deepseek.ts` / `search-tavily.ts` / `search-sogou.ts` / `search-duckduckgo.ts` | provider |
| | `search-routing.ts` | 搜索顺序的运行时评分 |
| | `tools.ts` | 工具 `web_search` / `web_fetch` |
| `@coridis/preset` | `index.ts` | `ctx.presets` |

## 安装

要求 Node.js >= 24.9.0、pnpm 11.28.5。克隆后执行：

```sh
git clone https://github.com/kangyuxuan001/spider-course.git
cd spider-course
corepack enable                     # 按 packageManager 启用 pnpm；失败时用 npm i -g pnpm@11.28.5
pnpm bootstrap                      # pnpm install && pnpm build
cp .env.example .env                # 填入自己的 DEEPSEEK_API_KEY
pnpm dsh prompt "总结 https://example.com 的内容"
```

`pnpm bootstrap` 会同时安装依赖并构建；`pnpm dsh` 通过 loader 按 package exports 加载 `lib/`，所以改源码后需要重新 `pnpm build`。`coridis` 保留为兼容别名，两个命令等价。

不想装 Node/pnpm 到系统时，可以改用项目内工具链：

```sh
bash scripts/setup-local.sh
export PATH="$PWD/.local/bin:$PATH"
pnpm bootstrap
dsh
```

`setup-local.sh` 会在 `.local/bin/` 中建立 `dsh` 软链接；把该目录加入 `PATH` 后可直接运行裸命令 `dsh`。

## 常用命令

```sh
./dsh                           # 交互式聊天，需要 TTY
pnpm dsh                        # 同上
pnpm dsh prompt "总结…"         # 一次性任务，stdout 只输出回答
pnpm dsh --preset minimal       # 选择 presets.yml 中的组合
pnpm test                       # vitest
pnpm lint                       # oxlint
pnpm typecheck                  # 只做类型检查
pnpm clean                      # 删除构建产物
```

`pnpm dsh` 用 `tsx` 直接运行 `apps/cli/src/bin.ts`，但配置里的 `@coridis/*` 由 `@cordisjs/plugin-loader` 按包导出解析到 `lib/`，因此修改源码后要先 `pnpm build`。没有 `DEEPSEEK_API_KEY` 时启动会给出明确错误。

交互模式在 TTY 中启动聊天界面，支持 `Enter` 发送、`Shift-Enter` 换行、`Esc` 中断，以及斜杠命令（`/help`、`/new`、`/resume`、`/quit`）。每个会话保存为当前工作区的 `.cordis/sessions/<id>.jsonl`；重新打开会恢复最近一次会话，`/new` 新开，`/resume` 列出并切换（`/clear` 是 `/new` 的别名）。`--config`、`--model`、`--dump-config` 等选项必须放在 `prompt` 之前。裸调用携带位置参数会报用法错误，非 TTY 下的交互调用退出码为 2。完整行为见 [docs/tui-style.md](docs/tui-style.md)。

> 本仓库用 pnpm workspace；`.npmrc` 中的 `legacy-peer-deps=true` 只为兼容 npm 解析 vitest 的 optional peer，不影响 pnpm。

## 非目标（当前阶段）

Web UI、桌面端、ACP/SDK 服务端、MCP、子 agent、上下文压缩、会话命名/搜索/删除、权限审批。它们各自以独立包的形式加入，而不是塞进现有包。

## 与 DeepSeek Harness 的关系

两者共享 Cordis 范式、seam 划分与事件优先的设计，但本仓库是独立实现：

- 包作用域为 `@coridis/*`，只依赖 npm 上的 `cordis`、`schemastery` 和 `@cordisjs/*` 插件。
- 不直接复用 dsh 源码，也不依赖 `@deepseek-ai/dsh-*`；仓库不包含上游源码副本，只在文档中记录参考的上游提交（[fcc0ad4](https://github.com/deepseek-ai/deepseek-harness/commit/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159)）。
- 为了小，按领域合并为 5 个包；dsh 的 preset 机制简化为 `presets.yml` + `@coridis/preset`，保留声明式组合、默认选择、隔离挂载与失败隔离，不做代际与持久化。
