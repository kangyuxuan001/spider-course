---
description: "dsh 命令行启动器：加载标准 Cordis 配置，运行一次性或交互式会话。"
kind: "package-reference"
---

# @coridis/cli

## Summary

提供 `dsh` 可执行文件，并保留 `coridis` 兼容别名。它读取一份普通 Cordis 配置（默认仓库根的 `cordis.yml`），加载其中的插件行，创建一个 agent 并驱动对话。没有 profile、bundle patch 或隐式覆盖。

## 用法

```sh
./dsh                                 # 交互式聊天，需要 TTY
pnpm dsh                              # 同上
pnpm dsh prompt "总结 https://example.com"
pnpm dsh --model deepseek-reasoner prompt "解释 packages/core/src/tools.ts"
pnpm dsh --preset minimal prompt "读一下 README"
pnpm dsh --config ./my.yml prompt "换个组合跑"
pnpm dsh --dump-config
```

`--config`、`--model`、`--preset`、`--dump-config` 只能放在 `prompt` 之前；`prompt` 之后的参数不再解析选项，按原样以单个空格连接成任务文本。裸调用携带位置参数是用法错误。

`--preset` 选择 [presets.yml](../../presets.yml) 里的 Agent 能力组合；缺省使用文件中的 `default`。TUI 中 `/new`、`/resume` 创建的 agent 都会保留当前 preset。

`pnpm dsh` 通过 `tsx` 直接运行源码；配置中的 `@coridis/*` 由 loader 按 package exports 解析到 `lib/`，所以修改包源码后要先 `pnpm build`。`coridis` 与 `dsh` 指向同一个入口。

## 启动流程

1. 解析参数（`src/args.ts`）：`--config`、`--model`、`--dump-config`、`prompt` 子命令。
2. `--dump-config` 打印组合后的插件行并退出。
3. 交互模式先校验 `stdin` / `stdout` 都是 TTY；非 TTY 以退出码 2 提示改用 `dsh prompt`。
4. 读取配置行；`--model` 只改写 `@coridis/llm` 行的 `config.model`。
5. 创建 root `Context`，挂载 `@cordisjs/plugin-loader` 并加载这些行。
6. 交互模式用 `SessionLog` 读取 `.cordis/sessions/` 并恢复最近会话，`prompt` 模式新建内存会话；`--preset` 或 `presets.yml` 的 `default` 决定 agent 的工具与提示词组合。
7. `prompt` 模式运行一个 turn，只把最终回答写到 stdout；否则进入 TUI。

退出码：0 成功，1 运行时错误，2 用法错误，130 `SIGINT`。

## 交互模式

- 顶部显示版本、模型与当前目录；转录区位于输出面板内，只追加 user / assistant / tool / notice；底部是输入面板与快捷键。
- 输入面板标题带每 500ms 换帧的 ASCII 小人；输出与输入都用单线边框分隔。
- 回复流式预览来自 `llm/stream`，正式转录来自 `session/event`；`Esc` 中断后丢弃未完成的 live 块。
- 斜杠命令：`/help`、`/new`（新建会话）、`/resume`（列出并切换会话，`/resume <编号>`）、`/clear`（`/new` 别名）、`/quit`。
- `Enter` 发送，`Shift-Enter` 换行；启动时请求 kitty keyboard protocol，不支持的终端可用 `Alt-Enter` 或 `Ctrl-J`。
- 启用 bracketed paste；粘贴内容保留换行。不使用备用屏幕，退出后历史保留。
- `NO_COLOR` 或 `TERM=dumb` 关闭颜色，不改变布局与按键。
- 流式生成时只预览最后几行；完整回答在结束时一次性写入输出面板，长回答不会留下重复快照。

## 一次性任务

不进入 raw mode、不写 ANSI。成功时 stdout 只有最终 assistant 文本并以 `\n` 结尾，错误写 stderr；第一次 `SIGINT` 中止当前 turn，清理后以 130 退出。

## 配置

| 环境变量 | 含义 |
|---|---|
| `DEEPSEEK_API_KEY` | DeepSeek provider 密钥，由 `@coridis/llm` 的 `apiKeyEnv` 指定 |

## 实现状态

可用。支持交互式 TUI、一次性任务、`--model` 覆盖、`--config` 与 `--dump-config`。每个交互会话保存为工作区 `.cordis/sessions/<id>.jsonl`，重启后恢复最近一次，可用 `/new` 新开、`/resume` 切换。一次性任务不读写这些文件。
