# @coridis/core

## Summary

Agent 运行时内核：会话日志、系统提示装配、工具注册表、agent 句柄和默认 turn/step 循环。

## 角色

本包同时包含 Service Definition 与默认实现，按文件划分：

| 文件 | 角色 | Service key |
| --- | --- | --- |
| `src/session.ts` | Definition + 内存 store | `ctx.sessions` |
| `src/system-prompt.ts` | Definition + 默认装配 | `ctx.systemPrompt` |
| `src/tools.ts` | Definition + 注册表 | `ctx.tools` |
| `src/agent.ts` | Definition + 注册表 | `ctx.agents` |
| `src/agent-loop.ts` | 默认循环实现 | `ctx.agentLoop` |
| `src/index.ts` | group plugin，挂载以上全部 | — |

Provider（LLM、fs、web）与具体工具不在本包；它们只通过 `ctx` key 与事件接入。
`@coridis/core` 不 import `@coridis/fs` / `@coridis/web`，只依赖 `@coridis/llm` 的类型。

## 配置

```yaml
- name: '@coridis/core'
  config:
    personaPrefix: 'You are 小吴, a helpful software engineer assistant.'
    maxStepsPerTurn: 32
    firstStepTool: web_search   # 无每轮覆盖时的兜底；该工具不可用时忽略
```

## 契约要点

- `session/event` 是已提交事实，只读；模型历史只能由 `deriveMessages()` 从日志投影。
- 系统提示始终注入当前日期，并声明实时工具结果优先于训练记忆。
- `AgentLoop.run()` 的 `RunOptions` 可覆盖本轮的 `firstStepTool`（`null` 表示不强制），用 `maxSearches` / `maxFetches` 限制工具次数，用 `softDeadlineMs` 在到达时间后停止调工具并让模型基于已有证据收尾。
- 工具准入用 `when`，参数改写和结果截断用 waterfall：`tools/pre-execute`、`tools/post-execute`。
- 循环只负责编排；并发、重试、压缩都是注册项或监听器，不写进 `AgentLoop.run()`。
- 所有注册返回 disposer，`ctx.plugin()` 的子插件随父插件卸载。

## 实现状态

已实现内存会话、prompt 装配、工具注册/校验/执行与 turn/step 循环。会话不落盘；参数校验只覆盖当前工具用到的 JSON Schema 子集。
