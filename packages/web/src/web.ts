/**
 * Web seam：`ctx.web`。
 *
 * 只保存 provider 注册表与选路，不含任何 HTTP / HTML 逻辑；provider 在
 * `http-fetch.ts`、`search-*.ts`，consumer 在 `tools.ts`。
 * 搜索顺序由 `search-routing.ts` 按近期表现调整。
 *
 * @module @coridis/web/web
 */

import { Context, Service } from 'cordis'
import { SearchRouter, type SearchRoutingConfig, type SearchStats } from './search-routing.ts'
import { WebError } from './types.ts'
import type {
  WebFetchProvider,
  WebFetchRequest,
  WebFetchResult,
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from './types.ts'

declare module 'cordis' {
  interface Context {
    web: WebRuntime
  }
}

const COOLDOWN_MS = 60_000

/**
 * 失败后是否让 provider 冷却。请求本身的问题（400/404/413/422、空查询、
 * 非法 URL）只换源，不惩罚 provider；取消则终止整条链，由调用方处理。
 * `perUrl` 用于抓取：403 是目标站点策略，不是 provider 故障。
 */
function shouldCooldown(error: unknown, perUrl = false): boolean {
  if (!(error instanceof WebError)) return true
  if (perUrl) {
    // 抓取失败多半是目标站点的问题（反爬、超时、解析不到正文），只换源不惩罚 provider；
    // 只有 provider 自身的认证/余额/限流错误才冷却，避免一个坏站点把整条抓取链打死。
    return (
      error.code === 'HTTP_ERROR' &&
      (error.status === 401 || error.status === 402 || error.status === 429 || error.status === 432)
    )
  }
  switch (error.code) {
    case 'ABORTED':
    case 'INVALID_QUERY':
    case 'INVALID_URL':
    case 'UNSUPPORTED_SCHEME':
    case 'NO_PROVIDER':
    case 'NOT_IMPLEMENTED':
      return false
    case 'HTTP_ERROR':
      if (
        error.status === 400 ||
        error.status === 404 ||
        error.status === 413 ||
        error.status === 422
      ) {
        return false
      }
      return !(perUrl && error.status === 403)
    default:
      return true
  }
}

export interface WebRuntimeConfig {
  readonly routing?: Partial<SearchRoutingConfig>
  /** 质量采样用的期望条数，应与 group 的 maxResults 一致。 */
  readonly maxResults?: number
  /** 延迟归一化的分母，应与 group 的 timeoutMs 一致。 */
  readonly timeoutMs?: number
  /** 为 true 时并行查询所有可用搜索 provider，按轮转顺序合并去重结果。 */
  readonly merge?: boolean
}

export class WebRuntime extends Service {
  private readonly searchProviders: WebSearchProvider[] = []
  private readonly fetchProviders: WebFetchProvider[] = []
  // 搜索与抓取各自冷却，避免同名 provider（如 deepseek）互相影响。
  private readonly searchCooldownUntil = new Map<string, number>()
  private readonly fetchCooldownUntil = new Map<string, number>()
  private readonly router: SearchRouter
  private readonly maxResults: number
  private readonly timeoutMs: number
  private readonly merge: boolean

  constructor(ctx: Context, config: WebRuntimeConfig = {}) {
    super(ctx, 'web')
    this.router = new SearchRouter(config.routing)
    this.maxResults = config.maxResults ?? 5
    this.timeoutMs = config.timeoutMs ?? 20_000
    this.merge = config.merge ?? false
  }

  /** 注册搜索 provider；返回精确的 disposer。 */
  registerSearch(provider: WebSearchProvider): () => void {
    if (this.searchProviders.some((entry) => entry.id === provider.id)) {
      throw new Error(`@coridis/web: search provider '${provider.id}' is already registered`)
    }
    this.searchProviders.push(provider)
    return () => {
      const index = this.searchProviders.indexOf(provider)
      if (index >= 0) this.searchProviders.splice(index, 1)
      this.router.remove(provider.id)
    }
  }

  /** 注册抓取 provider；返回精确的 disposer。 */
  registerFetch(provider: WebFetchProvider): () => void {
    if (this.fetchProviders.some((entry) => entry.id === provider.id)) {
      throw new Error(`@coridis/web: fetch provider '${provider.id}' is already registered`)
    }
    this.fetchProviders.push(provider)
    return () => {
      const index = this.fetchProviders.indexOf(provider)
      if (index >= 0) this.fetchProviders.splice(index, 1)
    }
  }

  async search(request: WebSearchRequest): Promise<WebSearchResult> {
    request.signal?.throwIfAborted()

    const candidates: WebSearchProvider[] = []
    for (const provider of this.searchProviders) {
      if (!(await provider.available())) continue
      if ((this.searchCooldownUntil.get(provider.id) ?? 0) > Date.now()) continue
      candidates.push(provider)
    }

    const byId = new Map(candidates.map((provider) => [provider.id, provider]))
    // 以组配置为分母，避免不同 provider 的 max_results 上限差异影响质量分。
    const requested = Math.max(1, Math.min(request.limit ?? this.maxResults, this.maxResults))
    if (this.merge) return this.mergedSearch(request, candidates, requested)
    let failure: unknown

    for (const id of this.router.order(candidates.map((provider) => provider.id))) {
      const provider = byId.get(id)!
      const started = Date.now()
      try {
        const result = await provider.search(request)
        this.searchCooldownUntil.delete(id)
        this.router.observeSuccess(
          id,
          result.sources.length,
          requested,
          Date.now() - started,
          this.timeoutMs,
        )
        this.router.noteResults(id, result.sources.map((source) => source.url))
        return result
      } catch (error) {
        if (error instanceof WebError && error.code === 'ABORTED') throw error
        failure = error
        if (shouldCooldown(error)) {
          this.searchCooldownUntil.set(id, Date.now() + COOLDOWN_MS)
          this.router.observeFailure(id)
        }
      }
    }
    throw failure ?? new WebError('NO_PROVIDER', '@coridis/web: no search provider available')
  }

  /** 并行查询所有可用 provider，按注册顺序轮转合并并去重，总数不超过请求的 limit。 */
  private async mergedSearch(
    request: WebSearchRequest,
    candidates: readonly WebSearchProvider[],
    requested: number,
  ): Promise<WebSearchResult> {
    const target = Math.max(1, Math.trunc(request.limit ?? this.maxResults))
    const outcomes = await Promise.all(
      candidates.map(async (provider) => {
        const started = Date.now()
        try {
          const result = await provider.search(request)
          return { provider, ok: true as const, result, elapsed: Date.now() - started }
        } catch (error) {
          return { provider, ok: false as const, error, elapsed: Date.now() - started }
        }
      }),
    )

    let failure: unknown
    const lists: (readonly WebSearchSource[])[] = []
    for (const outcome of outcomes) {
      const id = outcome.provider.id
      if (outcome.ok) {
        this.searchCooldownUntil.delete(id)
        this.router.observeSuccess(
          id,
          outcome.result.sources.length,
          requested,
          outcome.elapsed,
          this.timeoutMs,
        )
        this.router.noteResults(id, outcome.result.sources.map((source) => source.url))
        lists.push(outcome.result.sources)
      } else {
        if (outcome.error instanceof WebError && outcome.error.code === 'ABORTED') {
          throw outcome.error
        }
        failure ??= outcome.error
        if (shouldCooldown(outcome.error)) {
          this.searchCooldownUntil.set(id, Date.now() + COOLDOWN_MS)
          this.router.observeFailure(id)
        }
      }
    }

    if (!lists.length) {
      throw failure ?? new WebError('NO_PROVIDER', '@coridis/web: no search provider available')
    }

    const merged: WebSearchSource[] = []
    const seen = new Set<string>()
    for (let index = 0; merged.length < target; index += 1) {
      let progressed = false
      for (const list of lists) {
        const source = list[index]
        if (!source) continue
        progressed = true
        if (seen.has(source.url)) continue
        seen.add(source.url)
        merged.push(source)
        if (merged.length >= target) break
      }
      if (!progressed) break
    }
    return { query: request.query, sources: merged }
  }

  async fetch(request: WebFetchRequest): Promise<WebFetchResult> {
    request.signal?.throwIfAborted()
    let providers = this.fetchProviders
    if (request.provider) {
      const chosen = this.fetchProviders.find((entry) => entry.id === request.provider)
      if (!chosen) {
        throw new WebError('NO_PROVIDER', `@coridis/web: unknown fetch provider '${request.provider}'`)
      }
      // 显式换源仍遵守冷却；冷却中则回退到正常链，避免对 429 等失败源反复重试。
      if ((this.fetchCooldownUntil.get(chosen.id) ?? 0) <= Date.now()) providers = [chosen]
    }

    let failure: unknown
    for (const provider of providers) {
      if (!(await provider.available())) continue
      if ((this.fetchCooldownUntil.get(provider.id) ?? 0) > Date.now()) continue
      try {
        const result = await provider.fetch(request)
        this.fetchCooldownUntil.delete(provider.id)
        this.router.noteFetchSuccess([request.url, result.url])
        return {
          ...result,
          provider: provider.id,
          alternatives: this.fetchProviders
            .filter((entry) => entry.id !== provider.id)
            .map((entry) => entry.id),
        }
      } catch (error) {
        if (error instanceof WebError && error.code === 'ABORTED') throw error
        failure = error
        if (shouldCooldown(error, true)) {
          this.fetchCooldownUntil.set(provider.id, Date.now() + COOLDOWN_MS)
        }
      }
    }
    if (failure === undefined) {
      const waits = providers
        .map((provider) => (this.fetchCooldownUntil.get(provider.id) ?? 0) - Date.now())
        .filter((ms) => ms > 0)
      const retry = waits.length ? `（抓取源冷却中，约 ${Math.ceil(Math.min(...waits) / 1000)} 秒后重试）` : ''
      throw new WebError('NO_PROVIDER', `@coridis/web: no fetch provider available${retry}`)
    }
    throw failure
  }

  searchReady(): boolean {
    return this.searchProviders.length > 0
  }

  fetchReady(): boolean {
    return this.fetchProviders.length > 0
  }

  /** 只读路由统计，用于测试与调试。 */
  searchStats(id: string): Readonly<SearchStats> | undefined {
    return this.router.snapshot(id)
  }
}
