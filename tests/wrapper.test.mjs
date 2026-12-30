import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const extensionModule = await jiti.import("../index.ts");
const extension = extensionModule.default ?? extensionModule;

function createPi() {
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
      events: { on: noOp, emit: noOp },
    },
    { get(target, property) { return property in target ? target[property] : noOp; } },
  );
}

function findDescriptions(value, path = "$", isPropertiesMap = false) {
  if (value === null || typeof value !== "object") return [];
  const found = !isPropertiesMap && Object.hasOwn(value, "description") ? [`${path}.description`] : [];
  for (const [key, child] of Object.entries(value)) {
    found.push(...findDescriptions(child, `${path}.${key}`, key === "properties"));
  }
  return found;
}

function loadTool() {
  const pi = createPi();
  extension(pi);
  assert.equal(pi.tools.length, 1);
  return { pi, tool: pi.tools[0] };
}

const ctx = { sessionManager: { getSessionId: () => "lean-wrapper-test" } };
const run = (tool, params) => tool.execute("call", params, new AbortController().signal, () => {}, ctx);

test("exposes the native flat schema without verbose field descriptions", () => {
  const { pi, tool } = loadTool();

  assert.equal(tool.name, "todo");
  assert.equal(tool.description, "Task tracker. action: create|update|list|get|delete|clear; status: pending|in_progress|completed|deleted. update/get/delete need id.");
  assert.equal(tool.promptSnippet, "");
  assert.equal(tool.promptGuidelines.length, 1);
  assert.deepEqual(findDescriptions(tool.parameters), []);
  assert.deepEqual(Object.keys(tool.parameters.properties), [
    "action", "id", "status", "subject", "tasks",
  ]);
  assert.deepEqual(tool.parameters.required, ["action"]);
  assert.equal(tool.prepareArguments?.({ subject: "inferred create" }).action, "create");
  assert.equal(tool.prepareArguments?.({ id: 1, status: "completed" }).action, "update");
  assert.equal(pi.commands.some(({ name }) => name === "todos"), true);
  assert.equal(pi.handlers.has("session_start"), true);
  assert.equal(pi.handlers.has("session_compact"), true);
  assert.equal(pi.handlers.has("session_tree"), true);
  assert.equal(pi.handlers.has("session_shutdown"), true);
});

test("passes flat parameters through every action and preserves the upstream replay envelope", async () => {
  const { tool } = loadTool();

  const created = await run(tool, {
    action: "create",
    subject: "Verify lean wrapper",
    description: "Preserve behavior",
    activeForm: "verifying lean wrapper",
    blockedBy: [],
    owner: "test",
    metadata: { source: "wrapper" },
  });
  assert.equal(created.details.action, "create");
  assert.equal(created.details.params.subject, "Verify lean wrapper");
  assert.equal(created.details.tasks.at(-1).metadata.source, "wrapper");
  const id = created.details.tasks.at(-1).id;

  const fetched = await run(tool, { action: "get", id });
  assert.equal(fetched.details.action, "get");
  assert.equal(fetched.details.params.id, id);

  const started = await run(tool, { action: "update", id, status: "in_progress" });
  assert.equal(started.details.tasks.find((task) => task.id === id).status, "in_progress");

  const completed = await run(tool, { action: "update", id, status: "completed" });
  assert.equal(completed.details.tasks.find((task) => task.id === id).status, "completed");

  const listed = await run(tool, { action: "list", status: "completed" });
  assert.equal(listed.details.action, "list");
  assert.equal(listed.details.params.status, "completed");
  assert.equal(typeof listed.details.nextId, "number");
  assert.equal(listed.details.tasks.some((task) => task.id === id), true);

  const deleted = await run(tool, { action: "delete", id });
  assert.equal(deleted.details.tasks.find((task) => task.id === id).status, "deleted");

  const cleared = await run(tool, { action: "clear" });
  assert.deepEqual(cleared.details.tasks, []);
  assert.equal(cleared.details.nextId, 1);
});

test("cooperates with collapsed display before registration", () => {
  const symbol = Symbol.for("@local/pi-collapsed-tools.display-service.v1");
  const decoratedNames = new Set();
  globalThis[symbol] = {
    version: 1,
    decoratedNames,
    decorate(tool) {
      decoratedNames.add(tool.name);
      return { ...tool, __collapsedTest: true };
    },
  };

  try {
    const { tool } = loadTool();
    assert.equal(tool.__collapsedTest, true);
    assert.equal(decoratedNames.has("todo"), true);
  } finally {
    delete globalThis[symbol];
  }
});

test("stays within a compact model-facing metadata budget", () => {
  const { tool } = loadTool();
  const schema = JSON.stringify({ description: tool.description, parameters: tool.parameters });

  assert.ok(schema.length <= 500, `todo schema metadata is ${schema.length} chars`);
});

test("prepareArguments infers get only for a bare id and never infers destructive or list actions", async () => {
  const { Value } = await import("typebox/value");
  const { tool } = loadTool();
  const prepare = (args) => tool.prepareArguments(args);
  const valid = (args) => Value.Check(tool.parameters, args);

  const bare = { id: 3 };
  assert.deepEqual(prepare(bare), { id: 3, action: "get" });
  assert.deepEqual(bare, { id: 3 });
  assert.equal(valid(prepare(bare)), true);
  assert.deepEqual(prepare({ id: 3, includeDeleted: true }), { id: 3, includeDeleted: true, action: "get" });
  assert.deepEqual(prepare(prepare(bare)), { id: 3, action: "get" });

  // Mutable fields keep the existing update rule; explicit actions are never rewritten.
  assert.equal(prepare({ id: 3, status: "completed" }).action, "update");
  assert.equal(prepare({ id: 3, subject: "x" }).action, "update");
  for (const action of ["delete", "clear", "list", "update"]) {
    assert.deepEqual(prepare({ id: 3, action }), { id: 3, action });
  }

  // Ambiguous or non-id input stays untouched and still fails validation.
  for (const args of [{}, { includeDeleted: true }, { status: "pending" }, { id: 3, blockedBy: [1] }, { id: 3, unknown: 1 }]) {
    assert.equal(prepare(args).action, undefined);
    assert.equal(valid(prepare(args)), false);
  }
});
