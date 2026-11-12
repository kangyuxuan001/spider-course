# Coridis

一个基于 [Cordis](https://github.com/cordiverse/cordis) 的最小 agent harness，架构风格对齐 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)，但按其领域合并成了 4 个包。

> **状态：仅骨架。** 所有 `apply()`、`Service` 方法和 provider 都只有类型契约与 `not implemented` 占位，项目尚不可运行。实现顺序见 [docs/architecture.md](docs/architecture.md#实现顺序)。
>
> 产品目标与首期范围见 [docs/product-requirements.md](docs/product-requirements.md)。

## 目标

最小可用 agent：一个模型对话循环，加上三个模型可见工具。

| 工具 | 能力 seam | 默认 provider | 所在包 |
|---|---|---|---|
| `read` | `ctx.fs` | 本地文件系统 | `@coridis/fs` |
| `web_search` | `ctx.web` | DuckDuckGo HTML 端点 | `@coridis/web` |
| `web_fetch` | `ctx.web` | HTTP 抓取 | `@coridis/web` |

## 设计原则

- **Everything is a plugin.** 模型适配器、工具注册表、会话日志、agent loop 本身都是 Cordis 插件，没有需要打补丁的特权内核。
- **一个包一个领域，seam 三角色用文件区分.** Service Definition、Provider、Consumer 不合成一个文件；同领域可以同包，但 consumer 只通过 `ctx` key 使用能力，不 import 同包的 provider 实现。
- **组合就是一份普通 Cordis 配置.** 没有 profile、bundle patch 或隐式覆盖；默认组合是仓库根的 `cordis.yml`，换组合就换文件。
- **事件是扩展点.** 会话事件是可持久化事实；`agent/*`、`tools/*`、`llm/stream` 是运行时拦截点；waterfall 监听器必须调用 `next()` 才会继续委派。
- **注册即效果.** 所有注册通过 `ctx.effect()` / `ctx.on()` 安装，插件卸载时自动回滚。
- **Model-visible means logged.** 模型能看到的输入必须能从会话日志重建。

## 目录

```text
.
├── apps/
│   └── cli/                  # coridis 可执行入口
├── docs/
│   ├── architecture.md        # 架构总览
│   ├── cordis-tutorial.md     # Cordis 案例教程
│   └── product-requirements.md # 产品需求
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
│   └── web/                  # web seam + fetch/search provider + web 工具
├── src/
│   ├── attachment/           # DSH attachment seam 参考副本（尚未接入构建）
│   └── core/                 # DSH core + llm 参考副本（尚未接入构建）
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
| | `http-fetch.ts` / `search-duckduckgo.ts` | provider |
| | `tools.ts` | 工具 `web_search` / `web_fetch` |

## 快速开始（骨架完成后）

```sh
cp .env.example .env # 填入 DEEPSEEK_API_KEY；coridis 启动时自动读取
npm install          # 依赖装在项目根目录的 node_modules
npm run build        # tsc -b，产出各包的 lib/

npm run coridis -- "总结 https://example.com 的内容"

npm test             # vitest
npm run lint         # oxlint
npm run typecheck    # 只做类型检查
```

`npm run coridis` 直接用 `tsx` 运行 `apps/cli/src/bin.ts`，不依赖先 build。构建后 `npm install` 会生成 `node_modules/.bin/coridis`，也可以直接运行它。

> `.npmrc` 里设置了 `legacy-peer-deps=true`：npm 10.8.x 的 arborist 在解析 vitest 4 的 optional peer 时会崩溃。本仓库的 peer 依赖都同时声明在对应包的 `devDependencies` 中，关闭自动 peer 安装不影响运行。

目前执行上面的命令只会得到 "not implemented" 错误，这是预期状态。

## 非目标（当前阶段）

Web UI、桌面端、ACP/SDK 服务端、MCP、子 agent、上下文压缩、会话持久化到磁盘、权限审批。它们各自以独立包的形式加入，而不是塞进现有包。

## 与 DeepSeek Harness 的关系

两者共享 Cordis 范式、seam 划分与事件优先的设计，但本仓库是独立实现：

- 包作用域为 `@coridis/*`，只依赖 npm 上的 `cordis`、`schemastery` 和 `@cordisjs/*` 插件。
- 不复制 dsh 源码，也不依赖 `@deepseek-ai/dsh-*`。
- 为了小，按领域合并为 4 个包；dsh 的 profile / bundle patch 机制被一份普通 `cordis.yml` 取代。
