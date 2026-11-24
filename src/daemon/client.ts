import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { LEGACY_PROTOCOL, lineSplitter, PROTOCOL, socketPath, type DaemonList, type DaemonOp, type DialogPolicy } from "./protocol";

export interface DaemonOptions {
  script: string;
  policy: DialogPolicy;
  takeover?: boolean;
}

/** Resolve on the extension host, so Remote-SSH uses the remote binary. */
export function daemonExecutable(extensionPath: string, configured?: string, native = false): string {
  return configured?.trim() || process.env.PIMUXD_PATH || path.join(extensionPath, "dist", native ? "pimuxd" : "pi-daemon.js");
}

function tryConnect(): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(socketPath());
    sock.once("connect", () => {
      sock.removeListener("error", reject);
      sock.on("error", () => {});
      resolve(sock);
    });
    sock.once("error", reject);
  });
}

/** One request to a daemon that is already running. */
export async function daemonCall<T = any>(op: DaemonOp): Promise<T | undefined> {
  let sock: net.Socket;
  try { sock = await tryConnect(); } catch { return undefined; }
  return new Promise<T | undefined>((resolve) => {
    let answer: T | undefined;
    sock.on("data", lineSplitter((line) => {
      try { answer ??= JSON.parse(line); } catch {}
    }));
    sock.setTimeout(5000, () => sock.destroy());
    sock.on("close", () => resolve(answer));
    sock.write(JSON.stringify(op) + "\n");
  });
}

export function daemonList(reconnectCwds?: string[]): Promise<DaemonList | undefined> {
  return daemonCall<DaemonList>({ op: "list", reconnectCwds });
}

export function isCompatible(list: DaemonList): boolean {
  return Number.isInteger(list.protocol) && list.protocol >= LEGACY_PROTOCOL && list.protocol <= PROTOCOL;
}

export function daemonCompatibilityMessage(list: DaemonList): string {
  if (list.protocol > PROTOCOL) return "This PiMux window is older than the running daemon. Reload VS Code to use the installed update.";
  if (list.protocol < LEGACY_PROTOCOL) return "The running daemon is too old for this version of PiMux. Update the daemon after its sessions finish.";
  return "Could not verify the running session daemon.";
}

export function daemonProtocolDetails(list: DaemonList): string {
  return `Daemon protocol: ${list.protocol}. Supported protocols: ${LEGACY_PROTOCOL}–${PROTOCOL}.`;
}

let starting: Promise<void> | undefined;

async function startDaemon(executable: string) {
  let error: Error | undefined;
  const legacy = path.basename(executable) === "pi-daemon.js";
  const child = spawn(legacy ? process.execPath : executable, legacy ? [executable] : ["serve"], {
    detached: true, stdio: ["ignore", "ignore", "pipe"], cwd: os.homedir(), windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (text: string) => { stderr = (stderr + text).slice(-4000); });
  (child.stderr as (typeof child.stderr & { unref?(): void }))?.unref?.();
  child.on("error", (e) => { error = e; });
  child.unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await daemonList()) return;
    if (error || child.exitCode !== null) break;
  }
  const detail = error?.message ?? (child.exitCode === null ? "No response before startup timed out." : `Exited with code ${child.exitCode}.`);
  throw Object.assign(new Error("Could not start the session daemon. Check the Pi output for details."), {
    daemonDetails: [`Command: ${executable}`, detail, stderr.trim()].filter(Boolean).join("\n"),
  });
}

/** The native daemon saves stopped ACP chats. The Node.js daemon keeps them in memory. */
export function canRestartDaemon(list: DaemonList): boolean {
  if (list.canRestartIdle) return list.sessions.every((s) => !s.busy && !s.waiting);
  return list.sessions.every((s) => list.protocol > LEGACY_PROTOCOL && s.backend === "acp"
    && s.failed && !s.busy && !s.waiting && (!s.attached || s.canRestoreContext === true));
}

/** Restart only the daemon the user saw. Shutdown without force rejects live sessions. */
export async function restartDaemon(expected: DaemonList, executable: string, log: (line: string) => void): Promise<boolean> {
  const mode = path.basename(executable) === "pi-daemon.js" ? constants.R_OK : constants.X_OK;
  const candidates = path.basename(executable) === executable
    ? (process.env.PATH ?? "").split(path.delimiter).map((dir) => path.join(dir, executable)) : [executable];
  const available = await Promise.all(candidates.map((file) => access(file, mode).then(() => true, () => false)));
  if (!available.some(Boolean)) {
    log(`[pi] Daemon executable unavailable: ${executable}`);
    throw new Error("Could not run the session daemon. Check pi.daemonPath or reinstall PiMux.");
  }
  const current = await daemonList();
  if (!current || current.pid !== expected.pid || current.protocol !== expected.protocol || !canRestartDaemon(current)) return false;
  if (current.canRestartIdle && path.basename(executable) === "pi-daemon.js") {
    throw new Error("Use a native daemon to keep saved ACP chats available after restart.");
  }
  const op: DaemonOp = current.canRestartIdle ? { op: "restart_idle", pid: current.pid } : { op: "shutdown" };
  const result = await daemonCall<{ ok?: boolean; error?: string }>(op);
  if (!result?.ok) {
    if (current.canRestartIdle && result?.error) {
      log(`[pi] Restart refused: ${result.error}`);
      throw new Error(restartBlockerMessage(result.error, current));
    }
    return false;
  }
  for (let i = 0; i < 100; i++) {
    const list = await daemonList();
    if (list && list.pid !== current.pid) {
      if (!isCompatible(list) || (current.canRestartIdle && !list.canRestartIdle)) throw new Error("The replacement daemon does not support idle restart.");
      return true;
    }
    // The native daemon holds its lock until it reaps the old children.
    if (!list && (!current.canRestartIdle || !pidExists(current.pid))) {
      (await connectDaemon(executable)).destroy();
      if (current.canRestartIdle && !(await daemonList())?.canRestartIdle) throw new Error("The replacement daemon does not support idle restart.");
      return true;
    }
    await delay(100);
  }
  throw new Error("The daemon did not stop.");
}

function restartBlockerMessage(detail: string, list: DaemonList): string {
  const session = list.sessions.find((s) => detail.startsWith(`${s.key}: `));
  const chat = session?.name || (session?.file && path.basename(session.file, ".jsonl"));
  const subject = chat ? `“${chat}”` : "a chat";
  if (detail.includes("does not support idle restart")) return `The window with ${subject} does not support safe restart. Update or reload that window, then try again.`;
  if (session?.waiting) return `Answer the pending request in ${subject}, then try again.`;
  if (session?.busy) return `Wait for ${subject} to finish, then try again.`;
  if (/could not save|could not be saved/i.test(detail)) return "Could not save an ACP chat. Check the Pi output for details before trying again.";
  if (detail.includes("live agent is detached")) return `Reconnect ${subject} in Agent Sessions, then try again.`;
  if (detail.includes("PID changed")) return "The daemon changed. Open Agent Sessions again.";
  if (detail.includes("restart in progress")) return "The daemon is already restarting. Try again in a moment.";
  if (detail.includes("Pi session file") || detail.includes("no saved session file")) return `Could not find a saved session file for ${subject}. Close the chat before retrying.`;
  return "Could not confirm that all chats are idle. The daemon was not restarted. Try again.";
}

function pidExists(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (err) { return (err as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** The owner of the update starts the replacement. Other windows must not start their own. */
export async function waitForDaemonReplacement(pid: number): Promise<void> {
  for (let i = 0; i < 150; i++) {
    const list = await daemonList();
    if (list && list.pid !== pid && list.canRestartIdle && isCompatible(list)) return;
    await delay(100);
  }
  throw new Error("The replacement daemon did not start.");
}

/** Check compatibility on every attach. Do not stop or replace a running daemon. */
export async function connectDaemon(executable: string, startIfMissing = true, onHello?: (list: DaemonList) => void): Promise<net.Socket> {
  let sock: net.Socket;
  try { sock = await tryConnect(); }
  catch (err) {
    if (!startIfMissing) throw err;
    starting ??= startDaemon(executable).finally(() => (starting = undefined));
    await starting;
    sock = await tryConnect();
  }
  try {
    const list = await daemonList();
    if (!list || sock.destroyed || !isCompatible(list)) {
      const message = list && !isCompatible(list)
        ? daemonCompatibilityMessage(list)
        : "Could not verify the running session daemon.";
      throw Object.assign(new Error(message), {
        code: "PI_DAEMON_IN_USE",
        daemonDetails: list && !isCompatible(list) ? daemonProtocolDetails(list) : undefined,
      });
    }
    onHello?.(list);
    return sock;
  } catch (e) {
    sock.destroy();
    throw e;
  }
}
