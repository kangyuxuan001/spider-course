---
description: "dsh 命令行启动器：加载标准 Cordis 配置，运行一次性或交互式会话。"
kind: "package-reference"
---

# @coridis/cli

## Summary

提供 `dsh` 可执行文件，并保留 `coridis` 兼容别名。它读取一份普通 Cordis 配置（默认仓库根的 `agent.cordis.yml`），加载其中的插件行，创建一个 agent 并驱动对话。app 不 import 具体插件；插件只要出现在配置里就能接入。没有 profile、bundle patch 或隐式覆盖。

## 用法

```sh
./dsh                                 # 交互式聊天，需要 TTY
pnpm dsh                              # 同上
pnpm dsh prompt "总结 https://example.com"
pnpm dsh --model deepseek-reasoner prompt "解释 packages/core/src/tools.ts"
pnpm dsh --preset minimal prompt "读一下 README"
pnpm dsh --image ./screenshot.png prompt "描述这张图"
pnpm dsh --config ./my.yml prompt "换个组合跑"
pnpm dsh --fresh prompt "查一下巴菲特午餐办过几次"
pnpm dsh --fresh                       # 交互模式，每轮都先搜索
pnpm dsh --dump-config
dsh --baseurl http://127.0.0.1/v1 --key "$KEY" prompt "…"   # Harness Bench
```

`--config`、`--model`、`--preset`、`--image`、`--fresh`、`--dump-config`、`--baseurl`、`--key` 只能放在 `prompt` 之前；`prompt` 之后的参数不再解析选项，按原样以单个空格连接成任务文本。裸调用携带位置参数是用法错误。`--image` 可重复，只用于 `prompt`；交互模式用 `/image`。

`--preset` 选择 [agent.cordis.yml](../../agent.cordis.yml) 的 `presets` 段；缺省使用文件中的 `default`。TUI 中 `/new`、`/resume` 创建的 agent 都会保留当前 preset。

配置里的相对插件说明符（`./...`）按配置文件所在目录解析，不需要写绝对路径；包名仍按 loader 的 `baseUrl` 解析。`--config` 指向别处的文件时，preset 的 `path` 也相对该文件目录。

`pnpm dsh` 通过 `tsx` 直接运行源码；配置中的 `@coridis/*` 由 loader 按 package exports 解析到 `lib/`，所以修改包源码后要先 `pnpm build`。`coridis` 与 `dsh` 指向同一个入口。

## 启动流程

1. 解析参数（`src/args.ts`）：`--config`、`--model`、`--dump-config`、`prompt` 子命令。
2. `--dump-config` 打印组合后的插件行并退出。
3. 交互模式先校验 `stdin` / `stdout` 都是 TTY；非 TTY 以退出码 2 提示改用 `dsh prompt`。
4. 读取配置行；`--model` 改写顶层 `model.entry` 指向的 entry 在 `model.path` 处的值。
5. 创建 root `Context`，挂载 `@cordisjs/plugin-loader` 并加载这些行。
6. 交互模式每次启动新建会话并写入 `.cordis/sessions/`，历史由 `/resume` 切换；`prompt` 模式使用内存会话。`--preset` 或配置里的 `default` 决定 agent 的工具与提示词组合。
7. `prompt` 模式运行一个 turn，只把最终回答写到 stdout；否则进入 TUI。

退出码：0 成功，1 运行时错误，2 用法错误，130 `SIGINT`。

## 交互模式

- 顶部显示版本、模型与当前目录；转录区位于输出面板内，只追加 user / assistant / tool / notice；底部是输入面板与快捷键。
- 输入面板标题带每 500ms 换帧的 ASCII 小人；输出与输入都用单线边框分隔。
- 回复流式预览来自 `llm/stream`，正式转录来自 `session/event`；`Esc` 中断后丢弃未完成的 live 块。
- 斜杠命令：`/help`、`/new`（新建会话）、`/resume`（列出并切换会话，`/resume <编号>`）、`/image`（为下一条消息附加图片，`/image <路径>`）、`/clear`（`/new` 别名）、`/quit`。
- `Enter` 发送，`Shift-Enter` 换行；启动时请求 kitty keyboard protocol，不支持的终端可用 `Alt-Enter` 或 `Ctrl-J`。
- 启用 bracketed paste；粘贴内容保留换行。不使用备用屏幕，退出后历史保留。
- `NO_COLOR` 或 `TERM=dumb` 关闭颜色，不改变布局与按键。
- 流式生成时只预览最后几行；完整回答在结束时一次性写入输出面板，长回答不会留下重复快照。

## 一次性任务

不进入 raw mode、不写 ANSI。成功时 stdout 只有最终 assistant 文本并以 `\n` 结尾，错误写 stderr；第一次 `SIGINT` 中止当前 turn，清理后以 130 退出。

## 每轮工具策略

`prompt` 与 TUI 每次 turn 都会先跑一遍 [policy.ts](src/policy.ts)，按问题类型覆盖第一步工具和本轮的搜索/抓取预算：

| 问题类型 | 第一步 | 搜索上限 | 抓取上限 |
|---|---|---|---|
| 带附件/图片 | 不强制 | 2 | 3 |
| 含时效词（最新/今天/政策/分数线…） | 强制 `web_search` | 3 | 5 |
| 含 URL | 不强制 | 1 | 3 |
| 其他 | 不强制 | 3 | 4 |

`--fresh` 强制进入 `always` 模式：每轮第一步都调用 `web_search`，搜索上限 4、抓取上限 6，适合查实时资料。不加 `--fresh` 时用 `auto`，按上表判断。

超预算的工具调用不会执行，而是返回一条模型可见的 `tool/result`，提示它基于已有信息回答。配置里的 `firstStepTool` 只作为没有每轮策略时的兜底。

## Harness Bench

`--baseurl` 与 `--key` 同时出现时进入 bench 模式，接受 Runner 的固定调用形状：

```sh
dsh --baseurl <模型地址> --key <临时凭据> prompt "<完整提示词>"
```

- 模型请求走 `<baseurl>/chat/completions`，凭据只从本题参数读取，不写入 `DEEPSEEK_API_KEY`，因此 web provider 不会把它发到其他域名；凭据也不进入 stdout 与轨迹。
- 配置仍按仓库根的 `agent.cordis.yml` 加载，但工作目录保持为 Runner 启动 `dsh` 时的目录；预设里的 `root: .` 因此指向本题临时目录。
- prompt 里的 Markdown 图片附件（`![...](url)`）会下载为图片输入，最多 3 张、单张 4 MB；下载失败时保留原链接，不中断本题。
- 单题自限时 160 秒：到点中止本轮，保留已收到的文本和轨迹并正常输出，避免被 Runner 判为超时。
- stdout 只输出一对 `<hb_result>` / `</hb_result>` 标记，标记内是一个 JSON 对象：`answer`、`outputs`、`trace`。`outputs` 只列出本次运行新增或修改的文件，Runner 预置的附件不会混入。
- 轨迹写到工作目录的 `.hb_trace.jsonl`，每行一个 `seq` / `turn` / `time` / `role` 记录；工具调用合并 `tool/call` 与 `tool/result`，`arguments` 尽量还原为 JSON 对象。
- `trace` 是本机绝对路径。没有产物时 `outputs` 为 `[]`。

## 配置

| 环境变量 | 含义 |
|---|---|
| `DEEPSEEK_API_KEY` | DeepSeek provider 密钥，由 `@coridis/llm` 的 `apiKeyEnv` 指定 |
| `ANTHROPIC_API_KEY` | Anthropic provider 密钥；未设置时交给 Anthropic SDK 的凭据链 |

## 实现状态

可用。支持交互式 TUI、一次性任务、`--model` 覆盖、图片输入（`--image` / `/image`）、`--fresh` 实时搜索模式、`--config` 与 `--dump-config`，以及 Harness Bench 的 `--baseurl` / `--key` 调用形状与 `<hb_result>` 输出。每个交互会话保存为工作区 `.cordis/sessions/<id>.jsonl`，每次启动新建会话，可用 `/new` 新开、`/resume` 切换历史。启动时会先在备用屏幕播放约 1.3 秒的头像浮动动画；聊天头像在支持内嵌图片的终端会叠加真实 PNG，VS Code 需开启 `terminal.integrated.enableImages` 与 GPU 加速，否则回退为字符画。一次性任务不读写这些文件。
