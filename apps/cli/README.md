---
description: "coridis 命令行启动器：加载标准 Cordis 配置，运行一次性或交互式会话。"
kind: "package-reference"
---

# @coridis/cli

## Summary

提供 `coridis` 可执行文件。它读取一份普通 Cordis 配置（默认仓库根的 `cordis.yml`），加载其中的插件行，创建一个 agent 并驱动对话。没有 profile、bundle patch 或隐式覆盖。

## 计划中的用法

```sh
npm run coridis -- "总结 https://example.com"
npm run coridis -- --model deepseek-reasoner "解释 packages/core/src/tools.ts"
npm run coridis -- --config ./my.yml "换个组合跑"
npm run coridis -- --dump-config
```

`npm run coridis` 通过 `tsx` 直接运行源码；先 `npm run build` 再执行一次 `npm install`，也可以使用 `node_modules/.bin/coridis`。

## 启动流程

1. 解析参数（`src/args.ts`）：`--config`、`--model`、`--dump-config`。
2. 读取配置行；`--model` 只改写 `@coridis/llm` 行的 `config.model`。
3. 创建 root `Context`，挂载 `@cordisjs/plugin-loader` 并加载这些行。
4. 等待 `ctx.agents` 就绪，用 `ctx.sessions.create()` 建会话并创建 agent。
5. 有 prompt 时跑一个 turn；否则进入 REPL。
6. 第一次 `SIGINT` 中止当前 turn；第二次退出进程。

## 配置

| 环境变量 | 含义 |
|---|---|
| `DEEPSEEK_API_KEY` | DeepSeek provider 密钥，由 `@coridis/llm` 的 `apiKeyEnv` 指定 |

## 实现状态

骨架。`parseArgs()`、`boot()`、`dumpConfig()` 均抛 `not implemented`；`bin.ts` 只做错误兜底。
