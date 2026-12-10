/** 读取本地图片为 provider 中立的用户消息片段。 */

import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { ImageMediaType, ImagePart } from '@coridis/llm'
import { UsageError } from './args.ts'

/** shortcut: base64 直接写入会话 JSONL；日志变大后再迁到 .cordis/attachments。 */
export const MAX_IMAGE_BYTES = 4_000_000

/** 每题最多下载几张附件图片。 */
const MAX_REMOTE_IMAGES = 3

const MEDIA_TYPES: Record<string, ImageMediaType> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

const MIME_TYPES: Record<string, ImageMediaType> = {
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/gif': 'image/gif',
  'image/webp': 'image/webp',
}

/** 解析 prompt 里的 Markdown 图片链接，去重并限制数量。 */
export function extractImageUrls(text: string): string[] {
  const urls: string[] = []
  for (const match of text.matchAll(/!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/g)) {
    const url = match[1]
    if (url && !urls.includes(url)) urls.push(url)
  }
  return urls.slice(0, MAX_REMOTE_IMAGES)
}

function sniffMediaType(data: Buffer): ImageMediaType | undefined {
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

/** 下载附件图片；失败或格式不支持时返回 undefined，不中断本题。 */
export async function loadImageUrl(url: string): Promise<ImagePart | undefined> {
  let response: Response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'follow' })
  } catch {
    return undefined
  }
  if (!response.ok) return undefined

  const header = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
  const declared = header ? MIME_TYPES[header] : undefined
  const length = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) return undefined

  let data: Buffer
  try {
    data = Buffer.from(await response.arrayBuffer())
  } catch {
    return undefined
  }
  if (data.length > MAX_IMAGE_BYTES) return undefined

  const mediaType = declared ?? sniffMediaType(data)
  if (!mediaType) return undefined

  let name = 'attachment'
  try {
    name = basename(new URL(url).pathname) || name
  } catch {
    // 保留默认文件名。
  }
  return { type: 'image', name, source: { type: 'base64', mediaType, data: data.toString('base64') } }
}

export function loadImage(path: string): ImagePart {
  const mediaType = MEDIA_TYPES[extname(path).toLowerCase()]
  if (!mediaType) throw new UsageError(`不支持的图片格式：${path}（支持 png/jpeg/gif/webp）`)

  let size: number
  try {
    const stat = statSync(path)
    if (!stat.isFile()) throw new Error('not a file')
    size = stat.size
  } catch {
    throw new UsageError(`无法读取图片：${path}`)
  }
  if (size > MAX_IMAGE_BYTES) {
    throw new UsageError(`图片过大：${path}（上限 ${MAX_IMAGE_BYTES} 字节）`)
  }

  let data: Buffer
  try {
    data = readFileSync(path)
  } catch {
    throw new UsageError(`无法读取图片：${path}`)
  }

  return {
    type: 'image',
    name: basename(path),
    source: { type: 'base64', mediaType, data: data.toString('base64') },
  }
}
