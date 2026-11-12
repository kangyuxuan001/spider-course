# DSH LLM 模块参考副本

本目录复制自 DeepSeek Harness `packages/llm/llm`，现保留 11 个文件。已删除上游的 `attribution.ts`：它在目录内外都没有调用方，`index.ts` 中指向它的导出行已一并移除。另删除本地副本的 `api-key.ts`：其唯一使用者 `assertUsableApiKey` 在副本内外也没有调用方，`index.ts` 中的 import、函数与导出已一并移除。`assembler.ts` 与 `assistant-stream.ts` 保留，因为 `src/core/agent-loop/assistant-stream.ts` 通过 `@deepseek-ai/dsh-llm` 使用其中的 `AssistantStreamAccumulator` 与 `BlockAssembler`。其余内容未改写，仍引用 `@deepseek-ai/*` 包；这些包当前未安装，目录也未接入本仓库构建。

## 一、内部文件依赖图

![内部文件依赖图](./llm-dependencies.svg)

图例：箭头由依赖方指向被依赖方；实线为值导入或未标记 `type` 的重导出，虚线为类型依赖（`import type` / `export type`），双箭头表示类型互引。重导出只表示调用方可以从 `index.ts` 取用接口，不代表 `index.ts` 调用了这些模块。

`index.ts` 是唯一入口：它汇总导入并重导出其余 10 个模块，其中 `adapter-failure.ts` 只导入不重导出，目录内没有文件反向依赖它。`types.ts` 与 `message.ts` 仅以类型互相引用，不构成运行时循环；`assistant-stream.ts` 以值导入使用 `assembler.ts`。

## 二、内部文件表

| 文件 | 职责 | 依赖（目录内） | 被目录内文件依赖 |
|---|---|---|---|
| `index.ts` | LLM 服务入口：`LlmRuntime`、适配器注册、流式调用与错误处理，汇总重导出全部模块 | 其余 10 个文件 | — |
| `types.ts` | provider 中立的内容、流式与模型词汇（`ContentBlock`、`StreamChunk`、`FinishReason`、`TokenUsage` 等） | `brand.ts`、`message.ts` | adapter-failure、assembler、assistant-stream、call-config、content、index、message |
| `message.ts` | 消息值类型、身份与不可变构造（`createMessage`、`freezeMessage`、上下文摘要限长） | `brand.ts`、`types.ts` | assembler、content、index、types |
| `brand.ts` | 本包拥有的 branded id 构造器（`MessageId`、`ToolCallId`、`ProviderRequestId`、`LlmAttemptId`、`ReasoningEffortId`） | — | assembler、assistant-stream、call-config、content、index、message、types |
| `error.ts` | `HarnessError` 基类、稳定错误码与错误链工具 | — | adapter-failure、index、retry-policy |
| `content.ts` | 内容块与附件辅助：图片/文件投影、工具 schema/更新/历史、图片 offload 文本 | `brand.ts`、`message.ts`、`types.ts` | index |
| `call-config.ts` | 调用配置（provider、model、reasoning effort、sampling）的比较、冻结与 agent-loop 请求标记 | `brand.ts`、`types.ts` | index |
| `adapter-failure.ts` | 适配器边界抛出值的规范化（`normalizeLlmFailure`） | `error.ts`、`types.ts` | index |
| `retry-policy.ts` | 重试策略 schema 与解析（`BackoffConfig`、`resolveRetryPolicy`） | `error.ts` | index |
| `assembler.ts` | 增量 chunk→message 装配（`BlockAssembler`）：累积内容块、用量与结束原因，并在中断时给出可安全使用的块 | `brand.ts`、`message.ts`、`types.ts` | assistant-stream、index |
| `assistant-stream.ts` | 单次模型尝试流的紧凑记录、展开与查询辅助（`AssistantStreamAccumulator`、`expandAssistantStream` 等） | `assembler.ts`、`brand.ts`、`types.ts` | index |

## 三、对外依赖列表

### `@deepseek-ai/*`（均未安装）

| 包 | 导入符号 | 使用文件 | 性质 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`；`Events` 模块增强 | index、types | 运行时 + 类型 |
| `@deepseek-ai/dsh-typert-protocol` | `Remote`、`RemoteError`、`TypertRemoteService` | index | 运行时 |
| `@deepseek-ai/dsh-util-values` | `assertNever`、`deepFreeze`、`snapshotJsonValue` | assembler、assistant-stream、content、index、message | 运行时 |
| `@deepseek-ai/dsh-brand` | `brandString`、`Branded` | assembler、brand、message、types | 运行时 + 类型 |
| `@deepseek-ai/dsh-attachment` | `AttachmentStore`、`FileAttachmentRef`、`ImageAttachmentRef`、`ImageMediaType`、`RequestImageAttachment`、`ImageRequestTarget` | content、index、types | 类型 |
| `@deepseek-ai/dsh-util-crypto` | `randomUUID` | message | 运行时 |
| `@deepseek-ai/dsh-timeout` | `MAX_TIMER_DELAY_MS` | retry-policy | 运行时 |
| `@deepseek-ai/schemastery` | `z` | retry-policy | 运行时 |
| `@deepseek-ai/dsh-package-manifest` | `LocalizedText` | types | 类型 |

## 结论

- 参与运行时的外部依赖：`@deepseek-ai/cordis`、`@deepseek-ai/dsh-typert-protocol`、`@deepseek-ai/dsh-util-values`、`@deepseek-ai/dsh-brand`、`@deepseek-ai/dsh-util-crypto`、`@deepseek-ai/dsh-timeout`、`@deepseek-ai/schemastery`。
- `types.ts` 与 `message.ts` 的相互引用是类型层面的，不是运行时循环。
- 所有外部边在当前仓库均不可解析，待替换为本仓库的 `cordis` 与 `@coridis/*` 接口后再接入构建。
