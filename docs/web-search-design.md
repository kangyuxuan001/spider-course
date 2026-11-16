# Web Search Provider 设计（讨论稿）

> 状态：讨论稿 v0.1。目标是将 DeepSeek Search API 接入现有 `web_search`，同时保持后续多种结构化搜索 API 可插拔。
>
> 参考：[DeepSeek 网页搜索与抓取](https://api-docs.deepseek.com/zh-cn/guides/search)、[architecture.md](architecture.md)、[`@coridis/web`](../packages/web/README.md)。

## 1. 结论先行

- **不新建包，也不新增工具名。** 在 `@coridis/web` 内增加一个 Cordis provider：`search-deepseek.ts`，注册到现有 `ctx.web`；`web_search` 工具和 agent loop 不改。
- **DeepSeek 作为第一优先搜索 provider。** 没有 API key 时自动跳过，失败时回退到现有搜狗、DuckDuckGo。
- **正文仍交给 `web_fetch`。** 本轮的 Search 请求固定 `need_content: false`，只使用 DeepSeek 的 `summary` / `snippet`，避免一次搜索把大量正文塞进上下文。
- **搜索结果仍视为不可信输入。** 现有 `withUntrustedNotice()` 和 `web_search` 的结果渲染保持不变。

需要确认的产品选择见第 9 节，主要是默认是否启用（会产生费用）和 `summary` 与 `snippet` 的取舍。

## 2. “plugins” 放在哪里

本仓库有两类看起来像“插件”的目录：

| 目录 | 实际状态 | 是否应放新 provider |
|---|---|---|
| `packages/*` | 参与 `tsc -b`、由 loader 按包导出加载 | **是** |
| `src/plugins/*` | DeepSeek Harness 的参考副本，未接入构建 | 否 |

`src/plugins/providers/deepseek` 是上游 DSH 适配器的逐文件参考副本，仍引用本仓库没有的 `@deepseek-ai/*` 包。把新搜索 provider 放进那里不会被编译、不会被 `cordis.yml` 加载，也会形成第二套实现。

因此，本设计中的“插件”指 **Cordis 插件**，实际落点是 `@coridis/web` 包内的子插件：

```text
packages/web/src/
├── web.ts                 # Service Definition：ctx.web + provider 选路（不变）
├── types.ts               # 请求/结果类型与 WebError（不变）
├── tools.ts               # Consumer：web_search / web_fetch（不变）
├── trust.ts               # 不可信内容提示（不变）
├── http-fetch.ts          # Fetch provider（不变）
├── search-sogou.ts        # 搜狗 provider（不变）
├── search-duckduckgo.ts   # DuckDuckGo provider（不变）
├── search-deepseek.ts     # 新增：DeepSeek Search provider
└── index.ts               # group plugin：注册顺序与配置分发（修改）
```

测试与文档：

```text
tests/web-search-deepseek.spec.ts   # 新增：本地 HTTP mock，不调用真实 API
packages/web/README.md              # 更新 provider 表、配置与选路顺序
docs/architecture.md                # provider 表增加 search-deepseek.ts
cordis.yml                          # 如确认默认启用，则增加 deepseek 配置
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
| `site_name` / `date` / `authority` / `rerank_score` | 本轮不进入工具结果；后续证据链需要时再加可选字段 |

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

`index.ts` 中的注册顺序调整为：

```ts
if (config.search) {
  if (config.deepseek) {
    ctx.plugin(deepseek, {
      ...config.deepseek,
      maxResults: config.maxResults,
      timeoutMs: config.timeoutMs,
    })
  }
  ctx.plugin(sogou, ...)
  ctx.plugin(duckduckgo, ...)
}
```

`WebRuntime.search()` 会按注册顺序调用 `available()`，因此：

1. 有 DeepSeek key 时先用 DeepSeek；
2. 没有 key 时直接跳过，不产生请求；
3. DeepSeek 请求失败时，现有逻辑会继续尝试搜狗、DuckDuckGo。

### 4.2 配置

建议把 provider 专属配置放在嵌套块中，避免以后每加一个搜索 API 就在顶层增加一组字段：

```yaml
- name: '@coridis/web'
  config:
    search: true
    fetch: true
    maxResults: 5
    timeoutMs: 20000
    deepseek:
      apiKeyEnv: DEEPSEEK_API_KEY
      baseUrl: https://api.deepseek.com
```

- `deepseek` 块**存在才启用**；不写则只使用现有免费抓取 provider。
- `apiKeyEnv` 默认 `DEEPSEEK_API_KEY`，与 `@coridis/llm` 共用同一把 key，但搜索 provider 不注入 `ctx.llm`，保持两个 seam 独立。
- `baseUrl` 只填 origin；代码用它拼 `/v1/tools/search`。
- `timeoutMs` 和 `maxResults` 复用 group 配置，不在 provider 配置里重复。
- `count` 不单独配置；请求的 `limit` 优先，否则用 `maxResults`。

是否把 `deepseek` 块写进默认 `cordis.yml`，见第 9 节。写进去意味着：有 key 的用户默认走按次计费的 DeepSeek 搜索。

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

### 4.5 错误与回退

本轮不新增重试器，也不改 `WebRuntime` 的选路语义：

- 网络失败、超时、HTTP 错误都包装为 `WebError`，沿用现有 `ABORTED` / `TIMEOUT` / `HTTP_ERROR` 分类。
- 错误消息只包含状态码和 `query` 的必要信息，不包含 API key。
- provider 失败后由 `WebRuntime` 尝试下一个 provider；全部失败时抛出最后一个错误。
- 408、429、5xx 的重试与退避不放在 provider 内。后续如果要做，应统一放在 `ctx.web` 的选路层，避免每个 provider 重复实现。

## 5. 工具层是否需要改

不需要改 `web_search` 的 schema 或调用方式：

- 参数仍是 `query`、`limit`。
- 输出仍是标题、URL、摘要，并附带不可信内容提示。
- DeepSeek provider 的 `summary` 会通过现有 `snippet` 字段自然进入模型上下文。
- `web_fetch` 继续作为读取全文的入口。

只有一种情况需要改 `tools.ts`：确认要展示 `site_name`、`date`、`authority` 等来源元数据。建议留到证据链/引用功能一起做，届时在 `WebSearchSource` 增加可选字段，避免现在改一次、以后又改一次。

## 6. 测试

新增 `tests/web-search-deepseek.spec.ts`，用本地 HTTP server 模拟 DeepSeek，不调用真实 API：

1. **请求形状**：POST 路径、Bearer header、`query` / `count` / `need_content`；确认 `limit` 覆盖 `maxResults`，并夹在 1–50。
2. **结果映射**：`summary` 优先于 `snippet`；缺标题/非法 URL 的条目被丢弃；`site_name`、`date` 等字段不进入结果。
3. **空结果**：HTTP 200 + `results: []` 返回空 `sources`，不抛错。
4. **错误**：401 产生 `WebError`，消息不含 key；429/5xx 可被上层回退。
5. **启用与回退**：没有环境变量时 `available()` 为 false，`ctx.web.search()` 回退到搜狗；DeepSeek 成功时不会调用搜狗。
6. **取消/超时**：复用现有 provider 的测试方式，至少验证 abort 不会挂起。

保留现有 `tests/web.spec.ts` 的本地搜狗/抓取测试。真实 DeepSeek 请求只作为手动验证，不进入自动测试。

## 7. 影响范围

| 文件 | 改动 |
|---|---|
| `packages/web/src/search-deepseek.ts` | 新增 provider |
| `packages/web/src/index.ts` | 增加配置、导入和注册 |
| `packages/web/src/types.ts` | 本轮不变 |
| `packages/web/src/tools.ts` | 本轮不变 |
| `cordis.yml` | 视第 9 节决定是否默认启用 |
| `tests/web-search-deepseek.spec.ts` | 新增 |
| `packages/web/README.md` | 更新角色表、配置、选路与计费说明 |
| `docs/architecture.md` | provider 表增加一行 |
| `README.md` | 文档树增加本文件 |

## 8. 后续多种搜索 API 的接入方式

新增一个结构化搜索 API 时，只需要：

1. 新增 `search-<id>.ts`，实现 `WebSearchProvider`；
2. 在 `index.ts` 增加该 provider 的配置与 `ctx.plugin()`；
3. 决定它在注册顺序中的优先级；
4. 用同一个 `WebSearchResult` 映射标题、URL、摘要。

工具、agent loop、会话事件都不需要改。若第二个 API provider 出现，再把重复的 Bearer/JSON/超时/错误解析提取为 `search-api.ts`；只有一个 provider 时不提前抽象。

## 9. 需要确认的选择

1. **默认是否启用 DeepSeek Search？**  
   建议在默认 `cordis.yml` 中写入 `deepseek` 配置，让有 key 的用户直接使用；代价是每次成功搜索按 5 元/1,000 次计费。若希望默认零成本，则只在用户显式添加配置时启用。

2. **`summary` 还是 `snippet`？**  
   建议 `summary` 优先，信息量更适合模型；若更在意工具输出紧凑，则只用 `snippet`，让模型需要时再 `web_fetch`。

3. **是否同时接入 DeepSeek Fetch？**  
   同一个 API 还有 `/v1/tools/fetch`，返回 Markdown。建议本轮不做：现有 `web_fetch` 已可用，先验证 Search；Fetch 作为下一个独立 provider 接入。

4. **认证/余额错误是否应阻止回退？**  
   建议本轮保持“失败就试下一个 provider”，优先可用性；如果希望 401/402 直接暴露给用户，需要在 `WebRuntime` 增加不可回退错误分类，这会改变现有选路语义。

## 10. 本轮不做

- 不改 `web_search` / `web_fetch` 的 schema 与输出格式。
- 不请求网页正文（`need_content: false`）。
- 不做重试、退避、QPS 限流和结果缓存。
- 不展示 `site_name`、`date`、`authority`、`rerank_score`。
- 不接入 `ori_question`、`localization`。
- 不把 provider 放进 `src/plugins/` 参考副本。
