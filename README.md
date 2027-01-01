# pi-todo-plan-guard

[简体中文](README.zh-CN.md)

A Pi task-tracking extension with a compact model-facing prompt and a guard that requires a todo plan before dispatching subagents.

## Features

- **Compact task tracking.** Keeps the upstream `todo` engine for creating, listing, getting, updating, deleting, and clearing tasks, including status changes, dependencies, metadata, batch creation, session replay, and the task overlay UI.
- **Subagent plan guard.** Blocks `subagent` dispatch calls until the current session has at least one todo. The `result`, `steer`, and `help` operations remain allowed. The guard does not inspect prompts or document paths and does not restrict other tools.
- **Safe `action` inference.** Explicit actions are never rewritten. When `action` is omitted, `id` plus a mutable field is filled as `update`, otherwise a string `subject` is filled as `create`, and a bare `id` or `id` with `includeDeleted` is filled as `get`. It never guesses `delete`, `clear`, or `list`; ambiguous input stays unchanged and still fails validation.
- **RPC plan panel.** In RPC mode, successful `create`, `update`, `delete`, and `clear` results append the current non-deleted plan snapshot as a `Plan:` checklist, or an empty `Plan:` snapshot when the plan is cleared, allowing hosts such as Codex Desktop via codexhost to update or clear their native plan panel. Failed operations return `isError` and append no snapshot. Interactive-mode output is unchanged.

## Install

Install the npm package:

```bash
pi install npm:@shawn-svan/pi-todo-plan-guard
```

Or install directly from GitHub:

```bash
pi install git:github.com/SHAWNSVAN/pi-todo-plan-guard
```

Install only one `todo` provider. Installing this plugin alongside the upstream task-tracking plugin or another wrapper registers the `todo` tool twice.

## Requirements

- Node.js 22.19.0 or newer.
- Pi with `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` 0.84.1 or newer.

## Usage

The model sees a single `todo` tool with a flat schema:

- `create` requires `subject`; `tasks[]` creates a batch, and `blockedBy` declares dependencies.
- `update` takes `id` plus the fields to change, including `status` and `addBlockedBy`/`removeBlockedBy`.
- `get` and `delete` take `id`; `list` accepts `status` and `includeDeleted`; `clear` removes all tasks.
- Tasks also support `description`, `activeForm`, `owner`, and `metadata`.

For multi-step work, create the list first, mark each step `in_progress` before starting it, and mark it `completed` as soon as it finishes. Work one step at a time rather than marking everything complete at the end.

Create at least one todo before dispatching a subagent. The guard applies across turns and does not require plan files or special dispatch commands.

Example batch creation:

```json
{"action":"create","tasks":[{"subject":"Inspect implementation"},{"subject":"Update documentation"}]}
```

## Upstream and fork changes

This fork builds on [`@juicesharp/rpiv-todo`](https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-todo), which remains the task engine. It keeps the upstream tool schema shape, status transitions, dependencies, batch creation, replay state, and overlay UI. The fork replaces the verbose model-facing metadata with a short tool description and one guideline, adds safe missing-`action` inference, appends RPC plan snapshots, and adds the self-contained subagent plan guard.

## Development

```bash
npm ci
npm run check
```

`npm run check` runs the TypeScript typecheck and Node tests.

## License

MIT. Task management is based on [`@juicesharp/rpiv-todo`](https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-todo) by [@juicesharp](https://github.com/juicesharp), also MIT.
