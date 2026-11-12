# DSH Session 模块参考副本

本目录复制自 DeepSeek Harness `packages/core/session/src`，现保留 9 个文件。已删除上游的 `seq-ranges.ts`：它在目录内外都没有调用方，只被 `index.ts` 重导出；`index.ts` 中指向它的导出行已一并移除。其余内容未改写，仍引用 `@deepseek-ai/*` 包；这些包当前未安装，目录也未接入本仓库构建。

## 一、内部文件依赖图

![内部文件依赖图](./session-dependencies.svg)

图例：箭头由依赖方指向被依赖方；实线为值导入或未标记 `type` 的重导出，虚线为类型依赖（`import type` / `export type`）。重导出只表示调用方可以从 `index.ts` 取用接口，不代表 `index.ts` 调用了这些模块。

`index.ts` 是唯一入口，重导出其余 8 个模块；`types.ts` 是所有事件与标识类型的根。`preparation.ts` 与 `index.ts` 是一对反向边：`index.ts` 以值重导出 `SessionPreparation`，而 `preparation.ts` 只以 `import type` 引用 `Session`，不构成运行时循环。

## 二、内部文件表

| 文件 | 职责 | 依赖（目录内） | 被目录内文件依赖 |
|---|---|---|---|
| `index.ts` | 事件溯源 Session 服务：`Session` 事件日志、`SessionStore` 注册表、创建/恢复/fork/flush、请求头与工具历史派生，汇总重导出 | 其余 8 个文件 | — |
| `types.ts` | 会话词汇与类型根：`SessionId`、`SessionSeq`、`SessionLogOffset`、`SessionEventMap`、`EpochHeader`、`SurfaceOp`、`PluginRecord` | — | fork、index、repair、request-header、surface、tool-history |
| `surface.ts` | 事件日志之上的表面层：`SurfaceManager`、`foldSurface`、`deriveEventMessage`、事件数据与表面元数据校验 | `types.ts`、`known-event-types.ts` | `index.ts` |
| `known-event-types.ts` | 脚本生成的已知事件类型集合 `KNOWN_SESSION_EVENT_TYPES` 与需显式解释的 `MESSAGE_PROJECTION_EVENT_TYPES` | — | `index.ts`、`surface.ts` |
| `repair.ts` | 未完成工具调用恢复：`ToolCallRecovery`、`openTurnClosers`、`interruptedTurnClosers`，为中断与 fork 尾部生成闭合事件 | `types.ts` | `fork.ts`、`index.ts` |
| `fork.ts` | `buildForkSeed`：复制事件前缀、写入继承结束 seed，并补齐 open-tail 闭合事件 | `repair.ts`、`types.ts` | `index.ts` |
| `preparation.ts` | `SessionPreparation`：未发布 Session 的所有权、幂等释放 | `index.ts`（仅类型） | `index.ts` |
| `request-header.ts` | `canonicalHeader`、`headerEquals`、`foldRequestHeader`：从日志重建 `EpochHeader` | `types.ts` | `index.ts` |
| `tool-history.ts` | `ToolHistoryProjection`：按事件顺序折叠请求头与 developer 消息中的工具定义 | `types.ts` | `index.ts` |

## 三、对外依赖列表

### `@deepseek-ai/*`（均未安装）

| 包 | 导入符号 | 使用文件 | 性质 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Service`；`Context` 模块增强 | index | 运行时 + 类型 |
| `@deepseek-ai/dsh-brand` | `brandString`、`brandNumber`、`Branded`、`BrandedNumber` | index、repair、types | 运行时 + 类型 |
| `@deepseek-ai/dsh-util-values` | `assertNever`、`deepFreeze`、`snapshotJsonValue`、`JsonValue` | index、repair、tool-history、types | 运行时 + 类型 |
| `@deepseek-ai/dsh-scope` | `scopeOf`、`scopeTarget`、`Scoped` | index | 运行时 + 类型 |
| `@deepseek-ai/dsh-llm` | `callConfigEquals`、`Message`、`ToolHistory`、`ToolSchema`、`AssistantStreamRecord`、`LlmCallConfig`、`LlmFailure`、`TokenUsage`、消息与流式类型；消息类型重导出 | index、types、surface、repair、request-header、tool-history | 运行时 + 类型 |
| `@deepseek-ai/dsh-typert-protocol` | `TypertLookup`、`TypertResource`；模块增强 | index、types | 类型 + 模块增强 |

### Node 内置

| 包 | 导入符号 | 使用文件 |
|---|---|---|
| `node:path` | `isAbsolute` | index |

## 结论

- 参与运行时的外部依赖：`@deepseek-ai/cordis`、`@deepseek-ai/dsh-brand`、`@deepseek-ai/dsh-util-values`、`@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-llm`（仅 `callConfigEquals`）、`node:path`。
- `@deepseek-ai/dsh-typert-protocol` 只有类型与模块增强；其余 `dsh-llm` 导入均为类型。
- 所有外部边在当前仓库均不可解析，待替换为本仓库的 `cordis` 与 `@coridis/*` 接口后再接入构建。
