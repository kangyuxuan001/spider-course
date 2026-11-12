# @coridis/web

## Summary

Web 能力：`ctx.web` seam、HTTP 抓取、搜狗与 DuckDuckGo 搜索 provider，以及 `web_search` / `web_fetch` 两个工具。

## 角色

| 文件 | 角色 |
| --- | --- |
| `src/types.ts` | 请求/结果类型与 `WebError` |
| `src/web.ts` | Service Definition：`ctx.web` 与 provider 选路 |
| `src/http-fetch.ts` | Provider：HTTP 抓取 + HTML→文本 |
| `src/search-sogou.ts` | Provider：搜狗 HTML 端点，解析跳转链接 |
| `src/search-duckduckgo.ts` | Provider：DuckDuckGo HTML 端点（回退） |
| `src/tools.ts` | Consumer：`web_search`、`web_fetch` |
| `src/trust.ts` | 不可信内容提示 |
| `src/index.ts` | group plugin，按开关挂载 provider 与工具 |

## 配置

```yaml
- name: '@coridis/web'
  config:
    search: true
    fetch: true
    maxResults: 5
    userAgent: coridis/0.0.0
    maxBytes: 2000000
    timeoutMs: 20000
    searchEndpoint: https://html.duckduckgo.com/html/
    sogouEndpoint: https://www.sogou.com/web
```

搜索按 provider 注册顺序尝试：搜狗优先，失败后回退到 DuckDuckGo。搜狗可能触发验证码并返回 `WebError`。

## 契约要点

- 只有 `http` / `https`；其它 scheme 返回 `WebError('UNSUPPORTED_SCHEME')`。
- 结果按 `maxBytes` 截断并标记 `truncated`；抓取不做 JS 渲染。
- 工具结果始终带 `UNTRUSTED_NOTICE`，并且是 pure data，不触发任何后续动作。
- provider 通过 `ctx.web.registerSearch/registerFetch` 挂载，随插件卸载。

## 实现状态

已实现搜狗 / DuckDuckGo HTML 搜索、HTTP 抓取与 `web_search` / `web_fetch` 工具；结果带不可信内容提示。抓取不执行 JS，不解析站点结构；搜狗频繁请求可能触发验证码。
