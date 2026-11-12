/** 读取 Cordis 配置行；`!!js` 标量交给 loader 在插件上下文中求值。 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { EntryOptions } from '@cordisjs/plugin-loader'
import { parse, type ScalarTag } from 'yaml'

export type EntryInput = Omit<EntryOptions, 'id'>

const jsTag: ScalarTag = {
  tag: 'tag:yaml.org,2002:js',
  resolve: (value) => ({ __jsExpr: value }),
}

export function loadEntries(configPath: string, model?: string): EntryInput[] {
  const path = resolve(configPath)
  const data = parse(readFileSync(path, 'utf8'), { customTags: [jsTag] }) as unknown
  if (!Array.isArray(data)) {
    throw new Error(`${configPath}: expected a list of plugin entries`)
  }

  const entries = data as EntryInput[]
  for (const entry of entries) {
    if (typeof entry?.name !== 'string') {
      throw new Error(`${configPath}: every entry needs a name`)
    }
    if (model && entry.name === '@coridis/llm') {
      entry.config = { ...entry.config, model }
    }
  }
  return entries
}
