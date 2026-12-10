/** 读取本地图片为 provider 中立的用户消息片段。 */

import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { ImageMediaType, ImagePart } from '@coridis/llm'
import { UsageError } from './args.ts'

/** shortcut: base64 直接写入会话 JSONL；日志变大后再迁到 .cordis/attachments。 */
export const MAX_IMAGE_BYTES = 4_000_000

const MEDIA_TYPES: Record<string, ImageMediaType> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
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
