# TUI 样式设计（v1）

> 状态：设计稿。参考 Codex CLI 的信息层级：顶部环境、中部转录、底部输入；只做单会话文本聊天与工具调用呈现。

## 1. 目标与非目标

**目标**

- 在现有 CLI 上提供可滚动的终端界面，流式显示回复，工具调用逐条可见。
- 键盘即可完成全部操作，不依赖鼠标或全屏编辑器。
- 与现有 `agentLoop.run()`、`session/event`、`llm/stream` 对齐，不改 core 契约。
- 非 TTY、`NO_COLOR`、窄终端下都能退化为可读的纯文本。

**非目标（v1）**

- Markdown 渲染、代码高亮、diff 视图、审批弹窗。
- 多会话切换、磁盘持久化、鼠标、主题市场、`@` 文件补全。
- token 计费与上下文占用（当前 `StreamChunk` 不含 usage）。

## 2. 终端前提

- Node.js >= 24，仅使用 `node:readline`、`node:process` 与 ANSI SGR，不引入 TUI 框架。
- 默认 16 色；真彩不启用。符号承担语义，颜色只是增强，`NO_COLOR` 下信息不丢失。
- `stdin` 或 `stdout` 不是 TTY 时，自动回退到现有逐行输出，不进入 raw mode。
- **不使用**备用屏幕（alternate screen）：保留终端 scrollback，退出后历史仍在。

## 3. 布局

```text
coridis 0.0.0 · deepseek-chat · ~/project
────────────────────────────────────────────────────────────
› 总结一下这个仓库的结构

• 先读取目录和说明文件，再按包归纳。
  ↳ read README.md                              ✓
  ↳ read docs/architecture.md                   ✓
  仓库按 core / llm / fs / web 四个领域分包，
  consumer 只通过 ctx key 使用能力。

  ↳ web_fetch https://example.com               ✗ 连接超时

⠹ 执行工具…                                      step 2 · 3.2s
────────────────────────────────────────────────────────────
› _
enter 发送 · esc 中断 · ctrl-c 清空/退出 · /help
```

| 区域 | 行数 | 内容 |
|---|---|---|
| 头部 | 1 | 产品名、版本、模型、当前目录（超过宽度从左侧截断目录） |
| 分隔线 | 1 | `─`，dim |
| 转录区 | 剩余高度 | 已提交的 user / assistant / tool / notice，可随终端滚回 |
| 状态行 | 0–1 | 仅忙碌时显示：spinner、阶段、`step N · Xs` |
| 输入区 | 1+ | `› ` 提示符 + 当前输入，长文本按宽度折行 |
| 快捷键 | 1 | 固定提示，dim；窄终端只保留 `enter · esc · /help` |

头部与快捷键是启动时写一次的；状态行和输入区原地刷新；转录只追加。

## 4. 视觉语言

### 符号

| 符号 | 用途 |
|---|---|
| `›` | 用户输入与用户消息 |
| `•` | assistant 正文 |
| `↳` | 工具调用 |
| `✓` / `✗` | 工具成功 / 失败 |
| `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏` | 忙碌 spinner |
| `─` | 分隔线 |
| `!` | 系统提示（截断、中断、错误） |

不使用 emoji、方框、表格线或彩色背景。

### 颜色

| 语义 | SGR | 用于 |
|---|---|---|
| accent | `36` 青 | `›`、工具名、状态行阶段 |
| success | `32` 绿 | `✓` |
| danger | `31` 红 | `✗`、错误消息 |
| warning | `33` 黄 | `!` 提示 |
| dim | `2` | 元数据、参数、结果摘要、快捷键 |
| text | 默认 | 正文 |

颜色常量集中在 `theme.ts`；`NO_COLOR` 或 `TERM=dumb` 时所有样式退化为空字符串。

### 宽度与折行

- 可见宽度按 Unicode East Asian Width 计算：宽字符 2 列，组合字符 0 列，其余 1 列。
- 正文在 `columns - 2` 内折行，续行与首行同缩进；不按字节截断。
- 单行内容（工具参数、结果摘要、目录）超过宽度时以 `…` 截断，不折行。
- 终端宽度小于 40 列时隐藏状态行的耗时部分，快捷键只留 `enter · esc · /help`。

## 5. 消息呈现

| 元素 | 格式 |
|---|---|
| user | `› ` + 输入原文，首行有 accent；不加引号 |
| assistant | `• ` + 正文，按 2 列缩进折行 |
| tool call | 两空格缩进，`↳ ` + 工具名 + 空格 + 单行参数摘要，右侧 dim 状态 |
| tool result | 四空格缩进 `└ ` + 第一行（最多 120 列）+ `(+N 行)`；错误用 danger |
| notice | `! ` + 一句说明，warning 或 danger |
| live preview | 与 assistant 同格式，末尾追加 dim 的 `…` |

规则：

- 工具参数取第一个字符串字段（`path` / `url` / `query`），否则用 JSON 单行压缩；最多 60 列。
- 工具结果只显示首行；空结果写 `(空)`。
- 错误消息只显示一行；详细 cause 不进入 TUI，避免泄漏路径与凭据。
- 相邻工具调用之间不空行；不同 turn 之间空一行。

## 6. 状态机

| 状态 | 状态行 | 可输入 | 备注 |
|---|---|---|---|
| `idle` | 不显示 | 是 | 等待用户 |
| `generating` | `⠹ 正在生成…  step 1 · 0.4s` | 否 | 收到首个 text-delta |
| `tooling` | `⠹ 执行 read…  step 1 · 1.2s` | 否 | 收到 `tool/call` |
| `aborting` | `! 正在中断…` | 否 | Esc / Ctrl-C 后等待 turn 收尾 |
| `error` | `! <一句话错误>` | 是 | 错误保留到下次提交 |

状态行耗时每 250ms 更新；非 TTY 或 `TERM=dumb` 时只输出开始与结束两行。

## 7. 输入与按键

| 按键 | idle | 忙碌 |
|---|---|---|
| `Enter` | 提交输入 | 忽略 |
| `Esc` | 无操作 | 中止当前 turn |
| `Ctrl-C` | 输入非空则清空；输入为空则退出 | 中止当前 turn |
| `Ctrl-D` | 退出（输入为空时） | 忽略 |
| `↑` / `↓` | 浏览输入历史 | 忽略 |
| `Ctrl-L` | 清屏并重绘头部与快捷键 | 同左 |
| `Backspace` | 删除字符 | 忽略 |

输入区始终单行。启用 bracketed paste（`\x1b[?2004h`），粘贴内容里的换行替换为空格，并在提交时提示“已合并为单行”；退出前关闭。多行编辑留给后续版本。

### 斜杠命令

命令在本地执行，不发给模型：

| 命令 | 行为 |
|---|---|
| `/help` | 在转录区输出命令与快捷键 |
| `/clear` | 新建 session 与 agent，清空转录，保留头部 |
| `/quit` | 退出 |

未知命令输出 `! 未知命令 /x，输入 /help 查看可用命令`。`/` 开头的普通文本仍按命令处理，v1 不支持转义。

## 8. 渲染与刷新

### 数据来源

- **权威转录**只来自 `session/event`：`user/message`、`assistant/message`、`tool/call`、`tool/result`。
- **实时预览**来自 `llm/stream` waterfall 包装：监听 `text-delta` 累积到当前 live 块，然后 `yield* next()` 原样转发。监听器不修改 chunk。
- 收到 `assistant/message` 时清掉 live 块，再按事件渲染正式消息，避免重复。
- 中断时 live 块可能已有部分文本，但它不在会话日志中；TUI 必须丢弃并在转录区追加 `! 已中断，本轮未写入会话`。这保证界面与会话日志一致。

### 刷新策略

- 转录区只追加，从不重绘历史。
- 只有 live 块、状态行、输入区允许原地刷新：先 `\r` 回到行首，用 `\x1b[K` 清行，再写新内容。
- 写操作以 33ms 节流合并；同一帧内多个 delta 只刷新一次。
- 渲染前隐藏光标，空闲后恢复；退出、异常、信号处理里都必须恢复光标与 raw mode。
- `SIGWINCH` 到达时重新计算宽度，只重绘状态行、输入区和未完成折行的 live 块；历史交给终端自身重排。
- 所有写入通过一个 `Screen` 对象串行化，避免 spinner 与流式文本交错。

## 9. 事件映射

| 事件 | TUI 动作 |
|---|---|
| `llm/stream` → `text-delta` | 追加 live 文本，进入 `generating` |
| `llm/stream` → `tool-call-delta` | 忽略内容，只维持忙碌状态 |
| `session/event` `user/message` | 追加 `› …` |
| `session/event` `assistant/message` | 丢弃 live，追加 `• …` |
| `session/event` `tool/call` | 追加 `↳ …`，进入 `tooling` |
| `session/event` `tool/result` | 追加 `└ …`，失败用 danger |
| `agent/turn-end` | 回到 `idle`；`truncated` 时追加 `! 已达到步数上限` |
| `run()` 抛错 | 追加 `! <message>`，回到 `idle` |

## 10. 安全

- 模型输出、工具参数、工具结果、网页内容在写入终端前必须清洗：删除 `\x1b`、`\x9b`、OSC、其他 C0 控制字符与 `\r`；保留 `\n` 与 `\t`。
- 禁止输出 OSC 8 超链接、终端标题、剪贴板序列；链接只以纯文本显示。
- 结果与参数按列截断，避免超长单行拖垮终端。
- TUI 不展示 API key、完整异常 cause 或本机绝对路径以外的凭据信息。

## 11. 代码落点

| 文件 | 职责 |
|---|---|
| `apps/cli/src/tui/format.ts` | 清洗、可见宽度、折行、截断、颜色 token |
| `apps/cli/src/tui/render.ts` | 转录追加、live 块、状态行、输入区的增量写入 |
| `apps/cli/src/tui/run.ts` | raw mode、按键、历史、命令分发、事件订阅、turn 生命周期 |
| `apps/cli/src/boot.ts` | TTY 时进入 TUI；否则沿用现有 `printReply` |

测试放在 `tests/`：

- `tui-format.spec.ts`：ANSI/控制字符清洗、CJK 宽度、折行、截断。
- `tui-render.spec.ts`：事件序列到行的纯函数映射、中断丢弃 live、工具成功/失败。

按键与 raw mode 不做自动化测试，用固定事件序列对纯函数做断言。

## 12. 验收

- [ ] `pnpm coridis` 在 TTY 启动后显示头部、`› ` 输入与快捷键，输入回车得到流式回复。
- [ ] 工具调用按 `↳` / `└` 逐条出现，成功与失败可区分。
- [ ] `Esc` 中断后 1 秒内回到 `idle`，转录区无重复的未提交文本。
- [ ] `NO_COLOR=1` 与 40 列终端下内容仍完整、无控制字符泄漏。
- [ ] 非 TTY（如管道重定向）输出与当前 CLI 行为一致。
- [ ] `Ctrl-C` 不会把终端留在 raw mode，退出后 shell 提示符正常。

## 13. 后续版本

审批弹窗、Markdown/代码块、diff、token 与上下文占用、会话持久化与切换、多行编辑器、`@` 文件补全、主题。它们各自新增组件，不改动 v1 的转录与状态机。
