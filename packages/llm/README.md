# @coridis/llm

## Summary

LLM seam。`ctx.llm` 持有 provider 注册表，向上提供统一的流式接口；同包内置 `deepseek`（OpenAI 兼容）与 `anthropic`（Messages）两个 provider。

## 角色

| 文件 | 角色 |
| --- | --- |
| `src/types.ts` | Provider 无关的消息、schema、`StreamChunk`（含 `image` 内容块） |
| `src/index.ts` | Service Definition：`ctx.llm` + group plugin + provider 注册表 |
| `src/deepseek.ts` | Provider（OpenAI 兼容的 DeepSeek 接口） |
| `src/anthropic.ts` | Provider（Anthropic Messages，官方 `@anthropic-ai/sdk`） |

## 配置

```yaml
- name: '@coridis/llm'
  config:
    provider: deepseek
    model: deepseek-chat
    providers:
      deepseek:
        apiKeyEnv: DEEPSEEK_API_KEY
        baseUrl: https://api.deepseek.com
      anthropic:
        apiKeyEnv: ANTHROPIC_API_KEY
        baseUrl: https://api.anthropic.com
        maxTokens: 64000
```

- `provider` 选注册表里的 id；未知 id 在启动时报错并列出可用项。
- `model` 是所选 provider 的模型，`--model` 也改写这里；缺省用 provider 自己的默认值。
- `providers.<id>` 是各厂商自己的配置，由对应插件的 `Config` 校验。
- `apiKeyEnv` 指向环境变量；key 不出现在配置文件与会话日志里。未设置时 Anthropic 适配器交给 SDK 的凭据链。

切换厂商只改两行：

```yaml
provider: anthropic
model: claude-opus-5-5
```

## 契约要点

- `stream()` 是唯一的调用面：文本增量、tool-call 增量、`done`。
- provider 不知道会话与 prompt，只接收 `GenerateOptions`。
- `llm/stream` 是 waterfall：可用于 mock、路由、重试；不调用 `next()` 即接管请求。
- 新增 provider = 同包新增 adapter 文件 + 注册到 `index.ts` 的 `providers` 表，不改调用方。

## 实现状态

已实现：

- DeepSeek 的 OpenAI 兼容流式调用（文本、tool-call 增量；图片映射为 `image_url`）。
- Anthropic Messages 流式调用（文本、图片、`tool_use` / `input_json_delta`、`tool_result`）。
- 用户消息中的图片：`base64` 或 `url`，支持 png / jpeg / gif / webp。

限制：

- 图片只有输入，没有生成；工具结果仍只能是文本。
- DeepSeek 的图片支持取决于所连端点/模型；`deepseek-chat` 若不接受视觉输入，API 会返回错误。稳定的视觉路径是 Anthropic。
- 会话投影只保留文本、图片与工具调用，不保留 thinking 块；需要严格续接 thinking 的模型请显式选择不启用 thinking 的型号。
- Anthropic 当前型号拒绝强制 `tool_choice`；适配器降级为 `auto`，并把“必须调用某工具”写进 system 提示。
- 未实现重试、退避与同一进程内的多 provider 路由；这些应通过 `llm/stream` 监听器或新 provider 加入。
