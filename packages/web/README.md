# @coridis/web

## Summary

Web 能力：`ctx.web` seam、DeepSeek Fetch / Firecrawl / HTTP 抓取、DeepSeek Search / Tavily / 搜狗 / DuckDuckGo 搜索 provider，自适应搜索排序，以及 `web_search` / `web_fetch` / `view_image` 三个工具。

## 角色

| 文件 | 角色 |
| --- | --- |
| `src/types.ts` | 请求/结果类型与 `WebError` |
| `src/web.ts` | Service Definition：`ctx.web` 与 provider 选路 |
| `src/http-fetch.ts` | Provider：HTTP 抓取 + HTML→文本 |
| `src/fetch-deepseek.ts` | Provider：DeepSeek Fetch JSON API，返回 Markdown，按成功请求计费 |
| `src/fetch-firecrawl.ts` | Provider：Firecrawl v2 Scrape，返回 Markdown，按 credit 计费 |
| `src/fetch-tavily.ts` | Provider：Tavily Extract，返回 Markdown，按 credit 计费 |
| `src/search-deepseek.ts` | Provider：DeepSeek Search JSON API，按成功请求计费 |
| `src/search-tavily.ts` | Provider：Tavily Search JSON API，按 credit 计费 |
| `src/search-routing.ts` | 搜索 provider 的自适应排序与短窗命中统计（纯内存） |
| `src/search-sogou.ts` | Provider：搜狗 HTML 端点，解析跳转链接 |
| `src/search-duckduckgo.ts` | Provider：DuckDuckGo HTML 端点（回退） |
| `src/tools.ts` | Consumer：`web_search`、`web_fetch`、`view_image` |
| `src/trust.ts` | 不可信内容提示 |
| `src/index.ts` | group plugin，按开关挂载 provider 与工具 |

## 配置

```yaml
- name: '@coridis/web'
  config:
    search: true
    fetch: true
    searchProviders:
      - tavily
      - sogou
    searchRouting:
      mode: fixed
    searchMerge: true
    fetchProviders:
      - firecrawl
      - tavily
    deepseek:
      apiKeyEnv: DEEPSEEK_API_KEY
      baseUrl: https://api.deepseek.com
    firecrawl:
      apiKeyEnv: FIRECRAWL_API_KEY
      baseUrl: https://api.firecrawl.dev
      timeoutMs: 30000
    tavily:
      apiKeyEnv: TAVILY_API_KEY
      baseUrl: https://api.tavily.com
      searchDepth: basic
      extractDepth: basic
    maxResults: 5
    userAgent: coridis/0.0.0
    maxBytes: 32768
    timeoutMs: 20000
    searchEndpoint: https://html.duckduckgo.com/html/
    sogouEndpoint: https://www.sogou.com/web
```

- `searchProviders` / `fetchProviders` 是显式链，注册顺序是初始顺序；未列出的 provider 不注册。空链、重复 id、未知 id 会在启动时报错。
- `searchRouting.mode`：`adaptive`（默认）按近期结果质量、短窗抓取命中、延迟和失败率重排搜索顺序；`fixed` 完全按 `searchProviders` 顺序。
- `searchMerge: true` 时不再按顺序取第一个成功结果，而是并行查询所有可用搜索 provider，按注册顺序轮转合并并去重，总数不超过本次请求的 `limit`；单个 provider 失败不影响其它 provider 的结果。
- 自适应只看已配置、可用且未冷却的 provider；每 5 次搜索做一次探索轮转。状态仅在进程内，重启回到初始顺序。详见 [docs/web-search-routing.md](../../docs/web-search-routing.md)。
- `deepseek` / `tavily` / `firecrawl` 缺 key 时 `available()` 返回 false，跳过且不冷却，自动落到下一个 provider。
- 搜索/抓取失败后换下一个 provider；搜索的超时、网络错误、解析错误与 401/402/403/408/429/5xx 会让该 provider 冷却 60 秒，400/404/413/422 不冷却。抓取失败多半是目标站点问题（反爬、超时、500、解析不到正文），只换源不冷却；只有抓取 provider 自身的 401/402/429/432（额度用尽）才冷却。`ABORTED` 立即终止整条链。全部抓取源冷却时错误信息会给出预计重试秒数。空结果是正常成功，但会降低该 provider 的搜索质量分。
- 抓取不再按关键词/路径判断内容是否可用：runtime 返回第一个成功的结果，并在结果里标注 `provider` 与可换源的 `alternatives`。模型看到登录墙、验证码页或 JS 空壳时，可再次调用 `web_fetch` 并传 `provider` 指定另一个来源；指定的 provider 冷却中时会回退到正常链，避免对 429 等失败源反复重试。provider 报错仍会自动换下一个。
- DeepSeek 搜索结果优先返回 `summary`，没有时回退 `snippet`；Tavily 使用 `content` 作为 `snippet`（上限 1,000 字符）。两者的发布日期分别取 `date` / `published_date`，随结果展示给模型。正文仍交给 `web_fetch`。
- DeepSeek Fetch 直接返回 Markdown 正文；`maxBytes` 在本地按 UTF-8 边界截断并标记 `truncated`。URL 必须是不含用户名/密码的 http(s) 地址，最长 8192 字符。
- Firecrawl 调 `POST /v2/scrape`，请求 `formats: ['markdown']` 与 `onlyMainContent: true`，读取 `data.markdown`；按 credit 计费。默认抓取链是 `firecrawl → tavily → deepseek`：Firecrawl 失败后依次用 Tavily Extract、DeepSeek Fetch 兜底；三者都是服务端抓取，本地只连各自 API。`http` 直连抓取 provider 保留，但默认链不启用——在受限网络里直连被封锁的目标站点会超时，中断连接会被平台临时代理判为 TLS 校验失败并中止题目。
- Tavily Extract 调 `POST /extract`（`urls`、`extract_depth`、`format: 'markdown'`），取 `results[0].raw_content`；HTTP 200 但 `results` 为空时读取 `failed_results[0].error` 并抛 `PARSE`。`basic` 约 1 credit / 5 个成功 URL，`advanced` 约 2 credits / 5 个。
- DeepSeek Search 按成功请求计费，失败、无结果和超时不计费；key 与 `@coridis/llm` 共用 `DEEPSEEK_API_KEY`。
- Tavily 按 credit 计费：`basic` / `fast` / `ultra-fast` 1 credit，`advanced` 2；免费账号 1,000 credits/月。`ultra-fast` 不发送 `chunks_per_source`。
- 搜狗/DDG 是 HTML 抓取，可能触发验证码或改版并返回 `WebError`。

## 契约要点

- 只有 `http` / `https`；其它 scheme 返回 `WebError('UNSUPPORTED_SCHEME')`。
- 结果按 `maxBytes`（默认 32768 字节）截断并标记 `truncated`；抓取不做 JS 渲染。
- 工具结果始终带 `UNTRUSTED_NOTICE`，并且是 pure data，不触发任何后续动作。
- provider 通过 `ctx.web.registerSearch/registerFetch` 挂载，随插件卸载。

## 实现状态

已实现 DeepSeek Search、Tavily Search、搜狗 / DuckDuckGo HTML 搜索、DeepSeek Fetch、Firecrawl Scrape、Tavily Extract、HTTP 抓取与 `web_search` / `web_fetch` 工具；结果带不可信内容提示。搜索与抓取都支持显式 provider 链与 60 秒冷却；搜索默认按自适应顺序尝试。抓取 provider 报错会自动换下一个；内容是否可用由模型判断，模型可在结果里看到实际 provider 与可换源的 alternatives。HTTP 抓取不执行 JS，不解析站点结构；搜狗频繁请求可能触发验证码。DeepSeek Fetch 与 Search 共用 `DEEPSEEK_API_KEY`，Tavily 使用 `TAVILY_API_KEY`，Firecrawl 使用 `FIRECRAWL_API_KEY`。Firecrawl 仍不能登录或绕过验证码。DuckDuckGo 实现保留但默认链不启用；DeepSeek Fetch 作为 Firecrawl 之后的兜底保留。
