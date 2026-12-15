import type { ExtensionAPI, ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import todo from "@juicesharp/rpiv-todo";
import { replayFromBranch } from "@juicesharp/rpiv-todo/state/replay.ts";
import { evictSession, getState, replaceState, sid } from "@juicesharp/rpiv-todo/state/store.ts";
import { TOOL_NAME } from "@juicesharp/rpiv-todo/todo.ts";
import { TodoOverlay } from "@juicesharp/rpiv-todo/todo-overlay.ts";

const COLLAPSED_DISPLAY_SERVICE = Symbol.for(
	"@local/pi-collapsed-tools.display-service.v1",
);

type CollapsedDisplayTool = { name: string };
type CollapsedDisplayService = {
	readonly version: 1;
	decorate<T extends CollapsedDisplayTool>(tool: T): T;
};

function decorateWithCollapsedDisplay<T extends CollapsedDisplayTool>(tool: T): T {
	const services = globalThis as unknown as Record<PropertyKey, unknown>;
	const candidate = services[COLLAPSED_DISPLAY_SERVICE];
	if (!candidate || typeof candidate !== "object") return tool;
	const service = candidate as Partial<CollapsedDisplayService>;
	return service.version === 1 && typeof service.decorate === "function"
		? service.decorate(tool)
		: tool;
}

const TOOL_DESCRIPTION = "Task tracker. action is required: create|update|list|get|delete|clear; create needs subject; update/get/delete need id.";
const PROMPT_SNIPPET = "";
const PROMPT_GUIDELINES = [
	"todo: Use for multi-step tasks; set each step in_progress before starting it and completed as soon as it finishes, one at a time, never batched at the end. update needs changed fields; list accepts status/includeDeleted; clear removes all; create supports blockedBy or a tasks[] batch; update supports addBlockedBy/removeBlockedBy.",
];

function prepareTodoArguments(args: unknown): unknown {
	if (!args || typeof args !== "object" || Array.isArray(args)) return args;
	const input = { ...(args as Record<string, unknown>) };
	if (input.action !== undefined) return input;
	const mutableFields = [
		"subject", "description", "activeForm", "status", "owner", "metadata", "addBlockedBy", "removeBlockedBy",
	];
	if (input.id !== undefined && mutableFields.some((field) => field in input)) input.action = "update";
	else if (typeof input.subject === "string") input.action = "create";
	else if (input.id !== undefined && Object.keys(input).every((key) => key === "id" || key === "includeDeleted")) input.action = "get";
	return input;
}

const HOST_PLAN_ACTIONS = new Set(["create", "update", "delete"]);
const HOST_PLAN_MARKS: Record<string, string> = { pending: " ", in_progress: "in_progress", completed: "x" };

// Codex Desktop via codexhost drops custom widgets, but turns a todo tool result's
// `- [status] step` lines into its native plan panel. Append the full snapshot after
// mutations in RPC mode only, so TUI output and model tokens stay unchanged there.
function withHostPlan(result: any, params: unknown, ctx: ExtensionContext): any {
	if (ctx?.mode !== "rpc" || !HOST_PLAN_ACTIONS.has((params as { action?: string })?.action ?? "")) return result;
	if (!Array.isArray(result?.content)) return result;
	const lines = getState(sid(ctx)).tasks
		.filter((task: any) => task.status in HOST_PLAN_MARKS)
		.map((task: any) => `- [${HOST_PLAN_MARKS[task.status]}] ${String(task.subject).replace(/\s+/g, " ").trim()}`);
	if (lines.length === 0) return result;
	return { ...result, content: [...result.content, { type: "text", text: `Plan:\n${lines.join("\n")}` }] };
}

function removeSchemaDescriptions(value: unknown, seen = new Set<object>(), isPropertiesMap = false): void {
	if (value === null || typeof value !== "object" || seen.has(value)) return;
	seen.add(value);
	if (!isPropertiesMap) delete (value as Record<string, unknown>).description;
	for (const [key, child] of Object.entries(value)) {
		removeSchemaDescriptions(child, seen, key === "properties");
	}
}

function isStaleCtxError(e: unknown): boolean {
	return e instanceof Error && e.message.includes("Session is no longer valid");
}

interface RpcSessionEntry {
	sessionId: string;
	uiCtx: ExtensionUIContext | undefined;
	overlay: TodoOverlay;
	generation: number;
}

const rpcSessions = new Map<string, RpcSessionEntry>();

export function __resetRpcSessions(): void {
	rpcSessions.clear();
}

function createRpcSessionOverlay(sessionId: string): TodoOverlay {
	const overlay = new TodoOverlay();
	const host = overlay as unknown as {
		lastNextId?: number;
		resetCompletedDisplayState(): void;
		completedTaskIdsPendingHide: Set<number>;
		hiddenCompletedTaskIds: Set<number>;
		getSnapshot(): { tasks: any[]; nextId: number };
	};

	host.getSnapshot = function () {
		const state = getState(sessionId);
		if (this.lastNextId !== undefined && state.nextId < this.lastNextId) {
			this.resetCompletedDisplayState();
		}
		this.lastNextId = state.nextId;
		const completedTaskIds = new Set(
			state.tasks.filter((task: any) => task.status === "completed").map((task: any) => task.id),
		);
		for (const taskId of this.completedTaskIdsPendingHide) {
			if (!completedTaskIds.has(taskId)) this.completedTaskIdsPendingHide.delete(taskId);
		}
		for (const taskId of this.hiddenCompletedTaskIds) {
			if (!completedTaskIds.has(taskId)) this.hiddenCompletedTaskIds.delete(taskId);
		}
		return { tasks: [...state.tasks], nextId: state.nextId };
	};

	return overlay;
}

function getOrCreateRpcEntry(id: string, ctx: ExtensionContext): RpcSessionEntry {
	let entry = rpcSessions.get(id);
	if (!entry) {
		entry = {
			sessionId: id,
			uiCtx: ctx.ui,
			overlay: createRpcSessionOverlay(id),
			generation: 0,
		};
		rpcSessions.set(id, entry);
	}
	if (ctx.ui && entry.uiCtx !== ctx.ui) {
		entry.uiCtx = ctx.ui;
		entry.overlay.setUICtx(ctx.ui);
	}
	return entry;
}

async function handleSessionStart(
	event: unknown,
	ctx: ExtensionContext,
	upstreamHandler?: (event: unknown, ctx: ExtensionContext) => unknown,
): Promise<void> {
	if (!ctx || ctx.mode !== "rpc") {
		await upstreamHandler?.(event, ctx);
		return;
	}

	let id: string;
	try {
		id = sid(ctx);
		replaceState(id, replayFromBranch(ctx as never));
	} catch (e) {
		if (!isStaleCtxError(e)) throw e;
		return;
	}

	if (!ctx.hasUI || !ctx.ui) return;

	const entry = getOrCreateRpcEntry(id, ctx);
	entry.overlay.setUICtx(ctx.ui);
	entry.overlay.resetCompletedDisplayState();
	entry.generation++;
	entry.overlay.update();
}

async function handleToolExecutionEnd(
	event: any,
	ctx: ExtensionContext,
	upstreamHandler?: (event: unknown, ctx: ExtensionContext) => unknown,
): Promise<void> {
	if (!ctx || ctx.mode !== "rpc") {
		await upstreamHandler?.(event, ctx);
		return;
	}

	if (event?.toolName !== TOOL_NAME || event?.isError) return;

	let id: string;
	try {
		id = sid(ctx);
	} catch (e) {
		if (!isStaleCtxError(e)) throw e;
		return;
	}

	if (!ctx.hasUI || !ctx.ui) return;

	const entry = getOrCreateRpcEntry(id, ctx);
	entry.overlay.setUICtx(ctx.ui);
	entry.overlay.update();
}

async function handleSessionCompact(
	event: unknown,
	ctx: ExtensionContext,
	upstreamHandler?: (event: unknown, ctx: ExtensionContext) => unknown,
): Promise<void> {
	if (!ctx || ctx.mode !== "rpc") {
		await upstreamHandler?.(event, ctx);
		return;
	}

	let id: string;
	try {
		id = sid(ctx);
		replaceState(id, replayFromBranch(ctx as never));
	} catch (e) {
		if (!isStaleCtxError(e)) throw e;
		return;
	}

	const entry = rpcSessions.get(id);
	if (entry) {
		entry.overlay.resetCompletedDisplayState();
		entry.overlay.update();
	}
}

async function handleSessionTree(
	event: unknown,
	ctx: ExtensionContext,
	upstreamHandler?: (event: unknown, ctx: ExtensionContext) => unknown,
): Promise<void> {
	if (!ctx || ctx.mode !== "rpc") {
		await upstreamHandler?.(event, ctx);
		return;
	}

	let id: string;
	try {
		id = sid(ctx);
		replaceState(id, replayFromBranch(ctx as never));
	} catch (e) {
		if (!isStaleCtxError(e)) throw e;
		return;
	}

	const entry = rpcSessions.get(id);
	if (entry) {
		entry.overlay.resetCompletedDisplayState();
		entry.overlay.update();
	}
}

async function handleSessionShutdown(
	event: unknown,
	ctx: ExtensionContext,
	upstreamHandler?: (event: unknown, ctx: ExtensionContext) => unknown,
): Promise<void> {
	if (!ctx || ctx.mode !== "rpc") {
		await upstreamHandler?.(event, ctx);
		return;
	}

	let id: string;
	try {
		id = sid(ctx);
	} catch {
		return;
	}

	evictSession(id);
	const entry = rpcSessions.get(id);
	if (entry) {
		entry.overlay.dispose();
		rpcSessions.delete(id);
	}
}

async function handleAgentStart(
	event: unknown,
	ctx: ExtensionContext,
	upstreamHandler?: (event: unknown, ctx: ExtensionContext) => unknown,
): Promise<void> {
	if (!ctx || ctx.mode !== "rpc") {
		await upstreamHandler?.(event, ctx);
		return;
	}

	let id: string;
	try {
		id = sid(ctx);
	} catch {
		return;
	}

	const entry = rpcSessions.get(id);
	entry?.overlay.hideCompletedTasksFromPreviousTurn();
}

function handleShortcut(
	ctx: ExtensionContext,
	upstreamHandler?: (ctx: ExtensionContext) => unknown,
): void {
	if (!ctx || ctx.mode !== "rpc") {
		upstreamHandler?.(ctx);
		return;
	}

	if (!ctx.hasUI) return;
	let id: string;
	try {
		id = sid(ctx);
	} catch {
		return;
	}

	const entry = rpcSessions.get(id);
	if (entry?.overlay.isRegistered()) {
		entry.overlay.toggleCollapse();
	}
}

// Plan guard (personal): an orchestrator dispatched with a Unit file must
// publish its plan as a todo list before dispatching work, so the user can
// see the split instead of watching silent execution. Other operations are
// unrestricted; executor task sessions are exempt.
const PLAN_GUARD_UNIT = /docs\/units\//;
const PLAN_GUARD_DISPATCH_BASH =
	/\borca(?:-ide)?\s+(agent\s+launch|worktree\s+create|terminal\s+(create|send))\b/;
// context-mode execution tools run code/commands too, and its routing pushes
// shell work into them instead of bash, so dispatch hidden in ctx code must
// count as dispatch. Scanning the whole input may false-positive on code
// that merely mentions a dispatch command; pre-plan that cost is trivial.
const PLAN_GUARD_CTX_EXECUTE = new Set([
	"ctx_execute",
	"ctx_batch",
	"ctx_batch_execute",
	"ctx_execute_file",
]);

export function registerPlanGuard(pi: ExtensionAPI): void {
	let firstTurn = true;
	let planRequired = false;
	let planned = false;

	pi.on("session_start", (_event, ctx) => {
		planRequired = false;
		planned = false;
		firstTurn = !ctx.sessionManager
			.getBranch()
			.some((entry) => entry.type === "message" && entry.message.role === "user");
	});

	pi.on("before_agent_start", (event) => {
		if (event.messageType !== "user") return;
		planRequired = firstTurn && PLAN_GUARD_UNIT.test(event.prompt);
		planned = false;
		firstTurn = false;
	});

	pi.on("tool_call", (event) => {
		if (event.toolName === "todo") {
			const input = event.input as
				| { action?: string; tasks?: unknown[]; subject?: string }
				| undefined;
			if (input?.action === "create" || input?.tasks?.length || input?.subject) {
				planned = true;
			}
			return;
		}
		if (!planRequired || planned) return;
		const dispatching =
			event.toolName === "subagent" ||
			(event.toolName === "bash" &&
				typeof event.input?.command === "string" &&
				PLAN_GUARD_DISPATCH_BASH.test(event.input.command)) ||
			(PLAN_GUARD_CTX_EXECUTE.has(event.toolName) &&
				PLAN_GUARD_DISPATCH_BASH.test(JSON.stringify(event.input ?? {})));
		if (!dispatching) return;
		return {
			block: true,
			reason:
				"先把计划写出来：用 todo 工具建任务清单（拆分、顺序、依赖），再派活。其他操作不受此限。",
		};
	});
}

export default function (pi: ExtensionAPI): void {
	const leanPi = new Proxy(pi, {
		get(target, property) {
			if (property === "registerTool") {
				return (tool: Parameters<ExtensionAPI["registerTool"]>[0]) => {
					if (tool.name === "todo") {
						removeSchemaDescriptions(tool.parameters);
						return target.registerTool(decorateWithCollapsedDisplay({
							...tool,
							description: TOOL_DESCRIPTION,
							promptSnippet: PROMPT_SNIPPET,
							promptGuidelines: PROMPT_GUIDELINES,
							prepareArguments: (args) => prepareTodoArguments(tool.prepareArguments?.(args) ?? args) as never,
							execute: async (toolCallId, params, signal, onUpdate, ctx) =>
								withHostPlan(await tool.execute(toolCallId, params, signal, onUpdate, ctx), params, ctx),
						}));
					}
					return target.registerTool(decorateWithCollapsedDisplay(tool));
				};
			}

			if (property === "on") {
				return (event: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => {
					switch (event) {
						case "session_start":
							return target.on("session_start", (e, ctx) => handleSessionStart(e, ctx, handler));
						case "tool_execution_end":
							return target.on("tool_execution_end", (e, ctx) => handleToolExecutionEnd(e, ctx, handler));
						case "session_compact":
							return target.on("session_compact", (e, ctx) => handleSessionCompact(e, ctx, handler));
						case "session_tree":
							return target.on("session_tree", (e, ctx) => handleSessionTree(e, ctx, handler));
						case "session_shutdown":
							return target.on("session_shutdown", (e, ctx) => handleSessionShutdown(e, ctx, handler));
						case "agent_start":
							return target.on("agent_start", (e, ctx) => handleAgentStart(e, ctx, handler));
						default:
							return target.on(event as never, handler as never);
					}
				};
			}

			if (property === "registerShortcut") {
				return (key: string, shortcut: { description?: string; handler: (ctx: ExtensionContext) => unknown }) => {
					const wrappedShortcut = {
						...shortcut,
						handler: (ctx: ExtensionContext) => handleShortcut(ctx, shortcut.handler),
					};
					return target.registerShortcut(key as never, wrappedShortcut as never);
				};
			}

			if (property === "registerCommand") {
				return (name: string, command: { description?: string; handler: (args: string, ctx: ExtensionContext) => unknown }) => {
					if (name === "todos") {
						const wrappedCommand = {
							...command,
							handler: (args: string, ctx: ExtensionContext) => {
								command.handler(args, ctx);
								if (ctx.mode === "rpc" && ctx.hasUI && ctx.ui) {
									try {
										const id = sid(ctx);
										const entry = getOrCreateRpcEntry(id, ctx);
										entry.overlay.update();
									} catch {
										// ignore stale ctx
									}
								}
							},
						};
						return target.registerCommand(name, wrappedCommand as never);
					}
					return target.registerCommand(name, command as never);
				};
			}

			const member = Reflect.get(target, property, target);
			return typeof member === "function" ? member.bind(target) : member;
		},
	});

	todo(leanPi);
	registerPlanGuard(pi);
}
