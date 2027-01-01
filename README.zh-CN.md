# pi-todo-plan-guard

[English](README.md)

面向 Pi 的任务跟踪扩展：模型可见提示保持精简，并在派发 subagent 前强制要求已有 todo 计划。

## 功能

- **精简的任务跟踪。** 保留上游 `todo` 引擎，支持创建、查看、更新、删除和清空任务，包括状态流转、依赖关系、元数据、批量创建、会话回放和任务浮层 UI。
- **Subagent 计划护栏。** 在当前会话至少有一条 todo 之前，阻止 `subagent` 派发调用；`result`、`steer` 和 `help` 操作不受限制。护栏不检查提示词或文档路径，也不限制其他工具。
- **安全补全 `action`。** 已显式提供的 `action` 永远不会被改写。省略 `action` 时，`id` 加可变字段会补全为 `update`，否则字符串 `subject` 会补全为 `create`，单独的 `id` 或 `id` 加 `includeDeleted` 会补全为 `get`。绝不猜测 `delete`、`clear` 或 `list`；有歧义的输入保持原样，仍会在校验时失败。
- **RPC 计划面板。** RPC 模式下，成功的 `create`、`update`、`delete` 和 `clear` 结果会追加当前未删除计划的 `Plan:` 清单，计划清空时追加空的 `Plan:` 快照，供 codexhost（Codex Desktop）等宿主更新或清空原生计划面板。失败的操作返回 `isError` 且不追加快照。交互模式的输出不变。

## 安装

安装 npm 包：

```bash
pi install npm:@shawn-svan/pi-todo-plan-guard
```

或直接从 GitHub 安装：

```bash
pi install git:github.com/SHAWNSVAN/pi-todo-plan-guard
```

只安装一个 `todo` 提供方。本插件与上游任务跟踪插件或其他包装同时安装时，`todo` 工具会被注册两次。

## 环境要求

- Node.js 22.19.0 或更高版本。
- Pi 需提供 `@earendil-works/pi-ai`、`@earendil-works/pi-coding-agent` 和 `@earendil-works/pi-tui` 0.84.1 或更高版本。

## 用法

模型只会看到一个采用扁平 schema 的 `todo` 工具：

- `create` 必须提供 `subject`；`tasks[]` 用于批量创建，`blockedBy` 用于声明依赖。
- `update` 接收 `id` 和要修改的字段，包括 `status` 以及 `addBlockedBy`/`removeBlockedBy`。
- `get` 和 `delete` 接收 `id`；`list` 接受 `status` 和 `includeDeleted`；`clear` 会清空所有任务。
- 任务还支持 `description`、`activeForm`、`owner` 和 `metadata`。

做多步任务时，先创建清单；每一步开始前标成 `in_progress`，完成后立即标成 `completed`。一次只推进一步，不要在最后一次性全部标成完成。

派发 subagent 前，先至少创建一条 todo。护栏跨轮次生效，不依赖计划文件，也不要求特定的派发命令。

批量创建示例：

```json
{"action":"create","tasks":[{"subject":"检查实现"},{"subject":"更新文档"}]}
```

## 上游与 fork 改动

本 fork 基于 [`@juicesharp/rpiv-todo`](https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-todo)，任务引擎仍由上游提供。它保留上游的工具 schema 结构、状态流转、依赖关系、批量创建、回放状态和浮层 UI。本 fork 将冗长的模型可见元数据替换为简短的工具说明和一条 guideline，新增安全的缺失 `action` 补全、RPC 计划快照追加，以及不依赖项目文件或派发命令的 subagent 计划护栏。

## 开发

```bash
npm ci
npm run check
```

`npm run check` 会运行 TypeScript 类型检查和 Node 测试。

## 许可证

MIT。任务管理功能基于 [@juicesharp](https://github.com/juicesharp) 的 [`@juicesharp/rpiv-todo`](https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-todo)，同样采用 MIT 许可证。
