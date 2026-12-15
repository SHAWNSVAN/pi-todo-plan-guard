import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const { registerPlanGuard } = await jiti.import("../index.ts");

function harness() {
	const handlers = {};
	registerPlanGuard({ on: (name, fn) => { handlers[name] = fn; } });
	return {
		turn: (prompt) => handlers.before_agent_start({ messageType: "user", prompt }),
		call: (toolName, input = {}) => handlers.tool_call({ toolName, input }),
	};
}

test("unit session must publish a todo plan before dispatching", () => {
	const h = harness();
	h.turn("按 docs/units/expedition-bench-split.md 工作");
	assert.equal(h.call("edit")?.block, undefined);
	assert.equal(h.call("bash", { command: "git commit -am x" })?.block, undefined);
	assert.equal(h.call("bash", { command: "orca agent list" })?.block, undefined);
	assert.equal(h.call("subagent")?.block, true);
	assert.equal(h.call("bash", { command: "orca worktree create x" })?.block, true);
	assert.equal(h.call("bash", { command: "orca agent launch --prompt y" })?.block, true);
	assert.equal(h.call("bash", { command: "orca-ide agent launch --prompt y" })?.block, true);
	// Dispatch hidden in context-mode execution counts too.
	assert.equal(h.call("ctx_execute", { language: "shell", code: "orca agent launch --prompt y" })?.block, true);
	assert.equal(h.call("ctx_batch", { commands: [{ label: "x", command: "orca worktree create x" }] })?.block, true);
	assert.equal(h.call("ctx_execute", { language: "javascript", code: "console.log(1)" })?.block, undefined);
	assert.equal(h.call("ctx_search", { queries: ["orca agent launch"] })?.block, undefined);
	h.call("todo", { action: "create", tasks: [{ subject: "拆分" }] });
	assert.equal(h.call("subagent")?.block, undefined);
	assert.equal(h.call("bash", { command: "orca worktree create x" })?.block, undefined);
	assert.equal(h.call("ctx_execute", { language: "shell", code: "orca agent launch --prompt y" })?.block, undefined);
});

test("task sessions and later turns are exempt", () => {
	const executor = harness();
	executor.turn("按 docs/tasks/split-bench.md 工作");
	assert.equal(executor.call("subagent")?.block, undefined);
	const h = harness();
	h.turn("帮我改一下");
	h.turn("按 docs/units/expedition-bench-split.md 工作");
	assert.equal(h.call("subagent")?.block, undefined);
});
