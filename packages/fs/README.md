# @coridis/fs

## Summary

只读文件系统能力：`ctx.fs` seam、本地 provider，以及消费该 seam 的 `read` 工具。

## 角色

| 文件 | 角色 |
| --- | --- |
| `src/filesystem.ts` | Service Definition：`ctx.fs`、`FsError`、结果类型 |
| `src/local.ts` | Provider：根目录约束下的本地实现 |
| `src/read.ts` | Consumer：`read` 工具，只调用 `ctx.fs` |
| `src/index.ts` | group plugin，按配置挂载 provider 与工具 |

本包不 import 其它能力的实现；`read` 通过 `ctx.tools.register()` 暴露给模型。

## 配置

```yaml
- name: '@coridis/fs'
  config:
    root: !!js process.cwd()
    read: true
    maxReadBytes: 1000000
```

## 契约要点

- 所有路径相对 `root`；越界、符号链接逃逸返回 `FsError('OUTSIDE_ROOT')`。
- 读取是只读的，不提供写入/删除；需要时新增独立方法，不扩展现有签名。
- 工具错误作为结果返回（`isError: true`），不向循环抛异常。
- provider 由 `ctx.plugin()` 挂载，卸载后 `ctx.fs` 与 `read` 一并消失。

## 实现状态

已实现 `LocalFileSystem` 的 `readText` / `stat` / `list` 与 `read` 工具。路径限制在 `root` 内，越界和符号链接逃逸返回 `FsError('OUTSIDE_ROOT')`；文件按 UTF-8 读取并支持字节截断。无写入能力。
