import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const extensionModule = await jiti.import("../index.ts");
const extension = extensionModule.default;
const store = await jiti.import("@juicesharp/rpiv-todo/state/store.ts");
const { __resetState } = store;

const mockTheme = {
  fg: (_c, text) => text,
  strikethrough: (text) => text,
};

function createMockUi() {
  const widgets = new Map();
  return {
    widgets,
    theme: mockTheme,
    setWidget(key, factory, options) {
      if (!factory) {
        widgets.delete(key);
        return;
      }
      let renderedLines = [];
      const tui = {
        requestRender() {
          const comp = factory(tui, mockTheme);
          renderedLines = comp.render(80);
          widgets.set(key, { renderedLines, options });
        },
      };
      const comp = factory(tui, mockTheme);
      renderedLines = comp.render(80);
      widgets.set(key, { renderedLines, options });
    },
    notify(_msg, _type) {},
  };
}

function createMockPi() {
  const tools = [];
  const commands = [];
  const shortcuts = [];
  const handlers = new Map();
  const noOp = () => undefined;
  return new Proxy(
    {
      tools,
      commands,
      shortcuts,
      handlers,
      registerTool(tool) { tools.push(tool); },
      registerCommand(name, command) { commands.push({ name, command }); },
      registerShortcut(key, shortcut) { shortcuts.push({ key, shortcut }); },
      on(event, handler) {
        const listeners = handlers.get(event) ?? [];
        listeners.push(handler);
        handlers.set(event, listeners);
      },
      async emit(eventType, event, ctx) {
        const listeners = handlers.get(eventType) ?? [];
        for (const handler of listeners) {
          await handler(event, ctx);
        }
      },
    },
    { get(target, property) { return property in target ? target[property] : noOp; } },
  );
}

let sessionCounter = 0;

function createRpcCtx(sessionId, ui) {
  const id = `${sessionId}-${++sessionCounter}`;
  return {
    mode: "rpc",
    hasUI: true,
    ui,
    sessionManager: {
      getSessionId: () => id,
      getBranch: () => [],
    },
  };
}

beforeEach(() => {
  __resetState();
});

test("supports isolated concurrent RPC sessions with independent overlay widgets", async () => {
  const pi = createMockPi();
  extension(pi);
  const tool = pi.tools.find((t) => t.name === "todo");
  assert.ok(tool, "todo tool registered");

  const ui1 = createMockUi();
  const ctx1 = createRpcCtx("rpc-session-1", ui1);

  const ui2 = createMockUi();
  const ctx2 = createRpcCtx("rpc-session-2", ui2);

  // 1. Start session 1
  await pi.emit("session_start", {}, ctx1);
  assert.equal(ui1.widgets.has("rpiv-todos"), false, "No widget when empty in session 1");

  // 2. Start session 2
  await pi.emit("session_start", {}, ctx2);
  assert.equal(ui2.widgets.has("rpiv-todos"), false, "No widget when empty in session 2");

  // 3. Create a task in session 1
  const signal = new AbortController().signal;
  await tool.execute("call-1", { action: "create", subject: "Task in Session 1" }, signal, () => {}, ctx1);
  await pi.emit("tool_execution_end", { toolName: "todo", isError: false }, ctx1);

  assert.equal(ui1.widgets.has("rpiv-todos"), true, "Session 1 has widget registered");
  assert.equal(ui2.widgets.has("rpiv-todos"), false, "Session 2 has NO widget registered");
  const s1Lines = ui1.widgets.get("rpiv-todos").renderedLines.join("\n");
  assert.ok(s1Lines.includes("Task in Session 1"), "Session 1 widget shows its own task");

  // 4. Create two tasks in session 2
  await tool.execute("call-2", { action: "create", subject: "Session 2 Task A" }, signal, () => {}, ctx2);
  await tool.execute("call-3", { action: "create", subject: "Session 2 Task B" }, signal, () => {}, ctx2);
  await pi.emit("tool_execution_end", { toolName: "todo", isError: false }, ctx2);

  assert.equal(ui2.widgets.has("rpiv-todos"), true, "Session 2 has widget registered");
  const s2Lines = ui2.widgets.get("rpiv-todos").renderedLines.join("\n");
  assert.ok(s2Lines.includes("Session 2 Task A"), "Session 2 widget shows task A");
  assert.ok(s2Lines.includes("Session 2 Task B"), "Session 2 widget shows task B");
  assert.ok(!s2Lines.includes("Task in Session 1"), "Session 2 does NOT see session 1 task");

  // Verify Session 1 still has only its own task
  const s1LinesAfter = ui1.widgets.get("rpiv-todos").renderedLines.join("\n");
  assert.ok(s1LinesAfter.includes("Task in Session 1"), "Session 1 still has its own task");
  assert.ok(!s1LinesAfter.includes("Session 2 Task"), "Session 1 does NOT see session 2 tasks");

  // 5. Shutdown session 1, verify session 2 remains intact
  await pi.emit("session_shutdown", {}, ctx1);
  assert.equal(ui1.widgets.has("rpiv-todos"), false, "Session 1 widget cleared on shutdown");
  assert.equal(ui2.widgets.has("rpiv-todos"), true, "Session 2 widget remains active");

  // 6. Complete task in session 2 and refresh
  await tool.execute("call-4", { action: "update", id: 1, status: "completed" }, signal, () => {}, ctx2);
  await pi.emit("tool_execution_end", { toolName: "todo", isError: false }, ctx2);
  const s2LinesUpdated = ui2.widgets.get("rpiv-todos").renderedLines.join("\n");
  assert.ok(s2LinesUpdated.includes("Todos (1/2)"), "Session 2 widget reflected completed task count");
});

test("appends a host-readable plan snapshot to RPC mutations only", async () => {
  const pi = createMockPi();
  extension(pi);
  const tool = pi.tools.find((t) => t.name === "todo");
  const signal = new AbortController().signal;
  const run = (params, ctx) => tool.execute("call", params, signal, () => {}, ctx);
  const texts = (result) => result.content.map((part) => part.text);
  const rpcCtx = createRpcCtx("rpc-plan", createMockUi());

  await run({ action: "create", subject: "Read\nfiles" }, rpcCtx);
  await run({ action: "create", subject: "Edit code" }, rpcCtx);
  await run({ action: "create", subject: "Dropped" }, rpcCtx);
  await run({ action: "update", id: 1, status: "completed" }, rpcCtx);
  await run({ action: "delete", id: 3 }, rpcCtx);
  const updated = await run({ action: "update", id: 2, status: "in_progress" }, rpcCtx);
  assert.equal(texts(updated).at(-1), "Plan:\n- [x] Read files\n- [in_progress] Edit code");

  const listed = await run({ action: "list" }, rpcCtx);
  assert.ok(!texts(listed).some((text) => text.startsWith("Plan:")), "read-only actions add no snapshot");

  const cliCtx = { mode: "interactive", hasUI: false, sessionManager: { getSessionId: () => "cli-plan", getBranch: () => [] } };
  const cli = await run({ action: "create", subject: "CLI task" }, cliCtx);
  assert.ok(!texts(cli).some((text) => text.startsWith("Plan:")), "non-RPC output is unchanged");
});

test("emits an explicit empty Plan snapshot when clear or delete empties the plan", async () => {
  const pi = createMockPi();
  extension(pi);
  const tool = pi.tools.find((t) => t.name === "todo");
  const signal = new AbortController().signal;
  const run = (params, ctx) => tool.execute("call", params, signal, () => {}, ctx);
  const texts = (result) => result.content.map((part) => part.text);
  const rpcCtx = createRpcCtx("rpc-empty-plan", createMockUi());

  const created = await run({ action: "create", tasks: [{ subject: "One" }, { subject: "Two" }] }, rpcCtx);
  assert.deepEqual(texts(created).at(-1), "Plan:\n- [ ] One\n- [ ] Two");

  const cleared = await run({ action: "clear" }, rpcCtx);
  assert.equal(cleared.isError, undefined);
  assert.equal(texts(cleared).at(-1), "Plan:", "clear must emit an explicit empty snapshot");

  await run({ action: "create", subject: "Last" }, rpcCtx);
  const deletedLast = await run({ action: "delete", id: 1 }, rpcCtx);
  assert.equal(deletedLast.isError, undefined);
  assert.equal(texts(deletedLast).at(-1), "Plan:", "deleting the last live task must emit an explicit empty snapshot");

  const recreated = await run({ action: "create", tasks: [{ subject: "A" }, { subject: "B" }] }, rpcCtx);
  assert.equal(recreated.details.nextId - 1, 3);
  const deletedOne = await run({ action: "delete", id: 2 }, rpcCtx);
  assert.equal(texts(deletedOne).at(-1), "Plan:\n- [ ] B");
});

test("marks RPC failures with isError and appends no Plan snapshot", async () => {
  const pi = createMockPi();
  extension(pi);
  const tool = pi.tools.find((t) => t.name === "todo");
  const signal = new AbortController().signal;
  const run = (params, ctx) => tool.execute("call", params, signal, () => {}, ctx);
  const texts = (result) => result.content.map((part) => part.text);
  const rpcCtx = createRpcCtx("rpc-failure", createMockUi());

  const emptyFailure = await run({ action: "update", id: 99, status: "completed" }, rpcCtx);
  assert.equal(emptyFailure.isError, true);
  assert.equal(emptyFailure.details.error, "#99 not found");
  assert.ok(!texts(emptyFailure).some((text) => text.startsWith("Plan:")));

  const live = await run({ action: "create", subject: "Delta" }, rpcCtx);
  assert.equal(texts(live).at(-1), "Plan:\n- [ ] Delta");

  for (const params of [
    { action: "update", id: 99, status: "completed" },
    { action: "delete", id: 99 },
    { action: "create", subject: "   " },
  ]) {
    const failed = await run(params, rpcCtx);
    assert.equal(failed.isError, true, `expected isError for ${JSON.stringify(params)}`);
    assert.ok(failed.details.error, "failure keeps details.error");
    assert.ok(!texts(failed).some((text) => text.startsWith("Plan:")), "failure must not append a Plan snapshot");
  }

  const afterFailure = await run({ action: "update", id: 1, status: "completed" }, rpcCtx);
  assert.equal(afterFailure.isError, undefined);
  assert.equal(texts(afterFailure).at(-1), "Plan:\n- [x] Delta");
});

test("keeps non-RPC failure results and plan output unchanged", async () => {
  const pi = createMockPi();
  extension(pi);
  const tool = pi.tools.find((t) => t.name === "todo");
  const signal = new AbortController().signal;
  const run = (params, ctx) => tool.execute("call", params, signal, () => {}, ctx);
  const texts = (result) => result.content.map((part) => part.text);
  const cliCtx = {
    mode: "interactive",
    hasUI: false,
    sessionManager: { getSessionId: () => "cli-failure", getBranch: () => [] },
  };

  await run({ action: "create", subject: "CLI task" }, cliCtx);
  const failed = await run({ action: "update", id: 99, status: "completed" }, cliCtx);
  assert.equal(failed.isError, undefined);
  assert.equal(failed.details.error, "#99 not found");
  assert.ok(!texts(failed).some((text) => text.startsWith("Plan:")));

  const cleared = await run({ action: "clear" }, cliCtx);
  assert.equal(cleared.isError, undefined);
  assert.ok(!texts(cleared).some((text) => text.startsWith("Plan:")));
});
