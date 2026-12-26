/**
 * Web 能力的公共类型与错误。
 *
 * provider 只实现 `search` / `fetch` 中的一个；`ctx.web` 负责选路。
 *
 * @module @coridis/web/types
 */

export type WebErrorCode =
  | 'INVALID_URL'
  | 'INVALID_QUERY'
  | 'UNSUPPORTED_SCHEME'
  | 'HTTP_ERROR'
  | 'TIMEOUT'
  | 'TOO_LARGE'
  | 'PARSE'
  | 'NO_PROVIDER'
  | 'ABORTED'
  | 'NOT_IMPLEMENTED'

export interface WebErrorOptions extends ErrorOptions {
  /** 上游 HTTP 状态码；用于区分 400 与 429 等是否冷却。 */
  readonly status?: number
}

export class WebError extends Error {
  readonly status?: number

  constructor(
    readonly code: WebErrorCode,
    message: string,
    options?: WebErrorOptions,
  ) {
    super(message, options)
    this.name = 'WebError'
    if (options?.status !== undefined) this.status = options.status
  }
}

export interface WebSearchRequest {
  readonly query: string
  /** 期望返回的条数；provider 可以少返回。 */
  readonly limit?: number
  readonly signal?: AbortSignal
}

export interface WebSearchSource {
  readonly title: string
  readonly url: string
  readonly snippet?: string
  /** 发布/更新时间，用于判断结果时效；provider 能拿到才填。 */
  readonly date?: string
}

export interface WebSearchResult {
  readonly query: string
  readonly sources: readonly WebSearchSource[]
}

export interface WebFetchRequest {
  readonly url: string
  readonly maxBytes?: number
  readonly signal?: AbortSignal
  /** 指定 provider id；模型判断当前结果不可用时可换源重试。 */
  readonly provider?: string
}

export interface WebFetchResult {
  /** 最终 URL（跟随重定向之后）。 */
  readonly url: string
  readonly title?: string
  /** 提取出的正文，通常是 markdown 或纯文本。 */
  readonly text: string
  readonly truncated: boolean
  /** 实际使用的 provider id，由 runtime 填写。 */
  readonly provider?: string
  /** 其余可换源的 provider id，由 runtime 填写。 */
  readonly alternatives?: readonly string[]
}

export interface WebSearchProvider {
  readonly id: string
  available(): boolean | Promise<boolean>
  search(request: WebSearchRequest): Promise<WebSearchResult>
}

export interface WebFetchProvider {
  readonly id: string
  available(): boolean | Promise<boolean>
  fetch(request: WebFetchRequest): Promise<WebFetchResult>
}
