# DSH Attachment 参考副本

本目录逐文件复制自 DeepSeek Harness `packages/attachment/attachment/src`，用于对齐附件 seam 的接口设计。

- 来源：<https://github.com/deepseek-ai/deepseek-harness>
- 提交：`fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`
- 日期：2026-11-04
- 许可：MIT，见 [LICENSE](LICENSE)

## 模块

| 文件 | 作用 |
|---|---|
| `index.ts` | 插件入口：抽象 `AttachmentStore` Service 与公开导出 |
| `types.ts` | 持久化词汇：引用、限制、上传与存储 payload |
| `admission.ts` | canonical base64 校验与 encoded 上传委托 |
| `error.ts` | `AttachmentError` 与可修正 admission 错误的运行时判定 |
| `brand.ts` | `AttachmentId` 不透明标识 |
| `request-projection.ts` | 按 route 目标尺寸计算请求图片变体 |

共 6 个 TS 文件，仅保留 `src/` 下的一层文件，未改写内容。本地存储实现 `packages/attachment/attachment-local` 不在本副本范围内。

## 当前状态

这是参考副本，尚未接入本仓库构建：

- 源码仍引用 `@deepseek-ai/cordis` 和 `@deepseek-ai/dsh-brand`，当前仓库没有这些包。
- 本仓库使用 npm 的 `cordis@4.0.0-rc.12`，不是 DSH vendored 的 `@deepseek-ai/cordis`。
- `tsconfig.json` 暂未包含 `src/`，因此不影响现有 `packages/` 构建。
- 若要真正启用附件，需要原生移植（改写 Cordis 与 brand 依赖、补齐 local backend），并让 `@coridis/llm` 支持 image/file 内容块。
