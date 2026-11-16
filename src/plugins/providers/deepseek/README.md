# DSH DeepSeek Provider 参考副本

本目录逐文件复制自 DeepSeek Harness `packages/llm/llm-deepseek/src`，用于对齐 DeepSeek 适配器的请求序列化、流式翻译与模型目录设计。

- 来源：<https://github.com/deepseek-ai/deepseek-harness>
- 提交：`fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`
- 日期：2026-11-04
- 许可：MIT，见 [LICENSE](LICENSE)

## 模块

| 文件 | 作用 |
|---|---|
| `index.ts` | 协议库入口：导出配置、适配器、Files API、模型目录与凭据工具 |
| `host.ts` | 绑定 Host 服务，提供 `registerDeepSeekProvider` 与 `createModelListingCache` |
| `adapter.ts` | 一次请求的完整生命周期：解析图片、上传、发流、翻译 |
| `types.ts` | 适配器选项、连接事实与请求默认值 |
| `config.ts` | 配置 schema 与 `resolveAdapterOptions` |
| `defaults.ts` | 超时、容量、Files 与图片预算默认值 |
| `models.ts` | 内置模型目录 |
| `model-info.ts` | 把目录条目解析为 `LlmModelInfo` |
| `messages-api.ts` | Messages 端点与 beta header 构造 |
| `serialize.ts` | 会话消息与工具 schema 到 wire request |
| `wire-types.ts` | Messages wire request 形状 |
| `translate.ts` | wire 响应块到 `StreamChunk` 与用量 |
| `sse.ts` | SSE 解析 |
| `transport.ts` | HTTP 与传输错误分类 |
| `replay.ts` | reasoning 签名与回放元数据 |
| `images.ts` | 请求图片投影、内联回退与 Files id 准备 |
| `image-tokens.ts` | 视觉 token 计费网格 |
| `request-pricing.ts` | 单图片请求目标尺寸与价格 |
| `request-files.ts` | 单请求 Files 解析与降级 |
| `files-api.ts` | `/v1/files` 客户端 |
| `file-store.ts` | 上传复用、过期刷新与配额回收 |
| `file-id.ts` | `DeepSeekFileId` 不透明标识 |
| `upload-index.ts` | 按端点和凭据隔离的持久上传索引 |
| `request-extensions.ts` | provider 专属顶层请求字段的装配与接受 |
| `credential.ts` | API key 与账户 token 的解析助手 |
| `listing.ts` | `/models` 列表请求与解码 |
| `listing-cache.ts` | 凭据作用域的模型列表缓存 |
| `listing-config.ts` | 列表超时与刷新配置 |
| `listed-catalog.ts` | 把远端列表解析为可选模型目录 |

共 29 个 TS 文件，仅保留 `src/` 下的一层文件，未改写内容。

## 当前状态

这是参考副本，尚未接入本仓库构建：

- 源码仍引用 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-attachment` 等包，当前仓库没有这些包。
- `src/` 不在 `tsconfig.json` 的 project references 中，不影响现有 `packages/` 构建。
- provider 路由注册与鉴权组合（`llm-deepseek-api-key`、`llm-deepseek-account`）和上游测试不在本副本范围内。
- 若要真正启用 DeepSeek，需要原生移植：改写 Cordis 与 `@deepseek-ai/*` 依赖，补上路由注册与凭据来源，并让 `@coridis/llm` 支持 reasoning、image/file 内容块与模型目录。
