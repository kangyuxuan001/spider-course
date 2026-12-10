# Tavily 搜索 provider 与自适应路由设计（讨论稿）

> 状态：已实现（2026-11-26）。Tavily provider、自适应排序、短窗抓取命中与配置均已落地；默认 `searchRouting.mode: adaptive`。
>
> 目标：在现有 `@coridis/web` 的搜索 provider 链上接入 Tavily，并让 `ctx.web.search()` 根据检索质量和后续工具调用命中情况动态调整 provider 优先级。
>
> 关联：[web-search-design.md](web-search-design.md)、[`@coridis/web`](../packages/web/README.md)、[architecture.md](architecture.md)。
>
> 参考：[Tavily Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search.md)、[Tavily Rate Limits](https://docs.tavily.com/documentation/rate-limits.md)、[Tavily Keyless](https://docs.tavily.com/documentation/keyless.md)。

## 1. 结论先行

- **不新建包，也不新增工具名。** 在 `packages/web/src/` 增加 `search-tavily.ts`，注册到现有 `ctx.web`；`web_search`、agent loop、会话事件都不改。
- **Tavily 是链中的一个普通 provider。** 由 `searchProviders` 显式启用并决定初始顺序；缺 `TAVILY_API_KEY` 时 `available() === false`，自动跳过。
- **动态优先级只重排已配置的 provider。** 配置链仍是白名单和基线顺序，路由不会引入未配置的来源，也不会绕过冷却或可用性检查。
- **判断“质量”的信号必须可观测。** 使用：有效结果数、请求成功率、延迟，以及“搜索结果 URL 在短时间内被 `web_fetch` 成功抓取”的命中。不读取模型意图，不做 query 分类。
- **状态只在进程内。** 不持久化、不跨进程共享、不引入 ML；重启后回到基线顺序。
- **保留逃生开关。** `searchRouting.mode` 支持 `fixed`，完全保持现有行为；默认建议 `adaptive`。

本轮先做 Tavily provider（第一阶段），再加自适应路由（第二阶段）。两阶段都有独立测试和回滚点。

## 2. Tavily API 的关键事实

| 项 | 值 |
|---|---|
| Endpoint | `POST https://api.tavily.com/search` |
| 鉴权 | `Authorization: Bearer tvly-...`；也支持无 key 的 keyless 模式 |
| 请求格式 | JSON |
| 计费 | 按 credit：`basic` / `fast` / `ultra-fast` 1 credit，`advanced` 2 credits；免费账号 1,000 credits/月 |
| 限速 | 免费 100 RPM；付费 1,000–1,500 RPM；按账号/组织共享 |
| 结果特点 | 已排序、带 `score`、`content` 为适合 LLM 的摘要片段 |

本设计只使用搜索接口，不使用 Tavily Extract / Crawl / Research；正文仍由 `web_fetch` 负责。

### 2.1 请求字段

| 字段 | 本设计用法 |
|---|---|
| `query` | 原样传递，去首尾空白；空查询在 provider 侧拒绝 |
| `max_results` | `clamp(request.limit ?? config.maxResults, 1, 20)` |
| `search_depth` | 配置项，默认 `basic`；可选 `fast` / `ultra-fast` / `advanced` |
| `topic` | 固定 `general` |
| `chunks_per_source` | 固定 `1`，控制单条结果长度，避免一次搜索塞入过多正文 |
| `include_answer` | 不传（默认 false），不生成额外答案 |
| `include_raw_content` | 不传（默认 false），正文交给 `web_fetch` |

请求体示例：

```json
{
  "query": "cordis plugin service",
  "max_results": 5,
  "search_depth": "basic",
  "topic": "general",
  "chunks_per_source": 1
}
```

### 2.2 响应字段

```json
{
  "query": "...",
  "results": [
    {
      "title": "Example",
      "url": "https://example.com/a",
      "content": "clean LLM-ready snippet",
      "score": 0.81
    }
  ],
  "response_time": 0.42,
  "request_id": "..."
}
```

映射规则：

- `title` → `WebSearchSource.title`，缺失则丢弃该条。
- `url` → `WebSearchSource.url`，只接受 http(s)，否则丢弃。
- `content` → `WebSearchSource.snippet`，去首尾空白；超过 2,000 字符时截断。
- 不使用 `score`、`answer`、`raw_content`、`images`：`score` 只在 Tavily 内部有，不能跨 provider 比较，避免偏袒。
- `results` 为空是正常成功，返回 `{ query, sources: [] }`，不抛 `PARSE`。

### 2.3 错误与冷却

| Tavily 状态 | `WebError` | 是否冷却 |
|---|---|---|
| 400 / 422 | `HTTP_ERROR` + `status` | 否，请求本身的问题 |
| 401 | `HTTP_ERROR` + `status` | 是，key 无效 |
| 429 | `HTTP_ERROR` + `status` | 是，限速 |
| 432 / 433 / 434 | `HTTP_ERROR` + `status` | 是，额度、套餐或容量问题 |
| 5xx | `HTTP_ERROR` + `status` | 是 |
| 网络错误 / 非 JSON / 缺 `results` | `HTTP_ERROR` / `PARSE` | 是 |
| 用户取消 | `ABORTED` | 否，立即终止整条链 |
| 超时 | `TIMEOUT` | 是 |

现有 `shouldCooldown()` 需要补一条：`HTTP 422` 与 400/404/413 一样视为请求问题，不冷却。

`Retry-After` 本轮不解析，冷却仍固定 60 秒；需要更精细的退避时再单独做。

### 2.4 Keyless

Tavily 支持不带 key 的 `X-Tavily-Access-Mode: keyless`，有独立的免费限速。本设计**不启用** keyless：

- 是否使用外部免费额度应由使用者显式选择，避免“没配 key 却产生网络请求”。
- 与现有 DeepSeek provider 的 `available()` 语义保持一致。
- 后续可作为 `tavily.keyless: true` 的独立选项加入，不影响 provider 接口。

## 3. Tavily provider 设计

### 3.1 文件与接口

新增 `packages/web/src/search-tavily.ts`，结构与 [search-deepseek.ts](../packages/web/src/search-deepseek.ts) 对齐：

```ts
export const name = 'web-search-tavily'
export const inject = ['web']

export interface TavilyConfig {
  apiKeyEnv: string
  baseUrl: string
  timeoutMs: number
  maxResults: number
  searchDepth: 'basic' | 'fast' | 'ultra-fast' | 'advanced'
}

export class TavilySearchProvider implements WebSearchProvider {
  readonly id = 'tavily'
  available(): boolean
  async search(request: WebSearchRequest): Promise<WebSearchResult>
}

export function apply(ctx: Context, config: TavilyConfig): void {
  const provider = new TavilySearchProvider(config)
  ctx.effect(() => ctx.web.registerSearch(provider))
}
```

要点：

- `available()`：`TAVILY_API_KEY` 非空才为 true。
- URL 拼接：`new URL('/search', baseUrl)`，默认 `https://api.tavily.com`。
- 超时与取消：`AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)])`。
- 错误消息不含 key。
- 请求体只包含 2.1 列出的字段。

### 3.2 配置

```yaml
- name: '@coridis/web'
  config:
    searchProviders:
      - deepseek
      - tavily
      - sogou
      - duckduckgo
    tavily:
      apiKeyEnv: TAVILY_API_KEY
      baseUrl: https://api.tavily.com
      searchDepth: basic
    deepseek:
      apiKeyEnv: DEEPSEEK_API_KEY
      baseUrl: https://api.deepseek.com
```

- `tavily` 块只在 `tavily` 列入链时生效。
- `timeoutMs`、`maxResults` 复用 group 配置。
- 未配置 `TAVILY_API_KEY` 时 provider 注册但不发起请求，链自动落到下一个。

### 3.3 测试

新增 `tests/web-search-tavily.spec.ts`，用本地 HTTP mock：

1. 请求形状：POST `/search`、Bearer、`query` / `max_results` / `search_depth` / `chunks_per_source` / `topic`。
2. 结果映射：`content` → `snippet`；缺 title、非法 URL 的条目被丢弃；`score` 等字段不进入结果。
3. 空结果正常成功。
4. 400 / 422 不冷却；401 / 429 / 432 / 5xx 带 `status` 并可冷却。
5. 缺 key 时 `available()` 为 false，`search()` 抛 `NO_PROVIDER`。
6. 错误消息不含 key。

链顺序、冷却、取消的通用行为已有测试，不重复。

## 4. 自适应优先级

### 4.1 目标与非目标

目标：

- 同一请求失败时继续换源（现有行为不变）。
- 根据近期表现，让更可能返回有用结果的 provider 排在前面。
- 搜索结果“看起来有结果”不等于“对任务有用”；把后续 `web_fetch` 的成功当作强正向信号。
- 行为可解释、可测试、可关闭。

非目标：

- 不按 query 类型调用不同 provider（不做分类器）。
- 不跨 provider 合并结果。
- 不在同一请求内因“空结果”而重试其他 provider（当前空结果是成功，重试会产生额外费用）。
- 不持久化学习结果，不做多进程协调。
- 不引入成本权重（DeepSeek/Tavily 付费，搜狗/DDG 免费）；后续可加。

### 4.2 硬约束

任何排序都必须满足：

1. 候选集只来自 `searchProviders` 配置链。
2. `available() === false` 的 provider 不参与。
3. 仍在冷却期的 provider 不参与。
4. `ABORTED` 立即终止整条链，不继续。
5. 排序只决定尝试顺序，不改变“第一个成功即返回”的语义。

### 4.3 信号

| 信号 | 采样方式 | 作用 |
|---|---|---|
| 结果质量 | 空结果直接记 0；非空为 `0.5 + 0.5 * min(validSources / requested, 1)`，再取 EWMA；`requested = min(limit, maxResults)` | 空结果立刻降权；有结果时按覆盖率加分，且不受各 provider 条数上限差异影响 |
| 检索命中 | 搜索返回的 URL 在 `hitWindowMs` 内被 `web_fetch` 成功抓取，记 1 分 | 强正向信号，说明结果可读、可继续使用 |
| 延迟 | `1 - min(latencyMs / timeoutMs, 1)` | 同质量下偏好更快的 provider |
| 失败 | 硬失败记 1，成功记 0（请求本身问题除外） | 近期不稳定的 provider 降权 |

“短时间检索命中”的精确定义：

> `ctx.web.search()` 成功后，把返回的 URL 连同 provider id 和当前时间写入短期表；在 `hitWindowMs`（默认 120 秒）内，`ctx.web.fetch()` 对同一个 URL 成功返回，即记一次命中。

补充规则：

- 只对 `web_fetch` 成功计命中；抓取失败可能是站点问题，不惩罚搜索 provider。
- 不做“未抓取 = 负分”：模型可能只读 snippet 就回答，这是正常行为。
- URL 规范化：去掉 fragment，保留其余部分；同一 URL 被多个 provider 返回时，以最近一次搜索结果为准。
- 命中后立即从短期表移除，避免重复计分。
- 短期表上限 200 条，按时间淘汰。

### 4.4 状态

每个 provider 维护一份进程内统计：

```ts
interface SearchStats {
  quality: number    // EWMA，初始 0.5
  hit: number        // EWMA，初始 0
  speed: number      // EWMA，初始 0.5
  failure: number    // EWMA，初始 0
  updatedAt: number
}
```

- EWMA 系数 `α = 0.3`，约等于最近 3–4 次观测的权重。
- `hit` 只在命中时更新为 1；没有命中不写入 0。
- 统计超过 `statsTtlMs`（默认 10 分钟）未更新时，按初始值重置；长时间空闲后回到基线。
- 状态按 provider id 存储；provider 卸载时清除。

### 4.5 打分

```
baseline = candidateCount === 1 ? 1 : (candidateCount - 1 - candidateIndex) / (candidateCount - 1)
score    = 0.05 * baseline
         + 0.35 * quality
         + 0.40 * hit
         + 0.10 * speed
         - 0.25 * failure
```

`candidateIndex` 是本次候选集（已过滤不可用/冷却）里按配置链的顺序，不是完整链的下标。

- `baseline` 只做无数据时的 tie-breaker，不压过一条“空结果”证据。
- 权重是起点，不是最终值；调参只改常量，不改接口。
- `hit` 权重最高：能抓到正文的结果比“返回条数多”更有价值。
- 空结果把 `quality` 直接置 0，保证下一次搜索能换到有结果的 provider，而不是被 EWMA 慢慢稀释。

### 4.6 选择顺序

每个 `ctx.web.search()` 调用开始时：

1. 计算候选集（配置链 ∩ available ∩ 不在冷却）。
2. `mode === 'fixed'`：按基线顺序，行为与现在完全一致。
3. `mode === 'adaptive'`：
   - 每 `explorationEvery`（默认 5）次搜索做一次探索：从基线顺序的下一个 provider 开始轮转，剩余候选按分数排序。这样长期排在后面的 provider 也能获得样本，不会饿死。
   - 其余搜索按 `score` 降序；同分按基线顺序。
4. 按排序后的顺序逐个尝试，第一个成功即返回。
5. 失败：按现有规则冷却并记录 `failure`；继续下一个。
6. 空结果：立即返回，记 `quality = 0`；下一次搜索会因分数下降而自然换序。

探索是确定性的，不用随机数，测试可复现。

### 4.7 配置

```yaml
searchRouting:
  mode: adaptive   # adaptive | fixed
```

默认值为 `adaptive`，`fixed` 保留为逃生开关。首版只暴露 `mode`。以下常量留在代码里，需要调优时再提升为配置：

| 常量 | 默认值 |
|---|---|
| `hitWindowMs` | 120,000 |
| `explorationEvery` | 5 |
| `statsTtlMs` | 600,000 |
| EWMA `α` | 0.3 |

### 4.8 可观测性

本轮不改变模型可见输出，也不新增工具参数。已提供：

- `WebRuntime.searchStats(id)` 返回只读快照，供测试和调试使用。
- 尚未新增 `web/search-selection` 事件；需要线上观测时再加，携带候选顺序、分数和最终 provider。

## 5. 影响范围

| 文件 | 改动 |
|---|---|
| `packages/web/src/search-tavily.ts` | 新增 Tavily provider |
| `packages/web/src/search-routing.ts` | 新增纯打分/排序模块（无 I/O） |
| `packages/web/src/index.ts` | 增加 `tavily` 配置、工厂、导出；接入 `searchRouting.mode` |
| `packages/web/src/web.ts` | 用 router 选序；记录质量/延迟/失败；记录 `web_fetch` 命中；422 不冷却 |
| `packages/web/src/types.ts` | 不改；`WebSearchResult` 对模型保持原样 |
| `packages/web/src/tools.ts` | 不改 |
| `packages/web/src/http-fetch.ts` | 不改 |
| `agent.cordis.yml` | `searchProviders` 加入 `tavily`，并增加 `tavily` 配置块 |
| `.env.example` | 增加 `TAVILY_API_KEY=` 空占位 |
| `tests/web-search-tavily.spec.ts` | 新增 provider 测试 |
| `tests/web-search-routing.spec.ts` | 新增路由测试（假时钟、假 provider） |
| `packages/web/README.md`、`docs/architecture.md` | provider 表、配置与路由说明 |

## 6. 测试计划

Provider：

- 见 3.3。

路由（不访问网络）：

1. 空结果使 provider 降权：A 返回空、B 有结果，下一次 B 排前。
2. 短窗命中使 provider 升权：A 返回 URL，随后 `web_fetch` 成功，下一次 A 排前。
3. 超出 `hitWindowMs` 的抓取不计命中。
4. 冷却优先于分数：高分 provider 在冷却期仍被跳过。
5. 探索轮转：每 `explorationEvery` 次触发一次，长期低分的 provider 仍会被尝试。
6. 统计 TTL：超过 10 分钟后回到基线。
7. `mode: fixed` 下顺序与当前实现一致。
8. `ABORTED` 仍立即终止，不记录失败冷却。
9. 新 provider 注册/卸载不会污染其他 provider 的统计。

时钟通过注入 `now()` 或 `vi.useFakeTimers()` 控制，避免测试等待。

## 7. 实施顺序

| 阶段 | 内容 | 状态 |
|---|---|---|
| P1 | `search-tavily.ts` + 测试 + 文档 | 已完成 |
| P2 | `search-routing.ts` + `web.ts` 接入；`fixed` 模式可回退 | 已完成 |
| P3 | 默认 `adaptive`，补路由测试 | 已完成 |
| P4 | 用真实查询观察并微调权重与窗口 | 未做 |

如果 P2 的实现超过约 150 行，就把打分与短期命中表放在独立模块；否则直接留在 `web.ts`，避免为空泛的扩展性加文件。

## 8. 风险与边界

- **排序会变**：同一进程内，同样输入可能因历史表现选择不同 provider。`fixed` 模式是逃生开关。
- **冷启动**：没有统计时完全按配置顺序，行为可预测。
- **质量指标是代理**：结果多不等于结果好；短窗抓取命中是更强的信号，但仍不是“答案正确”。不要把它宣传成学习或因果推断。
- **付费 provider 可能被提权**：DeepSeek/Tavily 计费，搜狗/DDG 免费。本轮不做成本权重；如果需要，后续在 score 里加成本项或按预算禁用。
- **Tavily 额度**：免费 1,000 credits/月，`advanced` 双倍消耗；默认 `basic`。
- **HTML provider 不稳定**：验证码/改版会表现为失败，路由会自然降权；冷却仍生效。
- **空结果不换源**：这是现有语义，避免一次查询产生多次计费；如果产品要求“空结果也换源”，需要单独开关。
- **无持久化**：重启清零；多进程之间不共享统计。

## 9. 本轮不做

- 不接入 Tavily Extract / Crawl / Research，正文仍交给 `web_fetch`。
- 不启用 keyless 模式。
- 不做 query 分类、意图识别、模型反馈评分。
- 不做跨 provider 结果合并、去重和重排。
- 不做成本预算、QPS 控制、指数退避和 `Retry-After` 解析。
- 不持久化统计，不做后台健康检查。
- 不展示 provider 名称或分数给模型。

## 10. 已确认与待观察

已确认：

1. `searchRouting.mode` 默认 `adaptive`，`fixed` 作为逃生开关。
2. 空结果直接把该 provider 的 `quality` 置 0，下一次搜索就能换源。
3. 短窗命中按 URL 匹配，抓取成功才算命中，未抓取不计负分。

待观察：

1. 120 秒命中窗口是否覆盖真实工具调用节奏；需要时再提升为配置项。
2. 权重与 EWMA 系数是否适合真实查询分布；先用真实流量观察，不引入持久化。
3. 是否加入成本权重，避免免费 provider 被永远排在付费 provider 之后。
4. Tavily 默认 `search_depth: basic` 是否够用；`advanced` 质量更高但消耗双倍 credits、延迟更大。
