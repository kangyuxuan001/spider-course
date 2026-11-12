# DSH Core 参考副本

本目录逐文件复制自 DeepSeek Harness `packages/core`，用于对齐核心接口与 Cordis 调用方式。

- 来源：<https://github.com/deepseek-ai/deepseek-harness>
- 提交：`fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`
- 日期：2026-11-04
- 许可：MIT，见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## 模块

| 目录 | 文件数 | 来源 |
|---|---:|---|
| `agent/` | 6 | `packages/core/agent/src/*.ts` |
| `agent-loop/` | 6 | `packages/core/agent-loop/src/*.ts` |
| `llm/` | 11 | `packages/llm/llm/src/*.ts` |
| `session/` | 9 | `packages/core/session/src/*.ts` |
| `scope/` | 2 | `packages/core/scope/src/*.ts` |
| `system-prompt/` | 1 | `packages/core/system-prompt/src/index.ts` |
| `tools/` | 9 | `packages/core/tools/src/*.ts` |

共 44 个 TS 文件。仅保留每个模块 `src/` 下的一层 `.ts` 文件，没有嵌套子目录。上游对应关系见 [UPSTREAM.json](UPSTREAM.json)。`agent/`、`llm/`、`session/` 已删除副本内无消费者的文件，其余内容未改写；删除清单见各目录 README。

## 当前状态

这是参考副本，尚未接入本仓库构建：

- 源码仍引用 `@deepseek-ai/cordis` 和 `@deepseek-ai/dsh-*`，当前仓库没有这些包。
- 本仓库使用 npm 的 `cordis@4.0.0-rc.12`，不是 DSH vendored 的 `@deepseek-ai/cordis`。
- `tsconfig.json` 暂未包含 `src/`，因此不影响现有 `packages/` 构建。

下一步按模块替换为本仓库的 `cordis`、`@coridis/*` 接口后再接入构建。
