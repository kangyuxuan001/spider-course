import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UsageError } from '../apps/cli/src/args.ts'
import { loadImage, MAX_IMAGE_BYTES } from '../apps/cli/src/image.ts'

const dir = mkdtempSync(join(tmpdir(), 'coridis-image-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('loadImage', () => {
  it('reads a supported image as base64 with a media type', () => {
    const path = join(dir, 'a.png')
    writeFileSync(path, Buffer.from('ABC'))
    expect(loadImage(path)).toEqual({
      type: 'image',
      name: 'a.png',
      source: { type: 'base64', mediaType: 'image/png', data: 'QUJD' },
    })
  })

  it('rejects unsupported formats and missing files', () => {
    expect(() => loadImage(join(dir, 'a.txt'))).toThrow(UsageError)
    expect(() => loadImage(join(dir, 'missing.png'))).toThrow(UsageError)
  })

  it('rejects images over the size limit', () => {
    const path = join(dir, 'large.png')
    writeFileSync(path, '')
    truncateSync(path, MAX_IMAGE_BYTES + 1)
    expect(() => loadImage(path)).toThrow(/图片过大/)
  })
})
