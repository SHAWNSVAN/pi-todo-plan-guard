# Bug Patrol 第四批 #7 — pi-todo-plan-guard

- 基线提交：`d9266e83b16e77f8886d73509c579024920f1613`
- 复跑日期：2026-01-02
- 依赖：候选 worktree 临时软链主工作树 `node_modules`（未执行 `npm install`，提交前已移除）
- 真实 Pi RPC 脚本：`/Users/svan/orca/workspaces/pi-extensions/bug-patrol-validation-orchestrator/svan-pi-extensions/.rope/issues/bug-patrol-validation/evidence/todo/validate-rpc-7.mjs`

## 复跑命令与配置

```sh
mkdir -p experiments/bug-patrol-batch4-todo
BP_WORKTREE=/Users/svan/1developspace/pi-extensions/pi-todo-plan-guard \
  node /Users/svan/orca/workspaces/pi-extensions/bug-patrol-validation-orchestrator/svan-pi-extensions/.rope/issues/bug-patrol-validation/evidence/todo/validate-rpc-7.mjs \
  > experiments/bug-patrol-batch4-todo/baseline-rpc-7.json
BP_WORKTREE=/Users/svan/orca/workspaces/pi-todo-plan-guard/bug-patrol-batch4-todo \
  node /Users/svan/orca/workspaces/pi-extensions/bug-patrol-validation-orchestrator/svan-pi-extensions/.rope/issues/bug-patrol-validation/evidence/todo/validate-rpc-7.mjs \
  > experiments/bug-patrol-batch4-todo/candidate-rpc-7.json
```

`validate-rpc-7.mjs` 通过 `BP_WORKTREE` 加载对应检出的 `index.ts` 与 `node_modules` 中的 Pi CLI，使用独立临时 agent/session 目录与 mock 模型，不写共享验证证据目录。候选运行发生在提交前，因此 JSON 中 `baselineSha` 字段记录的是运行时的 `git rev-parse HEAD`（基线 `d9266e83...`），修复内容为该基线上本提交的工作区改动。

## 结果摘要

| 步骤 | 基线 | 候选 |
|---|---|---|
| 成功批量 create | `isError=false`，追加 `Plan:\n- [ ] Alpha\n- [ ] Beta` | 同左，未回退 |
| `clear` | `isError=false`，无 `Plan:` 快照 | `isError=false`，追加空快照 `Plan:` |
| clear 后成功 create | 追加 `Plan:\n- [ ] Gamma` | 同左，未回退 |
| delete 删到空 | `isError=false`，无 `Plan:` 快照 | `isError=false`，追加空快照 `Plan:` |
| clear 清理 tombstone | `isError=false`，无 `Plan:` 快照 | `isError=false`，追加空快照 `Plan:` |
| 空状态失败 update #99 | `isError=false`，`Error: #99 not found`，无快照 | `isError=true`，`Error: #99 not found`，无快照 |
| 有存活任务时失败 update #99 | `isError=false`，仍追加 `Plan:\n- [ ] Delta` | `isError=true`，无 `Plan:` 快照 |
| 成功 update 对照 | `isError=false`，追加 `Plan:\n- [x] Delta` | 同左，未回退 |

## 差异结论

- 根因：`withHostPlan` 未把 `clear` 计入计划变更 action，且空计划时直接返回原结果，导致宿主收不到清空信号；同时未根据上游 `details.error` 设置 `isError`，失败 mutation 仍会走快照追加。
- 修复：RPC 模式下将有 `details.error`（或已有 `isError`）的结果标记为 `isError: true` 且不追加 `Plan:`；`clear` 纳入快照 action；计划为空（clear 或删到空）时追加显式空快照 `Plan:`；非 RPC 模式直接返回原结果。
- 未触及 #8 同 ID 重连逻辑与 `subagent` guard（`op=reply` 判定保持不变）。

## 自动化检查

命令：`npm run check`（在候选 worktree 内）

结果：typecheck 通过；`node --test tests/*.test.mjs` 共 15 项全部通过（`pass 15`，`fail 0`），包含新增的 clear/删到空空快照、实时失败 `isError` 与无快照、无存活任务失败、成功快照对照及非 RPC 模式对照用例。
