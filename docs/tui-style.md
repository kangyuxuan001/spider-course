# 命令行聊天设计（v1）

> 状态：已实现（v1）。参考 Codex CLI 的信息层级：顶部环境、中部转录、底部输入；覆盖交互式聊天与 `prompt` 一次性任务两个入口。

## 1. 目标与非目标

**目标**

- 提供两个入口：`dsh` 进入交互式聊天，`dsh prompt <text…>` 执行一次性任务。
- 在交互模式下提供可滚动的终端界面，流式显示回复，工具调用逐条可见。
- 键盘即可完成全部操作，不依赖鼠标或全屏编辑器。
- 与现有 `agentLoop.run()`、`session/event`、`llm/stream` 对齐，不改 core 契约。
- `NO_COLOR` 与窄终端下保持可读；一次性任务天然是纯文本，适合管道。

**非目标（v1）**

- Markdown 渲染、代码高亮、diff 视图、审批弹窗。
- 会话命名、搜索与删除、鼠标、主题市场、`@` 文件补全。
- 非交互模式的流式输出、JSON 输出与从 stdin 读取任务。
- token 计费与上下文占用（当前 `StreamChunk` 不含 usage）。

## 2. 启动模式与参数

本仓库主命令是 `dsh`，并保留 `coridis` 兼容别名；两个入口与下表命令形状一致。

| 命令 | 模式 | stdout |
|---|---|---|
| `dsh` | 交互式聊天 | TUI 帧 |
| `dsh prompt <text…>` | 一次性任务 | 仅最终回答 |

### 解析规则

- `--config <path>`、`--model <id>`、`--fresh`、`--dump-config` 只能出现在子命令之前。
- 首个非选项参数必须是 `prompt`；它之后的参数不再解析选项，按原样以单个空格连接成任务文本。
- 裸调用携带位置参数是用法错误，提示把任务改写为 `dsh prompt "…"`。
- `dsh prompt` 缺少文本是用法错误，提示 `dsh prompt "…"`。
- `--dump-config` 打印组合后退出，跳过 TUI 与 turn；其余参数仍需满足解析规则。
- 用法错误以 `dsh: ` 前缀写 stderr，退出码 2。

### 交互模式

- `stdin` 与 `stdout` 都必须是 TTY；否则退出码 2，并提示改用 `dsh prompt`。
- 启动后按后文 TUI 规则渲染；`NO_COLOR`、`TERM=dumb` 只影响颜色，不影响布局与按键。
- `--model` 与配置文件里的模型一致地作用于本进程创建的 agent。

### 一次性任务

- 不进入 raw mode、不写 ANSI、不显示进度；成功时 stdout 只有最终 assistant 文本，且以一个 `\n` 结尾。
- 没有 assistant 文本时 stdout 为空，退出码仍为 0；被步数上限截断时向 stderr 追加一行警告。
- 错误信息写 stderr，不混入 stdout，便于管道消费。
- 每个进程只创建一个 session 与 agent，turn 结束后退出。
- 第一次 `SIGINT` 中止当前 turn，清理后以 130 退出；第二次立即以 130 退出。

| 退出码 | 含义 |
|---|---|
| 0 | 成功；交互模式下 Ctrl-D 正常退出 |
| 1 | 运行时错误：配置加载、模型请求失败等 |
| 2 | 用法错误：未知选项、未知命令、缺少任务文本、交互模式非 TTY |
| 130 | 被 `SIGINT` 中断 |

## 3. 终端前提

- Node.js >= 24，仅使用 `node:readline`、`node:process` 与 ANSI SGR，不引入 TUI 框架。
- 默认 16 色；真彩不启用。符号承担语义，颜色只是增强，`NO_COLOR` 下信息不丢失。
- 交互模式要求 `stdin` 与 `stdout` 都是 TTY；非 TTY 按第 2 节报错，不进入 raw mode、不回退为逐行 REPL。
- **不使用**备用屏幕（alternate screen）：保留终端 scrollback，退出后历史仍在。

## 4. 布局

```text
dsh 0.0.0 · deepseek-chat · ~/project
┌─ 输出 ─────────────────────────────────────────────────────┐
│ › 总结一下这个仓库的结构                                   │
│                                                            │
│ • 先读取目录和说明文件，再按包归纳。                       │
│   ↳ read README.md                                         │
│     └ # Coridis (+41 行) ✓                                 │
│   ↳ read docs/architecture.md                              │
│     └ # 架构 (+65 行) ✓                                    │
│   仓库按 core / llm / fs / web 四个领域分包，              │
│   consumer 只通过 ctx key 使用能力。                       │
│                                                            │
│   ↳ web_fetch https://example.com                          │
│     └ 连接超时 ✗                                           │
└────────────────────────────────────────────────────────────┘
⠹ 执行 web_fetch…                              step 2 · 3.2s
┌─ (o_o) 输入 ───────────────────────────────────────────────┐
│ › _                                                        │
└────────────────────────────────────────────────────────────┘
enter 发送 · shift-enter 换行 · esc 中断 · /help
```

| 区域 | 行数 | 内容 |
|---|---|---|
| 头部 | 1 | 产品名、版本、模型、当前目录（超过宽度从左侧截断目录） |
| 输出框上边框 | 1 | `┌─ 输出 …┐`，dim |
| 转录区 | 剩余高度 | 已提交的 user / assistant / tool / notice，两侧带 `│`，可随终端滚回 |
| 输出框下边框 | 1 | `└─…┘`，dim；属于可重绘 footer |
| 状态行 | 0–1 | 仅忙碌时显示：spinner、阶段、`step N · Xs` |
| 输入框上边框 | 1 | `┌─ (o_o) 输入 …┐`；小人每 500ms 换一帧 |
| 输入区 | 1+ | `› ` 提示符 + 当前输入，支持显式换行，两侧带 `│` |
| 输入框下边框 | 1 | `└─…┘`，dim |
| 快捷键 | 1 | 固定提示，dim；窄终端只保留 `enter · shift-enter · /help` |

头部、输出框上边框与快捷键写一次；输出框下边框、状态行、输入框原地刷新；转录只追加。退出时补上输出框下边框。

## 5. 视觉语言

### 符号

| 符号 | 用途 |
|---|---|
| `›` | 用户输入与用户消息 |
| `•` | assistant 正文 |
| `↳` | 工具调用 |
| `✓` / `✗` | 工具成功 / 失败 |
| `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏` | 忙碌 spinner |
| `┌ ┐ └ ┘ ─ │` | 输出框与输入框 |
| `(o_o)` | 输入框上的动画小人，循环 `(o_o)` / `(-_-)` / `(^_^)` / `(o.O)` |
| `!` | 系统提示（截断、中断、错误） |

不使用 emoji、表格线或彩色背景；只用单线面板边框区分输出与输入。

### 颜色

| 语义 | SGR | 用于 |
|---|---|---|
| accent | `36` 青 | `›`、工具名、状态行阶段、输入框标题与小人 |
| success | `32` 绿 | `✓` |
| danger | `31` 红 | `✗`、错误消息 |
| warning | `33` 黄 | `!` 提示 |
| dim | `2` | 面板边框、元数据、参数、结果摘要、快捷键 |
| text | 默认 | 正文 |

颜色常量集中在 `theme.ts`；`NO_COLOR` 或 `TERM=dumb` 时所有样式退化为空字符串。

### 宽度与折行

- 可见宽度按 Unicode East Asian Width 计算：宽字符 2 列，组合字符 0 列，其余 1 列。
- 面板内宽为 `columns - 5`，最右侧保留 1 列安全边距，避免整行写满触发终端自动换行；正文再扣除 2 列提示符后折行，续行与首行同缩进。
- 单行内容（工具参数、结果摘要、目录）超过宽度时以 `…` 截断，不折行。
- 终端宽度小于 40 列时隐藏状态行的耗时部分，快捷键只留 `enter · shift-enter · /help`。

## 6. 消息呈现

| 元素 | 格式 |
|---|---|
| user | `› ` + 输入原文，首行有 accent；不加引号 |
| assistant | `• ` + 正文，按 2 列缩进折行 |
| tool call | 两空格缩进，`↳ ` + 工具名 + 空格 + dim 参数摘要 |
| tool result | 四空格缩进 `└ ` + 第一行（最多 120 列）+ `(+N 行)` + `✓` / `✗`；失败用 danger |
| notice | `! ` + 一句说明，warning 或 danger |
| live preview | 与 assistant 同格式，状态行标明正在生成 |

规则：

- 工具参数取第一个字符串字段（`path` / `url` / `query`），否则用 JSON 单行压缩；最多 60 列。
- 工具结果只显示首行；空结果写 `(空)`。
- 错误消息只显示一行；详细 cause 不进入 TUI，避免泄漏路径与凭据。
- 相邻工具调用之间不空行；不同 turn 之间空一行。

## 7. 状态机

| 状态 | 状态行 | 可输入 | 备注 |
|---|---|---|---|
| `idle` | 不显示 | 是 | 等待用户 |
| `generating` | `⠹ 正在生成…  step 1 · 0.4s` | 否 | 提交后立即进入；收到 text-delta 后追加 live |
| `tooling` | `⠹ 执行 read…  step 1 · 1.2s` | 否 | 收到 `tool/call` |
| `aborting` | `! 正在中断…` | 否 | Esc / Ctrl-C 后等待 turn 收尾 |
| `error` | `! <一句话错误>` | 是 | 错误保留到下次提交 |

状态行耗时每 100ms 更新；`NO_COLOR` 或 `TERM=dumb` 只关闭颜色，不改变布局与按键。

## 8. 输入与按键

| 按键 | idle | 忙碌 |
|---|---|---|
| `Enter` | 提交输入 | 忽略 |
| `Shift-Enter` | 插入换行 | 忽略 |
| `Alt-Enter` / `Ctrl-J` | 插入换行（终端不支持增强按键时的替代） | 忽略 |
| `Esc` | 无操作 | 中止当前 turn |
| `Ctrl-C` | 输入非空则清空；输入为空则退出 | 中止当前 turn |
| `Ctrl-D` | 退出（输入为空时） | 忽略 |
| `↑` / `↓` | 浏览输入历史 | 忽略 |
| `←` / `→` | 移动光标 | 忽略 |
| `Home` / `End` | 移动到当前行首 / 行尾 | 忽略 |
| `Ctrl-L` | 清屏并重绘头部与快捷键 | 同左 |
| `Backspace` / `Delete` | 删除字符 | 忽略 |

输入支持显式换行，超过宽度时继续折行。启动时请求 kitty keyboard protocol（`\x1b[>1u`），以便区分 `Enter` 与 `Shift-Enter`；退出时 pop（`\x1b[<u`）。不支持该协议的终端会把两者都发成普通回车，此时 `Shift-Enter` 无法区分，使用 `Alt-Enter` 或 `Ctrl-J` 换行。

启用 bracketed paste（`\x1b[?2004h`），粘贴内容保留换行，退出前关闭。完整的编辑器能力（选区、撤销、鼠标）留给后续版本。

### 斜杠命令

启动时总是新建会话，不回放上次历史；历史会话通过 `/resume` 查看。命令在本地执行，不发给模型：

| 命令 | 行为 |
|---|---|
| `/help` | 在转录区输出命令与快捷键 |
| `/new` | 新建 session 与对应文件，清空转录，保留头部 |
| `/resume` | 列出已保存的会话；`/resume <编号>` 切换并回放历史 |
| `/sessions` | `/resume` 的别名 |
| `/image` | 为下一条消息附加图片；`/image <路径>`，可重复 |
| `/clear` | `/new` 的别名 |
| `/quit` | 退出 |

未知命令输出 `! 未知命令 /x，输入 /help 查看可用命令`。`/` 开头的普通文本仍按命令处理，v1 不支持转义。

## 9. 渲染与刷新

### 数据来源

- **权威转录**只来自 `session/event`：`user/message`、`assistant/message`、`tool/call`、`tool/result`。
- 进入交互模式前，先在备用屏幕播放约 1.3 秒的头像浮动动画（5 帧、按像素上下平移），再进入聊天；聊天内的头像是静态的。
- 进入交互模式时，转录区顶部先显示头像（去背透明背景的真彩色半块字符画）和 preset `agentName` 的自我介绍；两者都只是界面提示，不写入会话日志，也不进入模型上下文。头像按终端剩余空间选最大档（38×12 / 48×15 / 54×17 / 64×20 单元格）；低于 43 列或 22 行、或 `NO_COLOR` 时不显示。支持 iTerm2 inline image 的终端（VS Code 需开启 `terminal.integrated.enableImages` 与 GPU 加速）会在同一区域叠加真实图片，字符画保留为回退。
- **实时预览**来自 `llm/stream` waterfall 包装：监听 `text-delta` 累积到当前 live 块，然后 `yield* next()` 原样转发。监听器不修改 chunk。
- 收到 `assistant/message` 时清掉 live 块，再按事件渲染正式消息，避免重复。
- 中断时 live 块可能已有部分文本，但它不在会话日志中；TUI 必须丢弃并在转录区追加 `! 已中断，未完成的回复未写入会话`。这保证界面与会话日志一致。

### 刷新策略

- 转录区只追加，从不重绘历史。
- 只有 live 块、输出框下边框、状态行、输入框允许原地刷新：上移 `footerAbove + liveRows` 行，用 `\r\x1b[J` 清空 footer 与 live 区，再整体重绘。
- 写操作以 33ms 节流合并；同一帧内多个 delta 只刷新一次。
- 忙碌时隐藏光标，空闲后恢复；退出、信号处理里都必须恢复光标与 raw mode。
- `SIGWINCH` 到达时重新计算宽度，只重绘状态行、输入区和未完成折行的 live 块；头部与历史交给终端自身重排，`Ctrl-L` 可按新宽度重绘头部。
- 所有写入集中在 `Tui` 内同步执行，避免 spinner 与流式文本交错。
- live 预览只显示最后若干行并整块重绘；完整回答在结束时一次性写入，避免超屏后无法清除旧快照。后续可升级为增量行更新，以展示完整流式内容。

## 10. 事件映射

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

## 11. 安全

- 模型输出、工具参数、工具结果、网页内容在写入终端前必须清洗：删除 `\x1b`、`\x9b`、OSC、其他 C0 控制字符与 `\r`；保留 `\n` 与 `\t`。
- 禁止输出 OSC 8 超链接、终端标题、剪贴板序列；链接只以纯文本显示。
- 结果与参数按列截断，避免超长单行拖垮终端。
- TUI 不展示 API key、完整异常 cause 或本机绝对路径以外的凭据信息。

## 12. 代码落点

TUI 属于展示层，不进入 `packages/`，也不改 core 契约。最终结构：

```text
apps/cli/src/
├── bin.ts            # 进程入口：UsageError → 退出码 2，其余启动错误 → 1
├── index.ts          # parseArgs → dumpConfig → boot 的分发
├── args.ts           # 子命令、选项位置、模式判定、UsageError
├── boot.ts           # 共享启动：loader / session / agent；交互模式 TTY 校验；按模式分发
├── prompt.ts         # 一次性任务：运行单 turn，输出最终回答与信号处理
├── config.ts         # 读取 Cordis 配置（不变）
├── dump-config.ts    # 打印组合后的插件行（不变）
└── tui/
    ├── theme.ts      # SGR token；NO_COLOR / TERM=dumb 退化
    ├── format.ts     # 纯函数：清洗、可见宽度、折行、截断、参数摘要
    ├── render.ts     # 纯函数：事件 → 行；输入区布局；输出/输入面板边框
    ├── keys.ts       # 纯函数：kitty CSI u 按键序列解析
    └── run.ts        # raw mode、按键、历史、命令、订阅、turn 生命周期、footer / live 重绘
```

测试放在 `tests/`：

- `cli-args.spec.ts`：两种入口、选项位置、任务文本原样连接、用法错误。
- `tui-format.spec.ts`：ANSI/控制字符清洗、CJK 宽度、折行、截断。
- `tui-render.spec.ts`：事件序列到行的纯函数映射、工具成功/失败、空结果、输入折行与光标、面板边框宽度。
- `tui-keys.spec.ts`：kitty `Enter` / `Shift-Enter` / 控制键序列解析。

按键与 raw mode 不做自动化测试，用固定事件序列对纯函数做断言。

## 13. 验收

- [x] `pnpm dsh` 在 TTY 启动后显示头部、`› ` 输入与快捷键，输入回车得到流式回复。
- [x] `Shift-Enter` 插入换行，`Enter` 提交；不支持 kitty 协议的终端可用 `Alt-Enter` / `Ctrl-J`。
- [x] 工具调用按 `↳` / `└` 逐条出现，成功与失败可区分。
- [x] `Esc` 中断后回到 `idle`，转录区无重复的未提交文本。
- [x] `NO_COLOR=1` 与 40 列终端下内容仍完整、无控制字符泄漏。
- [x] `dsh prompt "…"` 在管道下 stdout 只有回答，成功时 stderr 为空、退出码 0。
- [x] `dsh "…"` 报用法错误并提示改用 `dsh prompt`；无 TTY 的裸调用退出码 2。
- [x] `dsh prompt` 缺文本、未知选项均以退出码 2 失败。
- [x] `Ctrl-C` 不会把终端留在 raw mode，退出后 shell 提示符正常。

## 14. 后续版本

审批弹窗、Markdown/代码块、diff、token 与上下文占用、会话命名/搜索/删除、完整多行编辑器（选区、撤销、鼠标）、`@` 文件补全、主题；以及一次性任务的流式输出、JSON 输出和从 stdin 读取任务。它们各自新增组件，不改动 v1 的转录与状态机。
