---
description: "声明式 Agent 能力组合：从 presets.yml 读取定义，在隔离 realm 中挂载每个 preset 的工具与提示词。"
kind: "package-reference"
---

# @coridis/preset

## Summary

把 Agent 的工具与提示词变成可命名、可选择、相互隔离的组合。根组合只加载本包；本包读取 `presets.yml`，为每个 preset 创建独立的 `tools` / `systemPrompt` / `loader` realm，挂载它声明的子插件。Agent 创建时绑定 preset，`AgentLoop` 使用 `agent.tools` 与 `agent.systemPrompt`。

设计说明见 [docs/preset.md](../../docs/preset.md)。

## 用法

```yaml
# cordis.yml
- name: '@coridis/preset'
  config:
    path: presets.yml
```

```yaml
# presets.yml
default: standard

presets:
  - id: minimal
    name: 最小
    plugins:
      - name: '@coridis/fs'
        config: { root: ., read: true }
```

```sh
dsh --preset minimal
```

## 行为

- 注册顺序与 `presets.yml` 中的定义顺序一致；`default` 必须有对应定义。
- 每个 preset 有独立的 `SystemPrompt` 与 `ToolsService`，同名工具不会互相覆盖。
- 子插件导入或激活失败只把该 preset 标记为 `broken`；`list()` 仍能看到它，`resolve()` 拒绝它。
- 空 id、重复 id、缺少 `name` 的插件行、缺少 `default` 都会在启动时报错。
- 选择只存在于当前进程；`/clear` 保留当前 preset，退出后不保存。

## 实现状态

已实现声明式定义、默认选择、隔离挂载、Agent 绑定与失败隔离。未实现 preset 持久化、代际管理、激活审计与 UI 选择。

已知限制：`path` 相对进程工作目录；preset 文件不做 `!!js` 求值；`resolve()` 返回的绑定对象只在创建 Agent 时使用，之后不跟踪定义更新。
