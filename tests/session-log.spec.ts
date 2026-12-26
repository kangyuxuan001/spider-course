import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import * as core from '../packages/core/src/index.ts'
import { loadSessionEvents, SessionLog } from '../apps/cli/src/session-log.ts'

function tempDir(): string {
  return join(mkdtempSync(join(tmpdir(), 'coridis-sessions-')), 'sessions')
}

function userMessage(text: string) {
  return {
    type: 'user/message' as const,
    message: { role: 'user' as const, content: [{ type: 'text' as const, text }] },
  }
}

async function createContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(core, { personaPrefix: 'test', maxStepsPerTurn: 8 })
  return ctx
}

describe('CLI session log', () => {
  it('restores model history and lists the saved session', async () => {
    const ctx = await createContext()
    const log = new SessionLog(ctx, tempDir())
    const id = log.newId()
    const session = ctx.sessions.create()
    log.track(session, id)
    session.append({ type: 'turn/start', turnId: 't1' })
    session.append(userMessage('hi'))
    session.append({ type: 'turn/end', turnId: 't1' })

    expect(log.list()).toMatchObject([{ id, title: 'hi', messages: 1 }])
    const restored = ctx.sessions.create({ seed: log.load(id) })
    expect(ctx.sessions.deriveMessages(restored)).toEqual(ctx.sessions.deriveMessages(session))
  })

  it('round-trips image attachments through the log', async () => {
    const ctx = await createContext()
    const log = new SessionLog(ctx, tempDir())
    const id = log.newId()
    const session = ctx.sessions.create()
    log.track(session, id)
    const image = {
      type: 'image' as const,
      name: 'a.png',
      source: { type: 'base64' as const, mediaType: 'image/png' as const, data: 'QUJD' },
    }
    session.append({
      type: 'user/message',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'look' }, image],
      },
    })

    const restored = ctx.sessions.create({ seed: log.load(id) })
    expect(ctx.sessions.deriveMessages(restored)).toEqual(ctx.sessions.deriveMessages(session))
    expect(ctx.sessions.deriveMessages(restored)[0]!.content).toContainEqual(image)
  })

  it('keeps each session in its own file when switching', async () => {
    const ctx = await createContext()
    const log = new SessionLog(ctx, tempDir())
    const firstId = log.newId()
    const first = ctx.sessions.create()
    log.track(first, firstId)
    first.append(userMessage('first'))

    const secondId = log.newId()
    const second = ctx.sessions.create()
    log.track(second, secondId)
    second.append(userMessage('second'))
    first.append(userMessage('late'))

    expect(log.load(firstId)).toHaveLength(1)
    expect(log.load(secondId)).toHaveLength(1)
    expect(log.list().map((item) => item.title).sort()).toEqual(['first', 'second'])
  })

  it('lists the most recently written session first', async () => {
    const ctx = await createContext()
    const dir = tempDir()
    const log = new SessionLog(ctx, dir)
    const oldId = log.newId()
    const old = ctx.sessions.create()
    log.track(old, oldId)
    old.append(userMessage('old'))
    utimesSync(join(dir, `${oldId}.jsonl`), new Date(1000), new Date(1000))

    const recentId = log.newId()
    const recent = ctx.sessions.create()
    log.track(recent, recentId)
    recent.append(userMessage('recent'))

    expect(log.latest()?.id).toBe(recentId)
  })

  it('treats missing files and malformed lines as empty', () => {
    expect(loadSessionEvents(join(tempDir(), 'missing.jsonl'))).toEqual([])

    const path = join(mkdtempSync(join(tmpdir(), 'coridis-sessions-')), 'session.jsonl')
    const valid = { type: 'turn/end', turnId: 't1', seq: 1, at: 1 }
    writeFileSync(path, `${JSON.stringify(valid)}\n{broken`)
    expect(loadSessionEvents(path).map((event) => event.type)).toEqual(['turn/end'])
  })
})

describe('deriveMessages image budget', () => {
  it('keeps only the latest three images in derived messages', async () => {
    const ctx = await createContext()
    const session = ctx.sessions.create()
    const image = {
      type: 'image' as const,
      source: { type: 'base64' as const, mediaType: 'image/png' as const, data: 'AA==' },
    }
    for (let i = 0; i < 5; i += 1) {
      session.append({
        type: 'user/message',
        message: { role: 'user', content: [{ type: 'text', text: `img ${i}` }, image] },
      })
    }
    const messages = ctx.sessions.deriveMessages(session)
    expect(messages).toHaveLength(5)
    for (let i = 0; i < 2; i += 1) {
      expect(messages[i]!.content.some((part) => part.type === 'image')).toBe(false)
      expect(messages[i]!.content).toContainEqual({ type: 'text', text: '[earlier image omitted]' })
    }
    for (let i = 2; i < 5; i += 1) {
      expect(messages[i]!.content.some((part) => part.type === 'image')).toBe(true)
    }
  })
})
