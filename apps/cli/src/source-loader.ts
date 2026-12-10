/** 让 `.` 开头的插件说明符按 sourceDir 解析，其余交给 loader 的 baseUrl。 */

import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import Loader from '@cordisjs/plugin-loader'
import type { Context } from 'cordis'

export interface SourceLoaderConfig extends Loader.Config {
  /** 相对说明符的解析目录。 */
  readonly sourceDir?: string
}

export class SourceLoader extends Loader {
  /** 主配置目录；preset 用它解析自己的 path。 */
  readonly sourceDir: string | undefined

  constructor(ctx: Context, config: SourceLoaderConfig = {}) {
    super(ctx, config)
    this.sourceDir = config.sourceDir
  }

  override import(name: string, getOuterStack?: () => string[]): unknown {
    if (this.sourceDir && name.startsWith('.')) {
      name = pathToFileURL(resolve(this.sourceDir, name)).href
    }
    return super.import(name, getOuterStack)
  }
}
