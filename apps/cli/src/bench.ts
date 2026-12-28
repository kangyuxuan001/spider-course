/**
 * Harness Bench 结果：轨迹文件、最终答案与产物列表。
 *
 * Runner 在本题工作目录启动 Agent，Agent 退出后读取 `.hb_trace.jsonl` 与
 * 标记内的 JSON。凭据只通过环境变量交给 LLM，不进入本模块。
 *
 * @module @coridis/cli/bench
 */

import { closeSync, openSync, readdirSync, readSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { SessionEvent } from '@coridis/core'

/** 轨迹文件名；Runner 只要求扩展名为 `.jsonl`。 */
export const TRACE_FILENAME = '.hb_trace.jsonl'

/** 单题自限时；Runner 约 3 分钟判超时，提前收尾以保留答案与轨迹。 */
export const BENCH_DEADLINE_MS = 160_000

export interface BenchOutput {
  readonly path: string
  readonly content: string
}

export interface BenchResult {
  readonly answer: string
  readonly outputs: readonly BenchOutput[]
  /** 本机绝对路径。 */
  readonly trace: string
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.cordis'])

function walkFiles(dir: string, visit: (path: string) => void, depth = 0): void {
  if (depth > 16) return
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkFiles(path, visit, depth + 1)
    } else if (entry.isFile()) {
      visit(path)
    }
  }
}

function stamp(path: string): string {
  const info = statSync(path)
  return `${info.size}:${info.mtimeMs}`
}

/** 记录工作区现有文件，用于区分 Agent 产物与 Runner 预置的附件。 */
export function snapshotWorkspace(dir: string): Map<string, string> {
  const files = new Map<string, string>()
  walkFiles(dir, (path) => {
    try {
      files.set(path, stamp(path))
    } catch {
      // 文件在扫描期间消失；忽略。
    }
  })
  return files
}

/** 文件简介：首行文本，不可读时退回大小说明。 */
function summarize(path: string, size: number): string {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    const buffer = Buffer.alloc(Math.min(size, 4096))
    const bytes = readSync(fd, buffer, 0, buffer.length, 0)
    const text = buffer.subarray(0, bytes).toString('utf8').replace(/\0/g, '').trim()
    const line = text.split(/\r?\n/).find((value) => value.trim())
    if (line) return line.trim().slice(0, 120)
  } catch {
    // 交给大小说明。
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  return `${size} 字节文件`
}

function textOf(event: SessionEvent): string {
  if (event.type !== 'user/message' && event.type !== 'assistant/message') return ''
  return event.message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('')
}

interface TraceRecord {
  seq: number
  turn: number
  time: number
  role: string
  content?: string
  name?: string
  arguments?: unknown
  result?: string
}

function traceRecords(events: readonly SessionEvent[]): TraceRecord[] {
  const calls = new Map<string, { name: string; arguments: string }>()
  const records: TraceRecord[] = []
  let turn = 0
  let seq = 0

  for (const event of events) {
    if (event.type === 'turn/start') {
      turn += 1
    } else if (event.type === 'user/message' || event.type === 'assistant/message') {
      records.push({
        seq: seq++,
        turn: turn || 1,
        time: event.at,
        role: event.message.role,
        content: textOf(event),
      })
    } else if (event.type === 'tool/call') {
      calls.set(event.callId, { name: event.name, arguments: event.arguments })
    } else if (event.type === 'tool/result') {
      const call = calls.get(event.callId)
      let args: unknown = call?.arguments ?? ''
      if (call) {
        try {
          args = call.arguments ? JSON.parse(call.arguments) : {}
        } catch {
          args = call.arguments
        }
      }
      records.push({
        seq: seq++,
        turn: turn || 1,
        time: event.at,
        role: 'tool',
        name: call?.name ?? 'unknown',
        arguments: args,
        result: event.content,
      })
      calls.delete(event.callId)
    }
  }
  return records
}

function answerOf(events: readonly SessionEvent[]): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (event.type !== 'assistant/message') continue
    const text = textOf(event)
    if (text.trim()) return text
  }
  // 平台要求 answer 非空；空答案会被 400 拒收并作废整轮，所以兜底一个占位。
  return '无法确定'
}

/** 写轨迹并收集本次运行新增或修改的文件。 */
export function writeBenchResult(
  events: readonly SessionEvent[],
  workDir: string,
  before: ReadonlyMap<string, string>,
): BenchResult {
  const trace = resolve(workDir, TRACE_FILENAME)
  const records = traceRecords(events)
  const body = records.length ? `${records.map((record) => JSON.stringify(record)).join('\n')}\n` : ''
  writeFileSync(trace, body, 'utf8')

  const outputs: BenchOutput[] = []
  walkFiles(workDir, (path) => {
    if (path === trace) return
    try {
      const info = statSync(path)
      if (before.get(path) === `${info.size}:${info.mtimeMs}`) return
      outputs.push({ path: relative(workDir, path), content: summarize(path, info.size) })
    } catch {
      // 文件在扫描期间消失；忽略。
    }
  })
  outputs.sort((a, b) => a.path.localeCompare(b.path))

  return { answer: answerOf(events), outputs, trace }
}

/** 标记内的 JSON 转义 `<`，避免答案里的结束标记被 Runner 提前截断。 */
export function renderBenchResult(result: BenchResult): string {
  const json = JSON.stringify(result, null, 2).replaceAll('<', '\\u003c')
  return `<hb_result>\n${json}\n</hb_result>\n`
}
