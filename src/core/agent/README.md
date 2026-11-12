# DSH Agent 模块参考副本

本目录复制自 DeepSeek Harness `packages/core/agent`，共 6 个文件。内容未改写，仍引用 `@deepseek-ai/*` 包；这些包当前未安装，目录也未接入本仓库构建。

## 一、内部文件依赖图

![内部文件依赖图](./agent-dependencies.svg)

图例：箭头由依赖方指向被依赖方；实线为值导入或未标记 `type` 的重导出，虚线为类型依赖（`import type` / `export type`）。重导出只表示调用方可以从 `index.ts` 取用接口，不代表 `index.ts` 调用了这些模块。

## 二、内部文件表

| 文件 | 职责 | 依赖（目录内） | 被目录内文件依赖 |
|---|---|---|---|
| `index.ts` | 入口 / barrel：汇总并重导出全部模块 | 其余 5 个文件 | — |
| `model-selection.ts` | 模型选择：`AgentModel`、选择投影 | `runtime-types.ts`、`types.ts` | `index.ts` |
| `dispatch.ts` | Agent 事件分发：`agentEvents`、`agentCarrier` | `types.ts` | `index.ts` |
| `projection.ts` | 回合边界投影定义 | `types.ts` | `index.ts` |
| `runtime-types.ts` | 运行时选项与事件类型 | `types.ts` | `index.ts`、`model-selection.ts` |
| `types.ts` | 公共类型根 | — | `index.ts`、`model-selection.ts`、`dispatch.ts`、`projection.ts`、`runtime-types.ts` |

依赖严格单向，无循环。`model-selection.ts` 是唯一依赖 `runtime-types.ts` 的模块。

## 三、对外依赖列表

### `@deepseek-ai/*`（均未安装）

| 包 | 导入符号 | 使用文件 | 性质 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Events`、`Fiber`、`FiberState`、`getTraceable`、`Service`、`symbols` | index、dispatch、model-selection、runtime-types | 运行时 |
| `@deepseek-ai/dsh-session` | `Session`、`SessionEvent`、`SessionId`、`SessionLogOffset`、`SessionSeq`、`UserMessage`、`TurnEndReason`、`AgentCancelCause`、`EpochHeader` | index、model-selection、runtime-types | 类型 |
| `@deepseek-ai/dsh-session/types` | `SessionId`、`SessionSeq`、`OptionalSessionSeq` | types、projection | 类型 |
| `@deepseek-ai/dsh-session-projection` | `ProjectionHandle`、`ProjectionDefinition` | index、model-selection、projection | 类型 |
| `@deepseek-ai/dsh-llm` | `boundContextSummary`、`createUserMessage`、`ContextFormed`、`LlmAttemptId`、`LlmCallConfig`、`LlmFailure`、`MessageId`、`ReasoningEffortId`、`ResolvedRetryPolicy`、`StreamChunk` | model-selection、runtime-types | 部分运行时 |
| `@deepseek-ai/dsh-llm/types` | `UserMessage` | types | 类型 |
| `@deepseek-ai/dsh-llm/brand` | `ReasoningEffortId` | types、model-selection | 运行时（model-selection） |
| `@deepseek-ai/dsh-scope` | `Scoped`、`scopeTarget` | index、dispatch、runtime-types | 运行时 |
| `@deepseek-ai/dsh-system-prompt` | `AssembleContext`；`declare module` 扩展（`agent`、`modelSelection`） | dispatch、runtime-types | 类型 + 模块增强 |
| `@deepseek-ai/dsh-brand` | `brandNumber` | projection | 运行时 |
| `@deepseek-ai/dsh-typert-protocol` | `TypertContext`、`TypertLookup` | types | 类型 |
| `@deepseek-ai/dsh-util-values` | `JsonValue` | types | 类型 |

### 第三方与 Node 内置

| 包 | 导入符号 | 使用文件 |
|---|---|---|
| `zod` | `z` / `zod` | model-selection、projection |
| `node:async_hooks` | `AsyncLocalStorage` | index |
| `node:util/types` | `isPromise` | index |

## 结论

- 对目录外而言，`types.ts` 是唯一的类型根。
- 参与运行时（非 `import type`）的外部依赖只有：`@deepseek-ai/cordis`、`@deepseek-ai/dsh-llm`（`boundContextSummary`、`createUserMessage`）、`@deepseek-ai/dsh-llm/brand`、`@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-brand`、`zod`。
- 其余均为类型依赖或模块增强。
- 所有外部边在当前仓库均不可解析，待替换为本仓库的 `cordis` 与 `@coridis/*` 接口后再接入构建。
