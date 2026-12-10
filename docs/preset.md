# Preset 插件管理

> 状态：已实现（2026-11-19）。对应 DSH 的 `agent-preset` / `agent-preset-registry`，按本仓库规模做了简化。

## 1. 它解决什么问题

同一个进程里，不同 Agent 可能需要不同的工具与提示词：一个只读文件的 Agent 不应该看到 `web_fetch`，一个研究方法 Agent 需要搜索，而另一个代码 Agent 只需要 `read`。如果所有插件都直接挂在根 context，工具集合就是全局的。

preset 把「一组插件」变成可命名、可选择、相互隔离的组合：

```text
agent.cordis.yml → presets
  └─ preset: standard
       ├─ SystemPrompt（该 preset 专属）
       ├─ ToolsService（该 preset 专属）
       ├─ @coridis/fs   → read
       └─ @coridis/web  → web_search / web_fetch

Agent ──绑定──> preset: standard
              agent.tools / agent.systemPrompt 只来自该组合
```

## 2. DSH 的原理

上游 `packages/preset/agent-preset` 与 `agent-preset-registry`（本仓库参考提交 `fcc0ad4`）：

1. **声明式定义**：`@dsh-agent-preset` 在普通 Cordis YAML 里声明 `id + plugins[]`；一个进程可以有多个 preset。
2. **注册表与默认值**：`@dsh-agent-preset-registry` 持有 `default`；没有显式选择时用它。
3. **隔离挂载**：每个定义在启动时创建注册表拥有的 scope 与内存 Loader 树；工具、提示词、技能都在该树内注册。
4. **按 Agent 绑定**：会话记录 preset ID，Agent 只看到自己绑定组合的插件；同一进程的多种组合可以并存。
5. **失败隔离**：某个 preset 导入或激活失败只标记该定义，已有 Agent 保留原组合，其他 preset 不受影响。
6. **可检查**：`inspectCompositions()` 读取当前代际实际挂载的插件；注册表提供 roster。

## 3. 本仓库的实现

| DSH | 本仓库 |
|---|---|
| YAML 中的 `@dsh-agent-preset` 行 | [agent.cordis.yml](../agent.cordis.yml) 的 `presets[]` |
| `agent-preset-registry` 的 `default` | `agent.cordis.yml` 的 `default` |
| 每个 preset 的独立 scope + Loader 树 | `ctx.isolate()` 的 `tools` / `systemPrompt` / `loader` realm + 独立 Loader |
| 会话记录 preset ID | 暂未持久化；Agent 持有 `preset` 字段 |
| 激活审计、代际、泄漏检查 | 只检查导入失败/激活失败，标记 `broken` |
| Web/桌面端的 preset 选择 | CLI `--preset <id>`；TUI 中 `/clear` 保留当前 preset |

### 3.1 挂载

`PresetRegistry` 在 `Service.init` 中逐个挂载定义：

```ts
const scope = this.ctx
  .isolate('tools', Symbol(`${id}:tools`))
  .isolate('systemPrompt', Symbol(`${id}:systemPrompt`))
  .isolate('loader', Symbol(`${id}:loader`))
```

注意 Cordis 的 isolate label 直接作为隔离服务的 symbol，因此 `tools` 与 `systemPrompt` 必须使用**不同**的 label，否则会互相覆盖。挂载顺序是 `SystemPrompt` → `ToolsService` → `Loader` → 定义里的子插件。

### 3.2 绑定

`AgentRegistry.create()` 通过 `ctx.get('presets')` 解析 preset：

- 有 `ctx.presets`：使用 `preset.resolve(options.preset)`，缺省取默认 preset；
- 没有 `ctx.presets`（只加载 `@coridis/core`）：回退到根 context 的 `systemPrompt` / `tools`。

`AgentLoop` 不再直接使用 `ctx.tools` / `ctx.systemPrompt`，而是使用 `agent.tools` / `agent.systemPrompt`。这样同一个 loop 可以服务不同 preset 的 Agent。

### 3.3 失败隔离

- 文件格式错误、重复 id、默认 id 不存在：启动时直接报错。
- 某个 preset 的插件导入或激活失败：该 preset 进入 roster，带 `broken` 原因；`resolve()` 拒绝它，其他 preset 继续可用。

## 4. 配置

根组合只加载注册表：

```yaml
plugins:
  - name: '@coridis/preset'
    config:
      path: agent.cordis.yml
```

preset 定义（同一文件）：

```yaml
default: standard

presets:
  - id: minimal
    name: 最小
    description: 只读工作区文件
    agentName: 小吴
    plugins:
      - name: '@coridis/fs'
        config:
          root: .
          read: true
```

- `plugins` 是普通 Cordis entry list，`name` 由 Loader 按包导出解析；以 `.` 开头的 `name` 按 preset 文件目录解析。
- `agentName` 是 Agent 的对外名称，同时生成默认 persona（`You are <agentName>, a helpful software engineer assistant.`）；需要不同措辞时用 `persona` 覆盖。TUI 进入时用它做自我介绍。
- `root: .` 在挂载时解析为进程工作目录；`dsh` 启动脚本会先切到仓库根。
- `path` 由 CLI 的 source loader 相对主配置目录解析；直接挂载 preset 时退回进程工作目录。插件行里的相对 `name` 相对 preset 文件目录。

## 5. 暂不实现

- 会话持久化 preset ID 与重启恢复；
- preset 代际、已有 Agent 保留旧组合、热更新；
- 激活审计、服务泄漏检查、按 Agent 的 scope 父链；
- Web/桌面端的 roster 与创造模式；
- 子插件的 `!!js` 延迟求值（preset 文件里直接写普通值）。
