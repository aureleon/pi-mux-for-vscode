/**
 * pi side of the pi-btw integration: a small pi extension that the VS Code
 * extension loads with `pi --mode rpc -e dist/integrations/pi-btw.mjs`.
 *
 * pi-btw (0.7.1) queues its display-only `btw-note` with `deliverAs: "followUp"`
 * while the main agent runs. pi then starts a model turn for it, and pi-btw's own
 * context hook removes the note, so the request ends with an assistant message.
 * Providers without assistant prefill (for example Claude on Bedrock) reject it:
 * "This model does not support assistant message prefill". This extension forces
 * `triggerTurn: false`, so pi appends the note at the end of the turn with no model
 * call. Remove it when pi-btw fixes this upstream.
 *
 * It also tracks unfinished side questions. pi-btw writes a session entry only when it has
 * the answer, so a reloaded webview did not know of a question that still ran. This extension
 * reports them in a hidden status (the session daemon replays it to a new window) and adds a
 * command that aborts one, because pi-btw can only do that in the TUI.
 *
 * It wraps methods of `AgentSession`, which are not part of pi's extension API, so a pi update
 * can break it. Kept free of dependencies. It does nothing in sessions without pi-btw.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { PENDING_KEY, QUESTION_COMMANDS, STOP_COMMAND, type PendingQuestion } from "./profile";

const NOTE_TYPE = "btw-note";
/** Marks the AgentSession prototype as patched, so a reloaded extension does not wrap it twice. */
const PATCHED = Symbol.for("pi-vscode.btwFollowUp");

/** One side question, from its command in the main session until pi-btw is done with it. */
interface Request extends PendingQuestion {
  /** The pi-btw session that answers it, once it has the question. */
  child?: any;
  stopped?: boolean;
}

/** Shared on globalThis, so this extension loaded again by /reload sees the same requests. */
interface State {
  requests: Set<Request>;
  /** Carries the request from the command to the prompt of the side session. */
  context: AsyncLocalStorage<Request>;
  seq: number;
  main?: unknown;
  ui?: { setStatus(key: string, text: string | undefined): void };
}
const state: State = ((globalThis as any)[Symbol.for("pi-vscode.btwRequests")] ??= {
  requests: new Set(),
  context: new AsyncLocalStorage(),
  seq: 0,
});
const TRACKED = Symbol.for("pi-vscode.btwTracked");

function report() {
  const list = [...state.requests].map(({ id, text, startedAt }) => ({ id, text, startedAt }));
  try {
    state.ui?.setStatus(PENDING_KEY, list.length ? JSON.stringify(list) : undefined);
  } catch {
    /* the UI context may be stale after a session switch */
  }
}

/** The question of a side command, or undefined for any other prompt. */
function questionOf(prompt: unknown): string | undefined {
  const m = typeof prompt === "string" ? /^\/(\S+)\s+(\S[\s\S]*)$/.exec(prompt) : null;
  return m && QUESTION_COMMANDS.includes(m[1]) ? m[2] : undefined;
}

function trackQuestions(proto: any) {
  if (typeof proto.prompt !== "function" || proto[TRACKED]) return;
  const original = proto.prompt;
  proto.prompt = async function (this: any, ...args: unknown[]) {
    if (state.main && this.sessionManager === state.main) {
      const text = questionOf(args[0]);
      if (text === undefined) return original.apply(this, args);
      const request: Request = { id: String(++state.seq), text, startedAt: Date.now() };
      state.requests.add(request);
      report();
      try {
        return await state.context.run(request, () => original.apply(this, args));
      } finally {
        state.requests.delete(request);
        report();
      }
    }
    const request = state.context.getStore();
    if (request && !request.child) {
      // Stopped before the side session had the question: pi-btw reports this as a failed request.
      if (request.stopped) throw new Error("Stopped.");
      request.child = this;
    }
    return original.apply(this, args);
  };
  proto[TRACKED] = true;
}

async function patchAgentSession() {
  let mod: any;
  try {
    // A plain `import("@earendil-works/pi-coding-agent")` does not resolve from this file. pi's
    // own entry (`dist/.../cli.js`) sits next to `index.js`, and importing that file URL gives
    // the same module instance that the running session uses.
    const cli = process.argv[1] ? realpathSync(process.argv[1]) : "";
    if (!/cli\.[cm]?js$/.test(cli)) return;
    mod = await import(new URL("./index.js", pathToFileURL(cli)).href);
  } catch {
    return;
  }
  const proto = mod?.AgentSession?.prototype;
  if (!proto) return;
  trackQuestions(proto);
  if (typeof proto.sendCustomMessage !== "function" || proto[PATCHED]) return;
  const original = proto.sendCustomMessage;
  proto.sendCustomMessage = function (this: unknown, message: any, options?: any) {
    if (message?.customType === NOTE_TYPE && options?.deliverAs === "followUp" && options.triggerTurn === undefined) {
      options = { ...options, triggerTurn: false };
    }
    return original.call(this, message, options);
  };
  proto[PATCHED] = true;
}

export default function piBtwVscode(pi: any) {
  void patchAgentSession();

  pi.on("session_start", (_event: unknown, ctx: any) => {
    // Side and subagent sessions can load this extension too; only the RPC host's session counts.
    if (!(ctx.mode === "rpc" || (ctx.mode === undefined && ctx.hasUI === true))) return;
    state.main = ctx.sessionManager;
    state.ui = ctx.ui;
    report();
  });

  pi.registerCommand(STOP_COMMAND, {
    description: "Stop an unfinished /btw question",
    handler: async (args: string) => {
      const id = args.trim();
      for (const request of state.requests) {
        if (id && request.id !== id) continue;
        request.stopped = true;
        await request.child?.abort();
      }
    },
  });
}
