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
} from './types.ts'

declare module 'cordis' {
  interface Context {
    web: WebRuntime
  }
}

const COOLDOWN_MS = 60_000

// 登录墙、验证码和 JS 空壳常见的短文本；长页面不判定，避免误伤正文里的“登录”。
const UNUSABLE_PATTERN =
  /(?:验证码|安全验证|滑动验证|请登录|登录后|登录以继续|扫码登录|captcha|enable javascript|javascript is disabled|access denied|unusual traffic|robot check|sign in to continue|log in to continue)/i

function usableFetch(result: WebFetchResult): boolean {
  const text = result.text.trim()
  if (!text) return false
  if (text.length > 2000) return true
  return !UNUSABLE_PATTERN.test(`${result.title ?? ''}\n${text.slice(0, 800)}`)
}

/**
 * 失败后是否让 provider 冷却。请求本身的问题（400/404/413/422、空查询、
 * 非法 URL）只换源，不惩罚 provider；取消则终止整条链，由调用方处理。
 * `perUrl` 用于抓取：403 是目标站点策略，不是 provider 故障。
 */
function shouldCooldown(error: unknown, perUrl = false): boolean {
  if (!(error instanceof WebError)) return true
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

  constructor(ctx: Context, config: WebRuntimeConfig = {}) {
    super(ctx, 'web')
    this.router = new SearchRouter(config.routing)
    this.maxResults = config.maxResults ?? 5
    this.timeoutMs = config.timeoutMs ?? 20_000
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

  async fetch(request: WebFetchRequest): Promise<WebFetchResult> {
    request.signal?.throwIfAborted()
    let first: WebFetchResult | undefined
    let failure: unknown
    for (const provider of this.fetchProviders) {
      if (!(await provider.available())) continue
      if ((this.fetchCooldownUntil.get(provider.id) ?? 0) > Date.now()) continue
      try {
        const result = await provider.fetch(request)
        this.fetchCooldownUntil.delete(provider.id)
        if (usableFetch(result)) {
          this.router.noteFetchSuccess([request.url, result.url])
          return result
        }
        first ??= result
      } catch (error) {
        if (error instanceof WebError && error.code === 'ABORTED') throw error
        failure = error
        if (shouldCooldown(error, true)) {
          this.fetchCooldownUntil.set(provider.id, Date.now() + COOLDOWN_MS)
        }
      }
    }
    if (first) return first
    throw failure ?? new WebError('NO_PROVIDER', '@coridis/web: no fetch provider available')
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
