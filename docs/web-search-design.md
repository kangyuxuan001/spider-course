# Web Search Provider 设计（讨论稿）

> 状态：已实现（2026-11-19）。DeepSeek Search provider、显式 provider 链与 60 秒冷却已落地。
> 后续（2026-11-26）：DeepSeek Fetch 按同样结构接入为 `fetch-deepseek.ts`，与 HTTP 抓取组成显式 `fetchProviders` 链。
>
> 后续（2026-12-03）：`date` 进入工具结果，系统提示注入当前日期，避免模型用旧知识覆盖实时结果。
>
> 后续（2026-12-10）：Firecrawl v2 Scrape 作为可选抓取 provider（`fetch-firecrawl.ts`），需要 `FIRECRAWL_API_KEY`；默认排在 HTTP 之前，用于 JS 页面。
>
> 已确认：不设隐式默认 provider；使用显式 provider 链，当前 provider 不可用时自动切换到下一个。
>
> 参考：[DeepSeek 网页搜索与抓取](https://api-docs.deepseek.com/zh-cn/guides/search)、[architecture.md](architecture.md)、[`@coridis/web`](../packages/web/README.md)。

## 1. 结论先行

- **不新建包，也不新增工具名。** 在 `@coridis/web` 内增加一个 Cordis provider：`search-deepseek.ts`，注册到现有 `ctx.web`；`web_search` 工具和 agent loop 不改。
- **没有默认搜索源。** 由 `searchProviders` 显式列出启用哪些 provider 以及尝试顺序；未列出的 provider 不注册。
- **默认组合启用 DeepSeek，但链仍显式配置。** 缺 key 时 `deepseek` 自动跳过，回退到搜狗、DuckDuckGo；把链改成 `[sogou, duckduckgo]` 就完全不用 DeepSeek。
- **不可用就切换。** 缺 key、超时、限流、认证失败、服务端错误等情况下，运行时记录 provider 健康状态并切换到链中的下一个；冷却期结束后再探测原 provider。
- **空结果不算不可用。** 搜索成功但没有结果，是正常结果，不应因此切到另一个 provider。
- **正文仍交给 `web_fetch`。** 本轮的 Search 请求固定 `need_content: false`，只使用 DeepSeek 的 `summary` / `snippet`，避免一次搜索把大量正文塞进上下文。
- **搜索结果仍视为不可信输入。** 现有 `withUntrustedNotice()` 和 `web_search` 的结果渲染保持不变。

需要确认的边界见第 9 节，主要是冷却时长、哪些错误触发冷却，以及 `summary` 与 `snippet` 的取舍。

## 2. “plugins” 放在哪里

新 provider 只能放进 `packages/*`：那里参与 `tsc -b`，并由 loader 按包导出加载。上游 DSH 源码只作本地阅读参考，不进入本仓库；否则会形成第二套实现，且不会被编译、不会被 `agent.cordis.yml` 加载。

因此，本设计中的“插件”指 **Cordis 插件**，实际落点是 `@coridis/web` 包内的子插件：

```text
packages/web/src/
├── web.ts                 # Service Definition：ctx.web + provider 链 + 健康状态（修改）
├── types.ts               # 请求/结果类型；WebError 增加 status（修改）
├── tools.ts               # Consumer：web_search / web_fetch（不变）
├── trust.ts               # 不可信内容提示（不变）
├── http-fetch.ts          # Fetch provider（不变）
├── search-sogou.ts        # 搜狗 provider（不变）
├── search-duckduckgo.ts   # DuckDuckGo provider（不变）
├── search-deepseek.ts     # 新增：DeepSeek Search provider
└── index.ts               # group plugin：按显式链注册 provider（修改）
```

测试与文档：

```text
tests/web-search-deepseek.spec.ts   # 新增：本地 HTTP mock，不调用真实 API
packages/web/README.md              # 更新 provider 表、显式链、冷却与计费说明
docs/architecture.md                # provider 表增加 search-deepseek.ts
agent.cordis.yml                    # 增加 searchProviders 链与 deepseek 配置
```

这是架构里已经定义好的扩展方式：**增加搜索来源 = 在 `ctx.web` 注册 search provider**，不需要动 agent、会话或工具 schema。

### 为什么不新建 `packages/websearch`

`ctx.web` 已经是搜索与抓取的 seam，`web_search` 也已经是稳定的模型可见工具。新建包会带来第二个 service key、第二套工具和两套 provider 路由；真正需要复用的只有“注册一个 provider”这一件事。

### 为什么暂不建 `src/search/` 子目录

现有 provider 都是 `packages/web/src/search-*.ts` 平铺。先沿用现有结构；当同类 provider 超过约 5 个、或出现共享的 Bearer/JSON 客户端时，再迁到 `src/search/`。迁移只动内部路径，不改 `ctx.web` 契约。

## 3. DeepSeek Search API 的关键事实

来自官方文档，按本设计需要保留的部分：

| 项 | 值 |
|---|---|
| Endpoint | `POST https://api.deepseek.com/v1/tools/search` |
| 鉴权 | `Authorization: Bearer <DEEPSEEK_API_KEY>` |
| Content-Type | `application/json` |
| 计费 | 每 1,000 次成功请求 5 元；无结果、失败、超时不计费 |
| 限速 | 每账号 Search 100 QPS，与模型并发独立 |
| 是否只读 | 是 |

请求字段：

| 字段 | 类型 | 本设计用法 |
|---|---|---|
| `query` | string，1–128 字符 | 必填，原样传递；支持 `site:`、`lang:`、`after:` 等语法 |
| `count` | integer，1–50，默认 10 | 由 `limit` 或 `maxResults` 决定，并夹在 1–50 |
| `need_content` | boolean，默认 `false` | 固定 `false`，正文交给 `web_fetch` |
| `ori_question` | string，可选 | 本轮不传；工具目前没有稳定的“用户原始问题”字段 |
| `localization` | string，可选 | 本轮不传 |

响应 `results[]` 中与本设计相关的字段：

| 字段 | 用途 |
|---|---|
| `title` | 映射为 `WebSearchSource.title` |
| `url` | 映射为 `WebSearchSource.url`，只接受 http(s) |
| `snippet` | 100–200 字符，适合展示 |
| `summary` | 600–800 字符，适合给模型阅读 |
| `content` | `need_content=false` 时为空，不使用 |
| `date` | 映射为 `WebSearchSource.date`，供模型判断时效 |
| `site_name` / `authority` / `rerank_score` | 不进入工具结果；后续证据链需要时再加可选字段 |

错误：400 参数、401 key、402 余额、403 安全策略、404 无内容（Fetch）、408 超时、413 过大、429 限速、5xx 服务端。Search 无匹配结果返回 HTTP 200 + 空数组，这是正常结果，不是解析失败。

> 这里使用的是原始 Search JSON API，不是文档里的“联网工具”。后者把搜索编排放在模型侧；本仓库需要自己的 agent loop 和工具调用，因此必须使用原始 API。

## 4. Provider 设计

### 4.1 接口与注册

新文件实现现有 `WebSearchProvider`，不扩展 seam：

```ts
export const name = 'web-search-deepseek'
export const inject = ['web']

export interface DeepSeekSearchConfig {
  apiKeyEnv: string
  baseUrl: string
  timeoutMs: number
  maxResults: number
}

export class DeepSeekSearchProvider implements WebSearchProvider {
  readonly id = 'deepseek'
  available(): boolean { /* 环境变量有非空 key 才 available */ }
  async search(request: WebSearchRequest): Promise<WebSearchResult> { /* POST JSON */ }
}

export function apply(ctx: Context, config: DeepSeekSearchConfig): void {
  const provider = new DeepSeekSearchProvider(config)
  ctx.effect(() => ctx.web.registerSearch(provider))
}
```

`index.ts` 不再硬编码“先搜狗、再 DuckDuckGo”，而是按配置中的链注册：

```ts
const factories = {
  deepseek(ctx) { /* ctx.plugin(deepseek, ...) */ },
  sogou(ctx) { /* ctx.plugin(sogou, ...) */ },
  duckduckgo(ctx) { /* ctx.plugin(duckduckgo, ...) */ },
}

if (config.search) {
  if (!config.searchProviders?.length) {
    throw new Error('@coridis/web: searchProviders must not be empty when search is enabled')
  }
  for (const id of config.searchProviders) {
    const factory = factories[id]
    if (!factory) throw new Error(`@coridis/web: unknown search provider '${id}'`)
    factory(ctx)
  }
}
```

- 注册顺序就是尝试顺序，也就是 `searchProviders` 的顺序。
- 未列出的 provider 不注册，不产生任何请求。
- 重复 id、未知 id、`search: true` 但链为空，都在启动时失败，而不是等到第一次搜索。

### 4.2 配置

默认组合启用 DeepSeek，缺 key 时自动回退到免费抓取：

```yaml
- name: '@coridis/web'
  config:
    search: true
    fetch: true
    searchProviders:
      - deepseek
      - sogou
      - duckduckgo
    maxResults: 5
    timeoutMs: 20000
    deepseek:
      apiKeyEnv: DEEPSEEK_API_KEY
      baseUrl: https://api.deepseek.com
```

- `searchProviders` 是显式链，不是“默认源”：只写 `[deepseek]` 就只用 DeepSeek；写 `[sogou, duckduckgo]` 就只用免费抓取；三个都写才有完整的自动切换。
- `deepseek` 块只在把 `deepseek` 列入链时有意义；块内字段都有默认值，省略则使用 `DEEPSEEK_API_KEY` 与 `https://api.deepseek.com`。未列入链时该块被忽略。
- `apiKeyEnv` 默认 `DEEPSEEK_API_KEY`，与 `@coridis/llm` 共用同一把 key，但搜索 provider 不注入 `ctx.llm`，保持两个 seam 独立。
- `baseUrl` 只填 origin；代码用它拼 `/v1/tools/search`。
- `timeoutMs` 和 `maxResults` 复用 group 配置，不在 provider 配置里重复。
- `count` 不单独配置；请求的 `limit` 优先，否则用 `maxResults`。

### 4.3 请求

请求体只发：

```json
{
  "query": "<tool query>",
  "count": 5,
  "need_content": false
}
```

规则：

- `count = clamp(request.limit ?? config.maxResults, 1, 50)`。
- `query` 为空或全空白时在 provider 侧拒绝，避免无意义请求；长度超过 128 个 Unicode 字符时返回可读错误，不静默截断搜索词。
- Header 只包含 `authorization` 与 `content-type`，不把 key 写进 URL、日志或错误消息。
- 沿用现有 provider 的超时/取消方式：`AbortSignal.timeout()` 与 `request.signal` 合并；区分 `ABORTED` 与 `TIMEOUT`。

### 4.4 响应映射

```ts
const sources = data.results.flatMap((item) => {
  if (!item.title || !isHttpUrl(item.url)) return []
  const snippet = item.summary || item.snippet
  return [{ title: item.title, url: item.url, ...(snippet ? { snippet } : {}) }]
})
return { query: request.query, sources }
```

- **优先 `summary`，回退 `snippet`。** 工具是给模型读的，`summary` 比 100–200 字的展示摘要更有用，可以减少一次 `web_fetch`。代价是单条结果更长；5 条结果约 3–4k 字符，仍在可接受范围。
- `content` 不使用；需要正文时模型调用 `web_fetch`。
- 非法 URL、缺标题的条目直接丢弃；不做去重和跨 provider 合并，留给后续研究层。
- 空 `results` 返回 `{ sources: [] }`，不抛 `PARSE`；工具会正常输出 “No results”。

### 4.5 不可用判定与切换

`WebRuntime.search()` 按 `searchProviders` 顺序遍历，并在每次失败后决定是否继续：

1. `available() === false`（例如缺 key）：跳过，不记为失败，也不消耗冷却。
2. provider 仍在冷却期：跳过。
3. 调用 `search()`。
4. 成功：清除该 provider 的失败状态并返回；空结果也算成功。
5. 失败：记录错误；满足冷却条件时标记该 provider 冷却 60 秒；继续下一个。
6. 全部跳过或失败：抛出最后一个错误；一个都没尝试则抛 `NO_PROVIDER`（抓取链全部在冷却时附上预计重试秒数）。

冷却判定：

| 情况 | 冷却 | 说明 |
|---|---|---|
| `ABORTED` | 否，且立即终止整条链 | 用户取消不能被当作 provider 故障，也不能继续换源 |
| `TIMEOUT` | 是 | 当前 provider/网络不可用 |
| HTTP 400 / 404 / 413 | 否 | 查询或请求问题；可以换源试，但不惩罚 provider |
| HTTP 401 / 402 / 403 / 408 / 429 / 5xx | 是 | key、余额、权限、限流或服务端问题 |
| 网络错误、响应解析失败 | 是 | provider 暂时不可用或响应异常 |
| 抓取目标站点失败（超时、解析失败、5xx/403 等） | 否 | 抓取失败多半是目标站点问题，只换源；仅 provider 自身 401/402/429/432 冷却 |
| HTTP 200 + 空结果 | 否 | 正常成功，不切换 |

实现要点：

- `WebError` 增加可选 `status`，让 runtime 区分 400 与 429；现有 `code` 与构造调用保持兼容。
- 冷却状态是进程内 `Map<providerId, cooldownUntil>`，不持久化。冷却到期后下一次请求会重新探测；成功即恢复，失败则重新冷却。
- 60 秒是常量，先不做指数退避或后台健康检查；避免为一个 provider 引入定时器。
- 冷却只影响后续请求；同一请求内失败后仍会立即尝试链中的下一个 provider。
- 如果所有 provider 都在冷却，立即失败，不等待冷却结束。
- 错误消息只包含状态码和必要的 provider 信息，不包含 API key。

> 这不是“重试”：同一请求不会再次调用同一个 provider；切换是调用链中的另一个 provider。对 408、429、5xx 的退避重试应放在后续的 `ctx.web` 策略层，而不是 provider 内部。

## 5. 工具层是否需要改

不需要改 `web_search` 的 schema 或调用方式：

- 参数仍是 `query`、`limit`。
- 输出仍是标题、URL、摘要，并附带不可信内容提示；provider 拿得到发布日期时额外输出 `Date:`。
- DeepSeek provider 的 `summary` 会通过现有 `snippet` 字段自然进入模型上下文。
- `web_fetch` 继续作为读取全文的入口。

只有一种情况需要改 `tools.ts`：确认要展示 `site_name`、`date`、`authority` 等来源元数据。建议留到证据链/引用功能一起做，届时在 `WebSearchSource` 增加可选字段，避免现在改一次、以后又改一次。

## 6. 测试

新增 `tests/web-search-deepseek.spec.ts`，用本地 HTTP server 模拟 DeepSeek，不调用真实 API：

1. **请求形状**：POST 路径、Bearer header、`query` / `count` / `need_content`；确认 `limit` 覆盖 `maxResults`，并夹在 1–50。
2. **结果映射**：`summary` 优先于 `snippet`；缺标题/非法 URL 的条目被丢弃；`site_name`、`date` 等字段不进入结果。
3. **空结果**：HTTP 200 + `results: []` 返回空 `sources`，不抛错，也不触发切换。
4. **错误分类**：401/429/5xx 带 `status`，消息不含 key；400 不触发冷却。
5. **链顺序**：第一个 provider 成功即停止；第一个失败会调用第二个；没有 key 的 provider 被跳过。
6. **冷却**：provider 失败后，下一次请求跳过它；用假计时器推进 60 秒后重新尝试；成功清除冷却。
7. **取消**：请求 abort 后立即停止，不继续尝试后续 provider，也不标记冷却。
8. **配置校验**：未知 id、重复 id、`search: true` 但链为空，都在启动时报错。

保留现有 `tests/web.spec.ts` 的本地搜狗/抓取测试。真实 DeepSeek 请求只作为手动验证，不进入自动测试。

## 7. 影响范围

| 文件 | 改动 |
|---|---|
| `packages/web/src/search-deepseek.ts` | 新增 provider |
| `packages/web/src/index.ts` | 增加配置、provider 工厂与显式链注册 |
| `packages/web/src/web.ts` | 增加冷却状态与不可用切换 |
| `packages/web/src/types.ts` | `WebError` 增加可选 `status` |
| `packages/web/src/tools.ts` | 本轮不变 |
| `agent.cordis.yml` | 增加 `searchProviders` 链（默认不含 `deepseek`） |
| `tests/web-search-deepseek.spec.ts` | 新增 |
| `packages/web/README.md` | 更新角色表、配置、链顺序、冷却与计费说明 |
| `docs/architecture.md` | provider 表增加一行 |
| `README.md` | 文档树增加本文件 |

## 8. 后续多种搜索 API 的接入方式

> Tavily 接入与按质量动态调整 provider 优先级的方案见 [web-search-routing.md](web-search-routing.md)。

新增一个结构化搜索 API 时，只需要：

1. 新增 `search-<id>.ts`，实现 `WebSearchProvider`；
2. 在 `index.ts` 的 provider 工厂表中增加该 id；
3. 在 `searchProviders` 配置中显式加入它，并决定相对位置；
4. 用同一个 `WebSearchResult` 映射标题、URL、摘要。

工具、agent loop、会话事件都不需要改。若第二个 API provider 出现，再把重复的 Bearer/JSON/超时/错误解析提取为 `search-api.ts`；只有一个 provider 时不提前抽象。

## 9. 需要确认的选择

> 实现采用：冷却 60 秒、首次失败即切换；失败分类见 4.5；`summary` 优先；本轮不接 DeepSeek Fetch。

1. **冷却 60 秒、首次失败即切换，是否合适？**  
   这能让“不能用”的 provider 立刻让位，又能在 60 秒后自动探测恢复。若希望更保守，可改为连续失败 2 次才冷却，或延长到 5 分钟。

2. **哪些情况算“不能用”？**  
   建议：缺 key、超时、网络错误、401/402/403/408/429/5xx、响应解析失败。400/404/413 视为请求问题，换源尝试但不冷却；空结果视为正常成功。若你希望“无结果也换源”，需要额外约定，因为这会增加额外请求和费用。

3. **`summary` 还是 `snippet`？**  
   建议 `summary` 优先，信息量更适合模型；若更在意工具输出紧凑，则只用 `snippet`，让模型需要时再 `web_fetch`。

4. **是否同时接入 DeepSeek Fetch？**  
   同一个 API 还有 `/v1/tools/fetch`，返回 Markdown。原计划本轮不做；现已作为独立 provider 接入（`fetch-deepseek.ts` + `fetchProviders` 链），HTTP 抓取保留为回退。

## 10. 本轮不做

- 不设隐式默认 provider；链必须显式配置。
- 不改 `web_search` / `web_fetch` 的 schema 与输出格式。
- 不请求网页正文（`need_content: false`）。
- 不做同一 provider 的重试、指数退避、QPS 限流和结果缓存。
- 不持久化健康状态，也不做后台定时健康检查。
- 不展示 `site_name`、`date`、`authority`、`rerank_score`。
- 不接入 `ori_question`、`localization`。
- 不把 provider 放进 `packages/` 之外的目录。
