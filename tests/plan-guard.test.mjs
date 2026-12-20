import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { beforeEach } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const indexUrl = new URL("../index.ts", import.meta.url).href;
const jitiUrl = import.meta.resolve("jiti");
const extensionModule = await jiti.import("../index.ts");
const extension = extensionModule.default ?? extensionModule;
const store = await jiti.import("@juicesharp/rpiv-todo/state/store.ts");

function createPi() {
	const tools = [];
	const handlers = new Map();
	const noOp = () => undefined;
	return new Proxy(
		{
			tools,
			handlers,
			registerTool(tool) {
				tools.push(tool);
			},
			registerCommand() {},
			registerShortcut() {},
			on(event, handler) {
				const listeners = handlers.get(event) ?? [];
				listeners.push(handler);
				handlers.set(event, listeners);
			},
			async emit(event, payload, ctx) {
				for (const handler of handlers.get(event) ?? []) {
					await handler(payload, ctx);
				}
			},
			events: { on: noOp, emit: noOp },
		},
		{ get(target, property) { return property in target ? target[property] : noOp; } },
	);
}

let sessionCounter = 0;

function createHarness(sessionId = `plan-guard-${++sessionCounter}`) {
	const pi = createPi();
	extension(pi);
	const todo = pi.tools.find((tool) => tool.name === "todo");
	assert.ok(todo, "todo tool registered");
	const ctx = {
		mode: "interactive",
		hasUI: false,
		sessionManager: {
			getSessionId: () => sessionId,
			getBranch: () => [],
		},
	};
	return {
		pi,
		ctx,
		sessionId,
		todo,
		call: async (toolName, input = {}) => {
			for (const handler of pi.handlers.get("tool_call") ?? []) {
				const result = await handler({ toolName, input }, ctx);
				if (result) return result;
			}
			return undefined;
		},
		todoRun: (params) =>
			todo.execute("call", params, new AbortController().signal, () => {}, ctx),
		turn: (prompt) =>
			pi.emit("before_agent_start", { messageType: "user", prompt }, ctx),
		start: (event = {}) => pi.emit("session_start", event, ctx),
	};
}

beforeEach(() => {
	store.__resetState?.();
	extensionModule.__resetRpcSessions?.();
});

test("blocks subagent dispatch without a todo plan and allows non-dispatch tools", async () => {
	const h = createHarness();
	await h.start();
	await h.turn("帮我改一下");

	const blocked = await h.call("subagent", {
		op: "run",
		prompt: "按 docs/tasks/x.md 工作",
		description: "do work",
		subagent_type: "worker",
	});
	assert.equal(blocked?.block, true);
	assert.match(blocked.reason, /todo/);
	assert.match(blocked.reason, /计划/);

	assert.equal((await h.call("edit", { path: "x" }))?.block, undefined);
	assert.equal((await h.call("bash", { command: "orca agent launch --prompt y" }))?.block, undefined);
	assert.equal((await h.call("bash", { command: "orca worktree create x" }))?.block, undefined);
	assert.equal((await h.call("bash", { command: "orca-ide agent launch --prompt y" }))?.block, undefined);
	assert.equal((await h.call("ctx_execute", { language: "shell", code: "orca agent launch --prompt y" }))?.block, undefined);
	assert.equal((await h.call("ctx_batch", { commands: [{ label: "x", command: "orca worktree create x" }] }))?.block, undefined);
	assert.equal((await h.call("ctx_search", { queries: ["orca agent launch"] }))?.block, undefined);
	assert.equal((await h.call("subagent", { op: "run", prompt: "still blocked" }))?.block, true);

	await h.todoRun({ action: "create", subject: "拆分任务" });
	assert.equal((await h.call("subagent", { op: "run", prompt: "now allowed" }))?.block, undefined);
});

test("batch create and already-existing session todos both count as a plan", async () => {
	const h = createHarness();
	assert.equal((await h.call("subagent", { op: "run", prompt: "blocked" }))?.block, true);

	await h.todoRun({
		action: "create",
		tasks: [{ subject: "步骤一" }, { subject: "步骤二" }],
	});
	assert.equal((await h.call("subagent", { op: "run", prompt: "allowed" }))?.block, undefined);

	const existing = createHarness(h.sessionId);
	assert.equal((await existing.call("subagent", { op: "run", prompt: "existing plan" }))?.block, undefined);
});

test("every turn requires a plan until a todo exists, regardless of document paths", async () => {
	const h = createHarness();
	await h.turn("first turn");
	await h.turn("按 docs/units/expedition-bench-split.md 工作");
	assert.equal((await h.call("subagent", { op: "run", prompt: "blocked" }))?.block, true);
	await h.turn("按 docs/tasks/split-bench.md 工作");
	assert.equal((await h.call("subagent", { op: "run", prompt: "blocked" }))?.block, true);

	await h.todoRun({ action: "create", subject: "计划" });
	await h.turn("later turn");
	assert.equal((await h.call("subagent", { op: "run", prompt: "allowed" }))?.block, undefined);
});

test("subagent result, steer, and help are not dispatches", async () => {
	const h = createHarness();
	for (const input of [
		{ op: "result", agent_id: "a" },
		{ op: "steer", agent_id: "a", message: "continue" },
		{ op: "help", input: "run" },
	]) {
		assert.equal((await h.call("subagent", input))?.block, undefined);
	}
	assert.equal((await h.call("subagent", { prompt: "run-like without op" }))?.block, true);
	assert.equal((await h.call("subagent", { subagent_type: "worker" }))?.block, true);
});

test("a failed todo create does not count as a plan", async () => {
	const h = createHarness();
	await h.todoRun({ action: "create" });
	assert.equal((await h.call("subagent", { op: "run", prompt: "blocked" }))?.block, true);

	await h.todoRun({ action: "create", tasks: [{ subject: " " }] });
	assert.equal((await h.call("subagent", { op: "run", prompt: "still blocked" }))?.block, true);

	await h.todoRun({ action: "create", subject: "有效计划" });
	assert.equal((await h.call("subagent", { op: "run", prompt: "allowed" }))?.block, undefined);
});

test("loads and works from an empty directory without project files", () => {
	const script = `
import { createJiti } from ${JSON.stringify(jitiUrl)};
const jiti = createJiti(import.meta.url, { moduleCache: false });
const mod = await jiti.import(${JSON.stringify(indexUrl)});
const extension = mod.default ?? mod;
const handlers = new Map();
const tools = [];
const noOp = () => undefined;
const pi = new Proxy({
  registerTool(tool) { tools.push(tool); },
  registerCommand() {},
  registerShortcut() {},
  on(event, handler) {
    const listeners = handlers.get(event) ?? [];
    listeners.push(handler);
    handlers.set(event, listeners);
  },
  events: { on: noOp, emit: noOp },
}, { get(target, property) { return property in target ? target[property] : noOp; } });
extension(pi);
const ctx = {
  mode: "interactive",
  hasUI: false,
  sessionManager: { getSessionId: () => "empty-dir-session", getBranch: () => [] },
};
async function call(input) {
  for (const handler of handlers.get("tool_call") ?? []) {
    const result = await handler({ toolName: "subagent", input }, ctx);
    if (result) return result;
  }
  return undefined;
}
const blocked = await call({ op: "run", prompt: "x" });
const todo = tools.find((tool) => tool.name === "todo");
await todo.execute("call", { action: "create", subject: "plan" }, new AbortController().signal, () => {}, ctx);
const allowed = await call({ op: "run", prompt: "x" });
if (blocked?.block !== true || allowed !== undefined) {
  console.error(JSON.stringify({ blocked, allowed }));
  process.exit(1);
}
`;
	const dir = mkdtempSync(join(tmpdir(), "rpiv-todo-lean-empty-"));
	try {
		const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
			cwd: dir,
			encoding: "utf8",
		});
		assert.equal(result.status, 0, result.stderr || result.stdout);
		assert.equal(result.stdout.trim(), "");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
