/**
 * `web_search` / `web_fetch` 工具 —— web seam 的 Consumer。
 *
 * 工具只调用 `ctx.web`；provider 选择、超时、截断都在 runtime / provider。
 * 所有结果都附带不可信内容提示。
 *
 * @module @coridis/web/tools
 */

import type { Context } from 'cordis'
import z from 'schemastery'
// 仅为加载 `ctx.tools` 的类型声明。
import type {} from '@coridis/core'
import type { ImageMediaType, JsonSchema } from '@coridis/llm'
import sharp from 'sharp'
import { withUntrustedNotice } from './trust.ts'
import type { WebFetchResult, WebSearchResult } from './types.ts'

export const name = 'tool-web'

export const inject = ['tools', 'web']

export interface WebToolsConfig {
  search: boolean
  fetch: boolean
  maxResults: number
}

export const WebToolsConfig: z<WebToolsConfig> = z.object({
  search: z.boolean().default(true),
  fetch: z.boolean().default(true),
  maxResults: z.natural().default(5),
})

const MAX_SEARCH_LIMIT = 10

export const searchParameters: JsonSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'Search query.' },
    limit: {
      type: 'integer',
      description: 'Maximum number of results, clamped to 1-10. Defaults to the configured limit.',
    },
  },
  required: ['query'],
  additionalProperties: false,
}

const MAX_IMAGE_BYTES = 4_000_000

const IMAGE_MIME: Record<string, ImageMediaType> = {
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
}

function sniffImage(data: Buffer): ImageMediaType | undefined {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png'
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.length >= 6) {
    const head = data.subarray(0, 6).toString('ascii')
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('ascii') === 'RIFF' &&
    data.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  return undefined
}

export const viewImageParameters: JsonSchema = {
  type: 'object',
  properties: {
    url: { type: 'string', description: 'Absolute http(s) URL of an image (jpg/png/gif/webp).' },
    referer: {
      type: 'string',
      description: 'Optional source page URL used as Referer when the image host rejects direct requests (403).',
    },
    x: { type: 'integer', description: 'Optional crop left offset in pixels, measured on the image as returned by view_image (auto-upscaled full images are larger than the source); requires width and height.' },
    y: { type: 'integer', description: 'Optional crop top offset in pixels, measured on the image as returned by view_image; requires width and height.' },
    width: { type: 'integer', description: 'Optional crop width in pixels (same coordinate space as x/y).' },
    height: { type: 'integer', description: 'Optional crop height in pixels (same coordinate space as x/y).' },
    scale: {
      type: 'integer',
      description: 'Optional integer magnification 1-4 applied after cropping (e.g. 3 enlarges the region 3x).',
    },
  },
  required: ['url'],
  additionalProperties: false,
}

interface ViewedImage {
  image: {
    type: 'image'
    source: { type: 'base64'; mediaType: ImageMediaType; data: string }
  }
  mediaType: ImageMediaType
  bytes: number
  width: number
  height: number
  cropNote: string
}

export const fetchParameters: JsonSchema = {
  type: 'object',
  properties: {
    url: { type: 'string', description: 'Absolute http(s) URL to fetch.' },
    provider: {
      type: 'string',
      description:
        'Optional fetch provider id. Use one of the alternatives listed in a previous web_fetch result when its content is a login wall, verification page, or empty JavaScript shell.',
    },
  },
  required: ['url'],
  additionalProperties: false,
}

export function apply(ctx: Context, config: WebToolsConfig): void {
  if (config.search) {
    ctx.effect(() =>
      ctx.tools.register({
        name: 'web_search',
        maxCallsPerTurn: 10,
        description: withUntrustedNotice(
          'Search the web for live results: titles, URLs, snippets and publication dates when available. Prefer these results over your prior knowledge for recent events. For current status, recurring events, or questions about whether a person is alive/in a role or the latest edition/count, include the current year and month in the query (e.g. "2026年12月 最新") and verify the latest state explicitly; do not assume the last edition in memory is final. If results are undated or older than the current month, search again with the current month. When the question specifies a cutoff or as-of date, search with that date and prefer dated or archived sources. Use web_fetch to read a result.',
        ),
        parameters: searchParameters,
        async execute(context, args) {
          const { query, limit } = (args ?? {}) as { query?: unknown; limit?: unknown }
          if (typeof query !== 'string' || !query) throw new Error('argument "query" must be a string')
          if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit))) {
            throw new Error('argument "limit" must be an integer')
          }
          const result = await ctx.web.search({
            query,
            ...(typeof limit === 'number' ? { limit: Math.min(MAX_SEARCH_LIMIT, Math.max(1, limit)) } : {}),
            signal: context.signal,
          })
          // 按发布日期从新到旧排序，模型更容易先读到最新结果。
          const sources = [...result.sources].sort((a, b) => {
            const at = a.date ? Date.parse(a.date) : 0
            const bt = b.date ? Date.parse(b.date) : 0
            return bt - at
          })
          return { query: result.query, sources }
        },
        output: {
          render(result: WebSearchResult) {
            if (!result.sources.length) return withUntrustedNotice(`No results for "${result.query}".`)
            return withUntrustedNotice(
              result.sources
                .map((source, index) => {
                  const lines = [`${index + 1}. ${source.title}`, `   ${source.url}`]
                  if (source.date) lines.push(`   Date: ${source.date}`)
                  if (source.snippet) lines.push(`   ${source.snippet}`)
                  return lines.join('\n')
                })
                .join('\n\n'),
            )
          },
        },
      }),
    )
  }

  if (config.fetch) {
    ctx.effect(() =>
      ctx.tools.register({
        name: 'web_fetch',
        maxCallsPerTurn: 10,
        description: withUntrustedNotice(
          'Fetch an absolute http(s) URL and return its main text content. If the content is a login wall, verification page, or empty JavaScript shell, retry with an alternative provider listed in the result instead of trusting it. If a source is blocked or lacks the requested content, do not substitute a different attribute you happen to see (such as a profile bio) for the answer; try other sources, mirrors, search snippets or cached copies, and if facts remain unverifiable, state that instead of guessing. For attribute questions (location, age, affiliation, profile fields), verify on the primary source page instead of a single search snippet; if the snippet only shows a coarser value, look for the more specific field. An IP-location label is not the same as a stated profile location; prefer the location field stated on the profile, and when asked for a location give the most specific administrative region the source states (for example province plus city). For superlative questions (most/highest/first/rank number one), an individual item appearing in search results is not evidence that it is the top item: require an explicit ranking, count, or sort order from a source, or multiple independent sources agreeing; otherwise say the top item could not be verified.',
        ),
        parameters: fetchParameters,
        async execute(context, args) {
          const { url, provider } = (args ?? {}) as { url?: unknown; provider?: unknown }
          if (typeof url !== 'string' || !url) throw new Error('argument "url" must be a string')
          if (provider !== undefined && (typeof provider !== 'string' || !provider)) {
            throw new Error('argument "provider" must be a non-empty string')
          }
          return ctx.web.fetch({
            url,
            ...(typeof provider === 'string' ? { provider } : {}),
            signal: context.signal,
          })
        },
        output: {
          render(result: WebFetchResult) {
            const header = result.title ? `${result.title}\n${result.url}` : result.url
            const source = result.provider
              ? `Fetched with provider: ${result.provider}${
                  result.alternatives?.length
                    ? ` (alternatives: ${result.alternatives.join(', ')})`
                    : ''
                }`
              : ''
            const body = `${header}${source ? `\n${source}` : ''}\n\n${result.text}${
              result.truncated ? '\n\n[truncated]' : ''
            }`
            return withUntrustedNotice(body)
          },
        },
      }),
    )
    ctx.effect(() =>
      ctx.tools.register({
        name: 'view_image',
        maxCallsPerTurn: 4,
        description:
          'Download an image URL (such as a screenshot, chart or leaderboard found on a web page) and attach it to the conversation so you can see it. web_fetch cannot read image content. If the host returns 403, retry with the source page URL as referer. When a question asks about values, trends, crossings, maxima or specific points in a chart or image, read them directly from the attached image: check the axes, legend and curve shape and judge by the curves rather than only annotated markers; answer from the image you have and do not refuse because the underlying raw data is unpublished. View the whole image once, then make at most 1-2 targeted crops (at most 3 view_image calls total); when comparing curves at integer ticks, identify the x-axis ticks first and check each requested tick one by one. If crops are ambiguous, stop cropping and give your best answer from the whole-image curve shape; do not search for underlying raw data when the answer is visible in the image.',
        parameters: viewImageParameters,
        async execute(context, args) {
          const { url, referer, x, y, width, height, scale } = (args ?? {}) as {
            url?: unknown
            referer?: unknown
            x?: unknown
            y?: unknown
            width?: unknown
            height?: unknown
            scale?: unknown
          }
          if (typeof url !== 'string' || !url) throw new Error('argument "url" must be a string')
          const hasCrop = width !== undefined || height !== undefined || x !== undefined || y !== undefined
          if (hasCrop) {
            if (typeof width !== 'number' || !Number.isInteger(width) || width <= 0) {
              throw new Error('argument "width" must be a positive integer when cropping')
            }
            if (typeof height !== 'number' || !Number.isInteger(height) || height <= 0) {
              throw new Error('argument "height" must be a positive integer when cropping')
            }
            if (x !== undefined && (typeof x !== 'number' || !Number.isInteger(x) || x < 0)) {
              throw new Error('argument "x" must be a non-negative integer')
            }
            if (y !== undefined && (typeof y !== 'number' || !Number.isInteger(y) || y < 0)) {
              throw new Error('argument "y" must be a non-negative integer')
            }
          }
          if (scale !== undefined && (typeof scale !== 'number' || !Number.isInteger(scale) || scale < 1 || scale > 4)) {
            throw new Error('argument "scale" must be an integer between 1 and 4')
          }
          let parsed: URL
          try {
            parsed = new URL(url)
          } catch {
            throw new Error('invalid image URL')
          }
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('image URL must be http(s)')
          }
          const headers: Record<string, string> = {
            'user-agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
            accept: 'image/png,image/jpeg,image/*;q=0.8',
          }
          if (typeof referer === 'string' && referer) headers.referer = referer
          const timeout = AbortSignal.timeout(20_000)
          const signal = AbortSignal.any([context.signal, timeout])
          const response = await fetch(parsed, { headers, signal, redirect: 'follow' })
          if (!response.ok) {
            throw new Error(
              `image HTTP ${response.status}${response.status === 403 ? ' (retry with the source page URL as referer)' : ''}`,
            )
          }
          const declared = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
          let data = Buffer.from(await response.arrayBuffer())
          if (data.length > MAX_IMAGE_BYTES) throw new Error(`image too large (${data.length} bytes)`)
          const originalType = (declared ? IMAGE_MIME[declared] : undefined) ?? sniffImage(data)
          if (!originalType) throw new Error('response is not a supported image')
          const baseMeta = await sharp(data).metadata()
          const baseWidth = baseMeta.width ?? 1
          const baseHeight = baseMeta.height ?? 1
          // 整图返回时会自动放大到约 800px 宽；裁剪坐标按模型看到的那张图（放大后）来算。
          const autoFactor = baseWidth < 800 ? Math.min(4, Math.ceil(800 / baseWidth)) : 1
          let cropNote = ''
          if (hasCrop) {
            const left = Math.min(Math.floor((typeof x === 'number' ? x : 0) / autoFactor), Math.max(0, baseWidth - 1))
            const top = Math.min(Math.floor((typeof y === 'number' ? y : 0) / autoFactor), Math.max(0, baseHeight - 1))
            const right = Math.min(
              baseWidth,
              left + Math.max(1, Math.round((width as number) / autoFactor)),
            )
            const bottom = Math.min(
              baseHeight,
              top + Math.max(1, Math.round((height as number) / autoFactor)),
            )
            if (right <= left || bottom <= top) throw new Error('crop region is outside the image')
            data = await sharp(data).extract({ left, top, width: right - left, height: bottom - top }).toBuffer()
            cropNote = `, crop ${left},${top} ${right - left}x${bottom - top}`
          }
          const zoom = typeof scale === 'number' ? scale : 1
          if (scale === undefined && !hasCrop && autoFactor > 1) {
            // 小图（如 500px 左右的图表）视觉模型读不准，整图默认放大到约 800px 宽。
            data = await sharp(data)
              .resize({
                width: baseWidth * autoFactor,
                height: baseHeight * autoFactor,
                kernel: 'lanczos3',
              })
              .toBuffer()
            cropNote += `, auto-upscaled ${autoFactor}x`
          }
          if (zoom > 1) {
            const meta = await sharp(data).metadata()
            data = await sharp(data)
              .resize({
                width: (meta.width ?? 1) * zoom,
                height: (meta.height ?? 1) * zoom,
                kernel: 'lanczos3',
              })
              .toBuffer()
            cropNote += `, scale ${zoom}x`
          }
          let mediaType = sniffImage(data) ?? originalType
          // 模型侧不保证支持 WebP/GIF；统一转成 PNG，避免“图片附上了但模型看不到”。
          if (mediaType !== 'image/png' && mediaType !== 'image/jpeg') {
            data = await sharp(data, { animated: false }).png().toBuffer()
            mediaType = 'image/png'
            cropNote += ', converted to PNG'
          }
          if (data.length > MAX_IMAGE_BYTES) throw new Error(`image too large (${data.length} bytes)`)
          const image = {
            type: 'image' as const,
            source: { type: 'base64' as const, mediaType, data: data.toString('base64') },
          }
          const finalMeta = await sharp(data).metadata()
          return {
            image,
            mediaType,
            bytes: data.length,
            width: finalMeta.width ?? 0,
            height: finalMeta.height ?? 0,
            cropNote,
          } satisfies ViewedImage
        },
        output: {
          render(result: ViewedImage) {
            return `Image loaded (${result.mediaType}, ${result.width}x${result.height}, ${result.bytes} bytes${result.cropNote}) and attached.`
          },
          images(result: ViewedImage) {
            return [result.image]
          },
        },
      }),
    )
  }
}
