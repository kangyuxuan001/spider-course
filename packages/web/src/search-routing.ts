/**
 * 搜索 provider 的自适应排序。
 *
 * 纯内存、无 I/O：运行时把每次搜索的结果质量、延迟、失败和短窗抓取命中
 * 写入这里，下一次搜索前按分数重排。`fixed` 模式完全保留配置链顺序。
 *
 * @module @coridis/web/search-routing
 */

export type SearchRoutingMode = 'adaptive' | 'fixed'

export interface SearchRoutingConfig {
  readonly mode: SearchRoutingMode
  /** 搜索结果 URL 在这个窗口内被 web_fetch 成功抓取，才算命中。 */
  readonly hitWindowMs: number
  /** 每多少次搜索做一次探索轮转。 */
  readonly explorationEvery: number
  /** 统计超过这个时间未更新时回到初始值。 */
  readonly statsTtlMs: number
}

export const DEFAULT_SEARCH_ROUTING: SearchRoutingConfig = {
  mode: 'adaptive',
  hitWindowMs: 120_000,
  explorationEvery: 5,
  statsTtlMs: 600_000,
}

export interface SearchStats {
  quality: number
  hit: number
  speed: number
  failure: number
  updatedAt: number
}

interface RecentResult {
  readonly providerId: string
  readonly at: number
}

const ALPHA = 0.3
const MAX_RECENT = 200

// 分数权重：基线只做 tie-breaker，命中和质量才是主信号。
const W_BASELINE = 0.05
const W_QUALITY = 0.35
const W_HIT = 0.4
const W_SPEED = 0.1
const W_FAILURE = 0.25

const INITIAL_QUALITY = 0.5
const INITIAL_SPEED = 0.5

function ewma(previous: number, sample: number): number {
  return ALPHA * sample + (1 - ALPHA) * previous
}

function normalizeUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    url.hash = ''
    return url.href
  } catch {
    return undefined
  }
}

export class SearchRouter {
  private readonly config: SearchRoutingConfig
  private readonly stats = new Map<string, SearchStats>()
  private readonly recent = new Map<string, RecentResult>()
  private sequence = 0

  constructor(
    config: Partial<SearchRoutingConfig> = {},
    private readonly now: () => number = () => Date.now(),
  ) {
    this.config = {
      mode: config.mode ?? DEFAULT_SEARCH_ROUTING.mode,
      hitWindowMs: config.hitWindowMs ?? DEFAULT_SEARCH_ROUTING.hitWindowMs,
      explorationEvery: Math.max(1, config.explorationEvery ?? DEFAULT_SEARCH_ROUTING.explorationEvery),
      statsTtlMs: config.statsTtlMs ?? DEFAULT_SEARCH_ROUTING.statsTtlMs,
    }
  }

  /** 一次成功搜索：记录质量与延迟，并清除失败趋势。 */
  observeSuccess(
    id: string,
    valid: number,
    requested: number,
    latencyMs: number,
    timeoutMs: number,
  ): void {
    const stats = this.statsFor(id)
    const coverage = Math.min(1, valid / Math.max(1, requested))
    const speed = Math.min(1, Math.max(0, 1 - latencyMs / Math.max(1, timeoutMs)))
    // 空结果直接归零，避免被 EWMA 平滑掉；有结果再按覆盖率累积。
    stats.quality = valid === 0 ? 0 : ewma(stats.quality, 0.5 + 0.5 * coverage)
    stats.speed = ewma(stats.speed, speed)
    stats.failure = ewma(stats.failure, 0)
    stats.updatedAt = this.now()
  }

  /** 一次硬失败（会冷却的那类）；请求本身的问题不调用。 */
  observeFailure(id: string): void {
    const stats = this.statsFor(id)
    stats.failure = ewma(stats.failure, 1)
    stats.updatedAt = this.now()
  }

  /** 记录一次搜索返回的 URL，供后续 web_fetch 命中关联。 */
  noteResults(providerId: string, urls: readonly string[]): void {
    const now = this.now()
    for (const value of urls) {
      const key = normalizeUrl(value)
      if (!key) continue
      this.recent.set(key, { providerId, at: now })
    }
    this.pruneRecent(now)
  }

  /** web_fetch 成功后调用；窗口内的匹配会给对应 provider 加一次命中。 */
  noteFetchSuccess(urls: readonly string[]): void {
    const now = this.now()
    for (const value of urls) {
      const key = normalizeUrl(value)
      if (!key) continue
      const entry = this.recent.get(key)
      if (!entry) continue
      this.recent.delete(key)
      if (now - entry.at > this.config.hitWindowMs) continue
      const stats = this.statsFor(entry.providerId)
      stats.hit = ewma(stats.hit, 1)
      stats.updatedAt = now
    }
  }

  /** 按配置顺序传入候选 id，返回本次尝试顺序。 */
  order(ids: readonly string[]): string[] {
    if (this.config.mode === 'fixed' || ids.length < 2) return [...ids]

    this.sequence += 1
    const n = ids.length
    const rank = new Map(ids.map((id, index) => [id, index]))
    const score = new Map(
      ids.map((id, index) => [id, this.scoreOf(id, (n - 1 - index) / (n - 1))]),
    )
    const byScore = (a: string, b: string): number =>
      score.get(b)! - score.get(a)! || rank.get(a)! - rank.get(b)!

    if (this.sequence % this.config.explorationEvery === 0) {
      const start = Math.floor(this.sequence / this.config.explorationEvery) % n
      const rotated = [...ids.slice(start), ...ids.slice(0, start)]
      const first = rotated.shift()!
      rotated.sort(byScore)
      return [first, ...rotated]
    }

    return [...ids].sort(byScore)
  }

  /** 只读快照，用于测试与调试。 */
  snapshot(id: string): Readonly<SearchStats> | undefined {
    return this.stats.has(id) ? { ...this.statsFor(id) } : undefined
  }

  remove(id: string): void {
    this.stats.delete(id)
    for (const [key, entry] of this.recent) {
      if (entry.providerId === id) this.recent.delete(key)
    }
  }

  private scoreOf(id: string, baseline: number): number {
    const stats = this.statsFor(id)
    return (
      W_BASELINE * baseline +
      W_QUALITY * stats.quality +
      W_HIT * stats.hit +
      W_SPEED * stats.speed -
      W_FAILURE * stats.failure
    )
  }

  private statsFor(id: string): SearchStats {
    const now = this.now()
    const current = this.stats.get(id)
    if (current && now - current.updatedAt <= this.config.statsTtlMs) return current
    const fresh: SearchStats = {
      quality: INITIAL_QUALITY,
      hit: 0,
      speed: INITIAL_SPEED,
      failure: 0,
      updatedAt: now,
    }
    this.stats.set(id, fresh)
    return fresh
  }

  private pruneRecent(now: number): void {
    for (const [key, entry] of this.recent) {
      if (now - entry.at > this.config.hitWindowMs) this.recent.delete(key)
    }
    while (this.recent.size > MAX_RECENT) {
      let oldestKey: string | undefined
      let oldestAt = Number.POSITIVE_INFINITY
      for (const [key, entry] of this.recent) {
        if (entry.at < oldestAt) {
          oldestAt = entry.at
          oldestKey = key
        }
      }
      if (!oldestKey) return
      this.recent.delete(oldestKey)
    }
  }
}
