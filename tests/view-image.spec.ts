import { createServer, type Server } from 'node:http'
import { Context } from 'cordis'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SystemPrompt } from '../packages/core/src/system-prompt.ts'
import { ToolsService } from '../packages/core/src/tools.ts'
import { WebRuntime } from '../packages/web/src/web.ts'
import * as webTools from '../packages/web/src/tools.ts'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let server: Server
let port = 0
let requireReferer = false
let bigPng: Buffer
let webp: Buffer

beforeAll(async () => {
  bigPng = await sharp({ create: { width: 4, height: 2, channels: 3, background: '#fff' } }).png().toBuffer()
  webp = await sharp(bigPng).webp().toBuffer()
  server = createServer((request, response) => {
    if (request.url === '/img.webp') {
      response.writeHead(200, { 'content-type': 'image/webp' })
      response.end(webp)
      return
    }
    if (request.url === '/img.png' || request.url === '/big.png') {
      if (requireReferer && !request.headers.referer) {
        response.writeHead(403)
        response.end('forbidden')
        return
      }
      response.writeHead(200, { 'content-type': 'image/png' })
      response.end(request.url === '/big.png' ? bigPng : PNG)
      return
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no server address')
  port = address.port
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
})

async function setup() {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  await ctx.plugin(WebRuntime)
  await ctx.plugin(webTools, { search: false, fetch: true, maxResults: 5 })
  await new Promise((resolve) => setTimeout(resolve, 0))
  return ctx
}

describe('view_image tool', () => {
  it('downloads an image and returns it as an image part', async () => {
    requireReferer = false
    const ctx = await setup()
    const result = await ctx.tools.execute(
      'view_image',
      { url: `http://127.0.0.1:${port}/img.png` },
      { signal: new AbortController().signal, callId: 'call-1' },
    )
    expect(result.images).toHaveLength(1)
    expect(result.images![0]!.source).toMatchObject({ type: 'base64', mediaType: 'image/png' })
    expect(result.content).toContain('Image loaded')
  })

  it('crops the requested region', async () => {
    requireReferer = false
    const ctx = await setup()
    const result = await ctx.tools.execute(
      'view_image',
      { url: `http://127.0.0.1:${port}/big.png`, x: 4, y: 0, width: 8, height: 4 },
      { signal: new AbortController().signal, callId: 'call-crop' },
    )
    expect(result.content).toContain('crop 1,0 2x1')
    const source = result.images![0]!.source
    if (source.type !== 'base64') throw new Error('expected base64 image')
    const meta = await sharp(Buffer.from(source.data, 'base64')).metadata()
    expect(meta.width).toBe(2)
    expect(meta.height).toBe(1)
  })

  it('auto-upscales small full images', async () => {
    requireReferer = false
    const ctx = await setup()
    const result = await ctx.tools.execute(
      'view_image',
      { url: `http://127.0.0.1:${port}/big.png` },
      { signal: new AbortController().signal, callId: 'call-auto' },
    )
    expect(result.content).toContain('auto-upscaled 4x')
    const source = result.images![0]!.source
    if (source.type !== 'base64') throw new Error('expected base64 image')
    const meta = await sharp(Buffer.from(source.data, 'base64')).metadata()
    expect(meta.width).toBe(16)
    expect(meta.height).toBe(8)
  })

  it('converts WebP images to PNG for the model', async () => {
    requireReferer = false
    const ctx = await setup()
    const result = await ctx.tools.execute(
      'view_image',
      { url: `http://127.0.0.1:${port}/img.webp` },
      { signal: new AbortController().signal, callId: 'call-webp' },
    )
    expect(result.images![0]!.source).toMatchObject({ type: 'base64', mediaType: 'image/png' })
    expect(result.content).toContain('converted to PNG')
  })

  it('magnifies the cropped region with scale', async () => {
    requireReferer = false
    const ctx = await setup()
    const result = await ctx.tools.execute(
      'view_image',
      { url: `http://127.0.0.1:${port}/big.png`, x: 0, y: 0, width: 8, height: 4, scale: 2 },
      { signal: new AbortController().signal, callId: 'call-scale' },
    )
    expect(result.content).toContain('scale 2x')
    const source = result.images![0]!.source
    if (source.type !== 'base64') throw new Error('expected base64 image')
    const meta = await sharp(Buffer.from(source.data, 'base64')).metadata()
    expect(meta.width).toBe(4)
    expect(meta.height).toBe(2)
  })

  it('rejects incomplete crop arguments', async () => {
    requireReferer = false
    const ctx = await setup()
    const result = await ctx.tools.execute(
      'view_image',
      { url: `http://127.0.0.1:${port}/big.png`, height: 1 },
      { signal: new AbortController().signal, callId: 'call-bad-crop' },
    )
    expect(result.isError).toBe(true)
    expect(result.content).toContain('width')
  })

  it('explains how to retry when the host returns 403', async () => {
    requireReferer = true
    const ctx = await setup()
    const denied = await ctx.tools.execute(
      'view_image',
      { url: `http://127.0.0.1:${port}/img.png` },
      { signal: new AbortController().signal, callId: 'call-2' },
    )
    expect(denied.isError).toBe(true)
    expect(denied.content).toContain('referer')

    const ok = await ctx.tools.execute(
      'view_image',
      { url: `http://127.0.0.1:${port}/img.png`, referer: 'https://example.com/page' },
      { signal: new AbortController().signal, callId: 'call-3' },
    )
    expect(ok.images).toHaveLength(1)
    requireReferer = false
  })
})


describe('progressive disclosure of web tool guidance', () => {
  it('keeps capability-specific guidance in tool descriptions', async () => {
    const ctx = await setup()
    const view = ctx.tools.get('view_image')?.definition.description ?? ''
    const fetch = ctx.tools.get('web_fetch')?.definition.description ?? ''
    expect(view).toContain('identify the x-axis ticks')
    expect(view).toContain('at most 1-2 targeted crops')
    expect(fetch).toContain('IP-location label')
    expect(fetch).toContain('For superlative questions')
  })
})
