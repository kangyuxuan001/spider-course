# @coridis/llm

## Summary

LLM seam。`ctx.llm` 持有 provider 注册表，向上提供统一的流式接口；DeepSeek 适配器作为同包子插件提供 `deepseek` provider。

## 角色

| 文件 | 角色 |
| --- | --- |
| `src/types.ts` | Provider 无关的消息、schema、`StreamChunk` |
| `src/index.ts` | Service Definition：`ctx.llm` + group plugin |
| `src/deepseek.ts` | Provider（OpenAI 兼容的 DeepSeek 接口） |

## 配置

```yaml
- name: '@coridis/llm'
  config:
    provider: deepseek
    apiKeyEnv: DEEPSEEK_API_KEY
    baseUrl: https://api.deepseek.com
    model: deepseek-chat
```

`apiKeyEnv` 指向读取 key 的环境变量；key 不出现在配置文件与会话日志里。

## 契约要点

- `stream()` 是唯一的调用面：文本增量、tool-call 增量、`done`。
- provider 不知道会话与 prompt，只接收 `GenerateOptions`。
- `llm/stream` 是 waterfall：可用于 mock、路由、重试；不调用 `next()` 即接管请求。
- 换 provider = 新增同包子插件 + 在 group `apply()` 的分发里加一行，不改调用方。

## 实现状态

已实现 DeepSeek 的 OpenAI 兼容流式调用（文本与 tool-call 增量）。未实现重试、退避与多 provider 路由；这些应通过 `llm/stream` 监听器或新 provider 加入。
