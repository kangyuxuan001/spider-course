import { describe, it } from 'vitest'

/**
 * 跨包契约测试的占位。实现对应能力时，把 it.todo 换成真实断言；
 * 每个 package 内部的行为测试放在该 package 的 tests/ 目录。
 */
describe('coridis skeleton', () => {
  it.todo('loads cordis.yml into a Cordis context')
  it.todo('assembles one request with read, web_search and web_fetch schemas')
  it.todo('runs a read tool call through tools/pre-execute and tools/post-execute')
  it.todo('returns untrusted-content notices from web_search and web_fetch')
  it.todo('projects model history from the session log alone')
})
