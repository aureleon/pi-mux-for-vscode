import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import type * as net from "node:net";
import { DAEMON_RESTART_MESSAGE, lineSplitter, type DaemonOp } from "./daemon/protocol";
import { connectDaemon, type DaemonOptions } from "./daemon/client";

export type RpcRecord = { type: string; [k: string]: any };

interface Pending {
  resolve: (data: any) => void;
  reject: (err: Error) => void;
}

/**
 * Minimal JSONL client for `pi --mode rpc`.
 * Emits: "event" (RpcRecord), "stderr" (string), "exit" (code, signal), and "attached" (DaemonAttached)
 * when the daemon gave it a session that ran without a window.
 *
 * With `daemon`, the session daemon runs the pi process and this is one connection to it. The
 * process then outlives the extension host (see src/daemon/piDaemon.ts).
 */
export class PiProcess extends EventEmitter {
  private proc?: ChildProcessWithoutNullStreams;
  private pending = new Map<string, Pending>();
  private seq = 0;
  /** The connection to the daemon, in daemon mode. */
  private sock?: net.Socket;
  /** Daemon mode: the session is open (or opening) in the daemon. */
  private alive = false;
  /** Daemon mode: records written before the connection is up. */
  private outbox?: string[];
  private restartToken?: number;
  private oldDaemonPid?: number;
  private canMarkSpare = false;
  stderrTail = "";
  receivedRpc = false;

  constructor(
    private readonly command: string,
    private readonly args: string[],
    readonly cwd: string,
    private readonly env: NodeJS.ProcessEnv,
    private daemon?: DaemonOptions,
    private readonly attachKey?: string,
    private readonly restoreAfterRestart = false,
    private spare = false,
  ) {
    super();
  }

  get daemonBacked(): boolean { return !!this.daemon; }
  get preparingRestart(): boolean { return this.alive && this.restartToken !== undefined; }

  get running(): boolean {
    if (this.daemon) return this.alive;
    return !!this.proc && this.proc.exitCode === null && !this.proc.killed;
  }

  start(): void {
    if (this.daemon) this.startInDaemon(this.daemon);
    else this.startLocal();
  }

  /** Open the session in the daemon. If the daemon is not usable, pi starts as a child process as without it. */
  private startInDaemon(daemon: DaemonOptions) {
    this.alive = true;
    this.outbox = [];
    connectDaemon(daemon.script, !this.restoreAfterRestart, (list) => { this.canMarkSpare = list.canMarkSpare === true; }).then(
      (sock) => {
        // Stopped while the connection came up: nothing is open in the daemon yet.
        if (!this.alive) return sock.destroy();
        this.sock = sock;
        const op: DaemonOp = this.attachKey
          ? { op: "pi_attach", key: this.attachKey, policy: daemon.policy, canReveal: true, canPrepareRestart: true }
          : { op: "open", command: this.command, args: this.args, cwd: this.cwd, env: this.env, policy: daemon.policy,
            takeover: daemon.takeover, canReveal: true, canPrepareRestart: true, spare: this.spare };
        sock.write(JSON.stringify(op) + "\n");
        for (const line of this.outbox ?? []) sock.write(line);
        this.outbox = undefined;
        sock.on("data", lineSplitter((line) => this.handleLine(line)));
        sock.on("error", () => {});
        sock.on("close", () => {
          const error = new Error("lost the connection to the pi session daemon");
          if (this.oldDaemonPid !== undefined) {
            this.onDaemonExit(null, null, Object.assign(error, { code: "PI_DAEMON_RESTART", pid: this.oldDaemonPid }));
          } else this.onDaemonExit(null, null, this.attachKey ? error : Object.assign(error, { code: "PI_DAEMON_LOST" }));
        });
      },
      (err) => {
        if (!this.alive) return;
        // An explicit reconnect must never start a second process on the session file.
        if (this.attachKey || this.restoreAfterRestart || err.code === "PI_DAEMON_IN_USE") {
          this.outbox = undefined;
          this.onDaemonExit(null, null, err);
          return;
        }
        this.emit("stderr", `[pi] ${err.message ?? err}; pi starts without the daemon\n`);
        if (err.daemonDetails) this.emit("stderr", `[pi] ${err.daemonDetails}\n`);
        this.alive = false;
        this.daemon = undefined;
        this.startLocal();
        for (const line of this.outbox ?? []) this.proc?.stdin.write(line);
        this.outbox = undefined;
      },
    );
  }

  private onDaemonExit(code: number | null, signal: string | null, err?: Error) {
    if (!this.alive) return;
    this.alive = false;
    if (err) this.stderrTail += `\n${err.message}`;
    this.failPending(err ?? new Error(`pi exited (code ${code ?? signal})`));
    this.emit("exit", code, signal, err);
  }

  private startLocal(): void {
    const proc = spawn(this.command, ["--mode", "rpc", ...this.args], {
      cwd: this.cwd,
      env: this.env,
      shell: process.platform === "win32",
    });
    this.proc = proc;
    proc.stdout.on("data", lineSplitter((line) => this.handleLine(line)));
    proc.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      this.stderrTail = (this.stderrTail + text).slice(-8000);
      this.emit("stderr", text);
    });
    proc.on("error", (err) => {
      this.stderrTail += `\n${err.message}`;
      this.failPending(err);
      this.emit("exit", null, null, err);
    });
    proc.on("exit", (code, signal) => {
      this.failPending(new Error(`pi exited (code ${code ?? signal})`));
      this.emit("exit", code, signal);
    });
  }

  private handleLine(line: string) {
    let rec: RpcRecord;
    try {
      rec = JSON.parse(line);
    } catch {
      this.emit("stderr", `[non-JSON stdout] ${line}\n`);
      return;
    }
    if (this.daemon && typeof rec.type === "string" && rec.type.startsWith("daemon_")) return this.handleDaemonRecord(rec);
    this.receivedRpc = true;
    if (rec.type === "response" && typeof rec.id === "string" && this.pending.has(rec.id)) {
      const p = this.pending.get(rec.id)!;
      this.pending.delete(rec.id);
      if (rec.success) p.resolve(rec.data);
      else p.reject(new Error(rec.error || `${rec.command} failed`));
      return;
    }
    this.emit("event", rec);
  }

  /** Records from the daemon itself, not from pi. */
  private handleDaemonRecord(rec: RpcRecord) {
    switch (rec.type) {
      case "daemon_stderr":
        this.stderrTail = (this.stderrTail + rec.text).slice(-8000);
        this.emit("stderr", rec.text);
        break;
      case "daemon_attached":
        this.emit("attached", rec);
        break;
      case "daemon_reveal":
        this.emit("reveal");
        break;
      case "daemon_prepare_restart": {
        if (!Number.isSafeInteger(rec.token)) break;
        let idle = false;
        if (!this.pending.size && !this.preparingRestart) this.emit("prepareRestart", (ready: boolean) => { idle = ready; });
        if (idle) this.restartToken = rec.token;
        this.sock?.write(JSON.stringify({ type: "daemon_restart_vote", token: rec.token, ready: idle }) + "\n");
        break;
      }
      case "daemon_cancel_restart":
        if (rec.token === this.restartToken) this.restartToken = undefined;
        break;
      case "daemon_restarting":
        if (rec.token === this.restartToken && Number.isSafeInteger(rec.pid) && rec.pid > 0) this.oldDaemonPid = rec.pid;
        break;
      case "daemon_exit": {
        if (this.oldDaemonPid !== undefined) break;
        const err = rec.error ? Object.assign(new Error(rec.error), { code: rec.errorCode }) : undefined;
        this.onDaemonExit(rec.code ?? null, rec.signal ?? null, err);
        break;
      }
    }
  }

  /** A local integration can start work without sending an RPC record. */
  vetoRestart(): void {
    if (this.preparingRestart && this.oldDaemonPid === undefined) {
      this.sock?.write(JSON.stringify({ type: "daemon_restart_vote", token: this.restartToken, ready: false }) + "\n");
    }
  }

  private failPending(err: Error) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  /** Send a command and await its response data. */
  request<T = any>(cmd: RpcRecord, id = `vsc-${++this.seq}`): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.preparingRestart) return reject(Object.assign(new Error(DAEMON_RESTART_MESSAGE), { code: "PI_DAEMON_PREPARING" }));
      if (!this.running) return reject(new Error("pi is not running"));
      this.pending.set(id, { resolve, reject });
      this.write({ ...cmd, id });
    });
  }

  nextId(): string {
    return `vsc-${++this.seq}`;
  }

  /** Fire-and-forget write (used for extension_ui_response). */
  write(obj: RpcRecord): void {
    if (!this.running || this.preparingRestart) return;
    const line = JSON.stringify(obj) + "\n";
    if (this.proc) this.proc.stdin.write(line);
    else if (this.sock) this.sock.write(line);
    else this.outbox?.push(line);
  }

  /** Keep other windows from listing a process while it has no tab. */
  setSpare(spare: boolean) {
    if (this.spare === spare) return;
    this.spare = spare;
    if (this.sock && this.canMarkSpare) {
      if (this.preparingRestart) this.vetoRestart();
      this.sock.write(JSON.stringify({ type: "daemon_set_spare", spare }) + "\n");
    }
  }

  /** Daemon mode: say a last word to the daemon and close the connection. */
  private leaveDaemon(word: RpcRecord) {
    this.alive = false;
    this.removeAllListeners();
    this.outbox = undefined;
    this.sock?.end(JSON.stringify(word) + "\n");
    this.sock = undefined;
  }

  /**
   * Let go of the process without stopping it: in the daemon it keeps working, and a later start
   * of its session file gets it again. `keep`: it has work that the daemon cannot see (child sessions).
   * Without the daemon the process stops.
   */
  detach(keep: boolean): void {
    if (!this.daemon) return this.stop();
    if (this.alive) this.leaveDaemon({ type: "daemon_detach", keep });
  }

  stop(): void {
    if (this.daemon) {
      if (this.alive) this.leaveDaemon({ type: "daemon_kill" });
      return;
    }
    const proc = this.proc;
    if (!proc) return;
    this.proc = undefined;
    this.removeAllListeners();
    try {
      proc.stdin.end();
    } catch {}
    const t = setTimeout(() => proc.kill("SIGTERM"), 3000);
    proc.once("exit", () => clearTimeout(t));
  }
}
