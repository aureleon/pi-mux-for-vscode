import { SPINNER } from "../../webview/spinner";
import { fmtDuration } from "../../webview/duration";
import type { WebIntegrationApi } from "../../webview/integrations";
import {
  ACTIONS,
  COMMANDS,
  DEFAULT_MODE,
  EMPTY_TEXT,
  FOLLOW_UP_PLACEHOLDER,
  HIDDEN_NOTICES,
  MODES,
  PLACEHOLDER,
  RESET_ENTRY,
  STRIP_FLAGS,
  THREAD_ENTRY,
  TITLE,
  type BtwAction,
  type PendingQuestion,
} from "./profile";

/**
 * Side panel for pi-btw.
 *
 * In Pi's TUI, pi-btw opens an overlay composer. In RPC mode it refuses to open
 * it and only accepts an inline question. This panel stands in for the overlay:
 *
 *  - a bare `/btw` (or another pi-btw command) opens the panel's composer;
 *  - `/btw question` opens the panel and sends the question;
 *  - follow-ups typed in the panel are sent as `/<followUp> text`;
 *  - pi-btw's thread entries fill the thread live and restore it after reloads;
 *  - questions that pi still works on (`pi.ts`) come back after a reload, and can be stopped;
 *  - Inject, Summarize and Clear are header buttons.
 */

interface Turn {
  question: string;
  answer?: string;
  thinking?: string;
  model?: string;
  usage?: any;
  notes: string[];
  pending: boolean;
  error?: string;
  requestId?: number;
  /** Id of the unfinished question in pi (`pi.ts`), to stop it. */
  remoteId?: string;
  /** Added from pi's list after a reload or session switch: this webview did not send it. */
  restored?: boolean;
  stopping?: boolean;
  startedAt: number;
  /** The user has opened the panel since this turn arrived (clears the unread badge). */
  seen?: boolean;
}

/** Split sizes: `row` is the width in a left/right split, `col` the height in a top/bottom split. */
export interface PanelSize {
  row?: number;
  col?: number;
}

// Codicon-style 16px icons for the header toolbar (matches VS Code's view title actions).
const ICON = {
  trash: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M10 3h3v1h-1v9.5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 4 13.5V4H3V3h3V2a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1zM7 2v1h2V2H7zM5 4v9.5c0 .28.22.5.5.5h5a.5.5 0 0 0 .5-.5V4H5zm1.5 2h1v6h-1V6zm2 0h1v6h-1V6z"/></svg>`,
  close: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="m8 7.3 3.6-3.6.7.7L8.7 8l3.6 3.6-.7.7L8 8.7l-3.6 3.6-.7-.7L7.3 8 3.7 4.4l.7-.7z"/></svg>`,
};

/** The question without the command flags, as the thread shows it (and as pi-btw saves it). */
function questionText(text: string): string {
  const esc = (f: string) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`(?:^|\\s)(?:${STRIP_FLAGS.map(esc).join("|")})(?=\\s|$)`, "g"), " ").trim();
}

export class SidePanel {
  open = false;
  private root: HTMLElement;
  private body!: HTMLElement;
  private input!: HTMLTextAreaElement;
  private statusEl!: HTMLElement;
  private modeEl!: HTMLElement;
  private actionsEl!: HTMLElement;
  private turns: Turn[] = [];
  private mode = DEFAULT_MODE;
  /** Mode of the thread on screen (from the last reset entry). */
  private threadMode = DEFAULT_MODE;
  /** Command used for the next submission (e.g. `btw:new` right after opening via /btw:new). */
  private nextCmd = "btw";
  /** Command used for follow-ups after the first submission. */
  private followCmd = "btw";
  private reqSeq = 0;
  /** Side requests pi has not answered yet (notices are routed here meanwhile). */
  inflight = new Set<number>();
  private timer?: number;
  private splitter: HTMLElement;

  constructor(
    private api: WebIntegrationApi,
    private size: PanelSize,
    private onChange: () => void,
  ) {
    // Split layout: the chat's frame is a flex container [#app | splitter | side panel].
    // Wide views split left/right, narrow views (the usual sidebar) split top/bottom,
    // so the main conversation always stays visible next to the side thread.
    this.splitter = document.createElement("div");
    this.splitter.className = "side-splitter hidden";
    this.splitter.title = "Drag to resize · double-click to reset";
    api.frame.appendChild(this.splitter);
    this.initSplitter();
    this.root = document.createElement("aside");
    this.root.className = "side-panel hidden";
    this.root.innerHTML = `
      <div class="sp-header">
        <div class="sp-title-wrap"><span class="sp-title"></span><span class="sp-mode"></span></div>
        <div class="sp-actions"></div>
        <button class="sp-icon sp-close" title="Close side panel (Esc)" aria-label="Close side panel">${ICON.close}</button>
      </div>
      <div class="sp-body"></div>
      <div class="sp-status"></div>
      <div class="queue sp-queue hidden"></div>
      <div class="sp-composer">
        <textarea rows="2"></textarea>
      </div>`;
    api.frame.appendChild(this.root);
    this.root.querySelector(".sp-title")!.textContent = TITLE;
    this.body = this.root.querySelector(".sp-body")!;
    this.input = this.root.querySelector("textarea")!;
    this.statusEl = this.root.querySelector(".sp-status")!;
    this.modeEl = this.root.querySelector(".sp-mode")!;
    this.actionsEl = this.root.querySelector(".sp-actions")!;
    this.root.querySelector(".sp-close")!.addEventListener("click", () => this.hide());
    this.input.addEventListener("input", () => this.resize());
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.submit(this.input.value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.hide();
      }
    });
    this.root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.hide();
      }
    });
    this.render();
  }

  // ------------------------------------------------------------ split sizing

  private get horizontal() {
    return this.api.frame.classList.contains("wide");
  }

  private applySize() {
    const b = this.api.frame.style;
    if (this.size.row) b.setProperty("--side-w", `${this.size.row}px`);
    else b.removeProperty("--side-w");
    if (this.size.col) b.setProperty("--side-h", `${this.size.col}px`);
    else b.removeProperty("--side-h");
  }

  private saveSize() {
    this.api.saveState({ size: this.size });
  }

  private initSplitter() {
    this.applySize();
    let dragging = false;
    this.splitter.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      try { this.splitter.setPointerCapture(e.pointerId); } catch {}
      this.api.frame.classList.add("side-resizing");
    });
    this.splitter.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const r = this.api.frame.getBoundingClientRect();
      if (this.horizontal) {
        const w = Math.round(r.right - e.clientX);
        this.size.row = Math.max(220, Math.min(w, r.width - 260));
      } else {
        const h = Math.round(r.bottom - e.clientY);
        this.size.col = Math.max(140, Math.min(h, r.height - 180));
      }
      this.applySize();
    });
    const end = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      try { this.splitter.releasePointerCapture(e.pointerId); } catch {}
      this.api.frame.classList.remove("side-resizing");
      this.saveSize();
    };
    this.splitter.addEventListener("pointerup", end);
    this.splitter.addEventListener("pointercancel", end);
    this.splitter.addEventListener("dblclick", () => {
      if (this.horizontal) delete this.size.row;
      else delete this.size.col;
      this.applySize();
      this.saveSize();
    });
  }

  // ------------------------------------------------------------ routing

  /** Handle a slash command typed in the main composer. Returns true when the panel took it over. */
  interceptMain(cmd: string, args: string): boolean {
    const c = COMMANDS[cmd];
    if (!c) return false;
    this.configureFor(cmd);
    this.show();
    if (args.trim()) this.submit(args, c.send ?? cmd);
    return true;
  }

  private configureFor(cmd: string) {
    const c = COMMANDS[cmd];
    this.mode = c.mode;
    this.nextCmd = c.send ?? cmd;
    this.followCmd = c.followUp ?? MODES[c.mode]?.followUp ?? c.send ?? cmd;
    // Starting a new thread, or one of another mode: clear the visible (non-pending) thread.
    if (c.newThread || this.mode !== this.threadMode) this.turns = this.turns.filter((t) => t.pending);
    this.render();
  }

  // ------------------------------------------------------------ open/close

  show() {
    this.markSeen();
    if (!this.open) {
      this.open = true;
      this.root.classList.remove("hidden");
      this.splitter.classList.remove("hidden");
    }
    this.render();
    this.onChange();
    setTimeout(() => this.input.focus(), 0);
  }

  hide() {
    if (!this.open) return;
    this.markSeen();
    this.open = false;
    this.root.classList.add("hidden");
    this.splitter.classList.add("hidden");
    this.onChange();
    this.api.focusComposer();
  }

  toggle() {
    this.open ? this.hide() : this.show();
  }

  /** Turns the user has not looked at yet; 0 while the panel is open. */
  get count() {
    return this.open ? 0 : this.turns.filter((t) => !t.seen).length;
  }

  private markSeen() {
    for (const t of this.turns) t.seen = true;
  }

  // ------------------------------------------------------------ requests

  private send(text: string, requestId: number, turn?: Turn) {
    this.queue.push({ text, requestId, turn });
    this.dispatchNext();
  }

  private activeRequest?: number;
  private queue: { text: string; requestId: number; turn?: Turn }[] = [];

  private dispatchNext() {
    if (this.activeRequest !== undefined || this.turns.some((t) => t.restored && t.pending)) return;
    const next = this.queue.shift();
    if (!next) return;
    this.activeRequest = next.requestId;
    if (next.turn) {
      next.turn.startedAt = Date.now();
      this.turns.push(next.turn);
    }
    this.inflight.add(next.requestId);
    this.api.post({ op: "prompt", text: next.text, requestId: next.requestId });
    this.tick();
  }

  submit(text: string, cmd = this.nextCmd) {
    const q = text.trim();
    if (!q) return;
    const requestId = ++this.reqSeq;
    const shown = questionText(q);
    this.send(`/${cmd} ${q}`, requestId, { question: shown, notes: [], pending: true, requestId, startedAt: Date.now() });
    this.nextCmd = this.followCmd;
    this.input.value = "";
    this.resize();
    this.setStatus("");
    this.render();
    this.tick();
  }

  private runAction(a: BtwAction) {
    const args = a.useInput ? this.input.value.trim() : "";
    this.send(`/${a.command}${args ? " " + args : ""}`, ++this.reqSeq);
    if (a.useInput) this.input.value = "";
    this.setStatus(a.status ?? "");
    this.resize();
    this.render();
  }

  /** pi finished a panel command. */
  onDone(requestId: number, error?: string, disposition?: string) {
    if (this.activeRequest !== requestId) return;
    this.activeRequest = undefined;
    setTimeout(() => this.inflight.delete(requestId), 250);
    const t = this.turns.find((x) => x.requestId === requestId);
    if (error && !t) this.setStatus(error, "error");
    if (t && t.pending) {
      t.pending = false;
      t.seen = this.open; // a result that lands while the panel is closed is unread
      if (t.stopping) {
        t.error = undefined;
        t.notes.push("Stopped.");
      } else if (error) t.error = error;
      else if (!t.answer && !t.notes.length && disposition !== "handled") t.notes.push("The command was sent to the main chat.");
      else if (!t.answer && !t.notes.length) t.notes.push("No side answer was produced.");
    }
    this.dispatchNext();
    this.render();
    this.onChange();
  }

  /** Notices while a panel command runs show in the panel. */
  onNotify(message: string, level: string) {
    if (!this.inflight.size || HIDDEN_NOTICES.test(message)) return;
    const pending = this.turns.find((t) => t.pending && t.requestId === this.activeRequest);
    if (pending?.stopping) return;
    if (pending && level === "error") pending.error = message;
    else this.setStatus(message, level);
    this.render();
  }

  // ------------------------------------------------------------ unfinished questions

  /**
   * The questions that pi works on in the shown session. Those that this webview did not send
   * (it was reloaded, or showed another session) get a pending turn again.
   */
  setPending(list: PendingQuestion[]) {
    for (const p of list) {
      const question = questionText(p.text);
      const known = this.turns.find((t) => t.remoteId === p.id) ??
        this.turns.find((t) => t.pending && !t.remoteId && t.question === question);
      if (known) known.remoteId = p.id;
      else this.turns.push({ question, notes: [], pending: true, restored: true, remoteId: p.id, startedAt: p.startedAt });
    }
    const running = new Set(list.map((p) => p.id));
    for (const t of this.turns) {
      if (!t.restored || !t.pending || running.has(t.remoteId!)) continue;
      // Its answer would have arrived first, as a thread entry.
      t.pending = false;
      t.seen = this.open;
      t.notes.push(t.stopping ? "Stopped." : "No side answer was produced.");
    }
    this.dispatchNext();
    this.render();
    this.onChange();
    this.tick();
  }

  private stop(t: Turn) {
    t.stopping = true;
    this.api.post({ op: "stop", id: t.remoteId });
    this.render();
    this.tick();
  }

  // ------------------------------------------------------------ thread entries

  /** Apply a thread entry (live `entry_appended`, or restored from the session). */
  applyEntry(entry: any, live: boolean) {
    const type = entry?.customType;
    if (type !== THREAD_ENTRY && type !== RESET_ENTRY) return;
    const data = entry?.data ?? {};
    if (type === RESET_ENTRY) {
      this.threadMode = data.mode ?? DEFAULT_MODE;
      this.mode = this.threadMode;
      this.turns = this.turns.filter((t) => t.pending);
      if (live) this.setStatus("");
    } else if (data.question) {
      const question = String(data.question);
      const own = this.turns.filter((t) => live && t.pending && (t.restored || t.requestId === this.activeRequest));
      const pending = own.find((t) => t.question === question) ?? (live ? own[0] : undefined);
      const turn: Turn = pending ?? { question, notes: [], pending: false, startedAt: data.timestamp ?? Date.now() };
      turn.answer = data.answer;
      turn.thinking = data.thinking;
      turn.model = data.model;
      turn.usage = data.usage;
      turn.pending = false;
      turn.seen = this.open;
      if (!pending) this.turns.push(turn);
      // Answers to a side command typed in the main composer also open the panel.
      if (live && !this.open) this.show();
    } else return;
    this.render();
    this.onChange();
  }

  /** Replace the thread with the entries on the active branch. */
  restore(entries: any[]) {
    this.turns = [];
    this.threadMode = this.mode = DEFAULT_MODE;
    for (const e of entries ?? []) this.applyEntry(e, false);
    this.markSeen(); // a restored thread is not new
    this.followCmd = MODES[this.threadMode]?.followUp ?? "btw";
    this.nextCmd = this.followCmd;
    this.render();
    this.onChange();
  }

  /** The session no longer loads pi-btw: close the panel and forget the thread. */
  reset() {
    this.turns = [];
    this.inflight.clear();
    this.activeRequest = undefined;
    this.queue = [];
    this.hide();
    this.render();
  }

  // ------------------------------------------------------------ rendering

  private setStatus(text: string, level = "info") {
    this.statusEl.textContent = text;
    this.statusEl.className = `sp-status ${level}`;
  }

  private resize() {
    this.input.style.height = "auto";
    this.input.style.height = Math.min(this.input.scrollHeight, 200) + "px";
  }

  private tick() {
    clearInterval(this.timer);
    this.timer = window.setInterval(() => {
      const els = this.body.querySelectorAll<HTMLElement>(".sp-pending-time");
      if (!els.length) return clearInterval(this.timer);
      els.forEach((el) => {
        const elapsed = Date.now() - Number(el.dataset.start);
        el.textContent = `${elapsed >= 30_000 ? "No update yet · " : ""}${fmtDuration(elapsed)}`;
      });
    }, 1000);
  }

  private button(label: string, title: string, fn: () => void, icon?: string) {
    const b = document.createElement("button");
    b.className = icon ? "sp-icon" : "sp-btn";
    if (icon) {
      b.innerHTML = icon;
      b.setAttribute("aria-label", label);
    } else b.textContent = label;
    b.title = title;
    b.addEventListener("click", fn);
    return b;
  }

  private renderQueue() {
    const queue = this.root.querySelector<HTMLElement>(".sp-queue")!;
    queue.replaceChildren();
    queue.classList.toggle("hidden", !this.queue.length);
    const restore = (items: typeof this.queue) => {
      this.input.value = [...items.map((item) => item.turn?.question ?? item.text), this.input.value].filter(Boolean).join("\n\n");
      this.resize();
    };
    let dragged: (typeof this.queue)[number] | undefined;
    this.queue.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "user-msg queued-msg";
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "Queued";
      const text = document.createElement("span");
      text.className = "queued-text";
      text.title = item.turn?.question ?? item.text;
      text.textContent = text.title.replace(/\s+/g, " ").trim();
      const actions = document.createElement("span");
      actions.className = "queued-actions";
      const control = (label: string, title: string, fn: () => number | undefined, disabled = false) => {
        const b = this.button(label, title, () => {
          const next = fn();
          this.renderQueue();
          const row = next === undefined ? undefined : queue.children[next];
          (row?.querySelector<HTMLButtonElement>(`button[title="${title}"]:not(:disabled)`) ??
            row?.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? this.input).focus();
        });
        b.className = "icon-btn";
        b.setAttribute("aria-label", title);
        b.disabled = disabled;
        actions.appendChild(b);
      };
      control("↓", "Move to input box to edit", () => {
        restore(this.queue.splice(index, 1));
        return undefined;
      });
      control("×", "Remove", () => {
        this.queue.splice(index, 1);
        return this.queue.length ? Math.min(index, this.queue.length - 1) : undefined;
      });
      const grip = document.createElement("span");
      grip.className = "queued-grip";
      grip.textContent = "⠿";
      grip.title = "Drag to reorder";
      row.draggable = true;
      row.addEventListener("dragstart", (e) => {
        dragged = item;
        e.dataTransfer?.setData("text/plain", String(item.requestId));
        row.classList.add("dragging");
      });
      const clearDrop = () => row.classList.remove("drop-before", "drop-after");
      row.addEventListener("dragend", () => {
        dragged = undefined;
        row.classList.remove("dragging");
        queue.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
      });
      const after = (e: DragEvent) => e.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2;
      row.addEventListener("dragover", (e) => {
        if (!dragged || dragged === item) return;
        e.preventDefault();
        row.classList.toggle("drop-after", after(e));
        row.classList.toggle("drop-before", !after(e));
      });
      row.addEventListener("dragleave", clearDrop);
      row.addEventListener("drop", (e) => {
        if (!dragged || dragged === item) return;
        e.preventDefault();
        const from = this.queue.indexOf(dragged);
        const target = this.queue.indexOf(item);
        if (from < 0 || target < 0) return;
        const to = target + (after(e) ? 1 : 0);
        this.queue.splice(from, 1);
        this.queue.splice(to - (from < to ? 1 : 0), 0, dragged);
        this.renderQueue();
      });
      row.append(grip, tag, text, actions);
      queue.appendChild(row);
    });
    if (this.queue.length) {
      const clear = this.button("Clear queue", "Move all queued messages back to the input box", () => {
        restore(this.queue);
        this.queue = [];
        this.renderQueue();
        this.input.focus();
      });
      clear.className = "link queue-clear";
      queue.appendChild(clear);
    }
  }

  render() {
    const { escapeHtml, md, mdUser } = this.api;
    const mode = MODES[this.mode];
    this.modeEl.textContent = mode?.label ?? this.mode;
    this.modeEl.classList.toggle("hidden", !this.modeEl.textContent);

    this.actionsEl.innerHTML = "";
    const hasAnswer = this.turns.some((t) => t.answer);
    for (const a of ACTIONS) {
      if (a.separator && this.actionsEl.childElementCount) {
        const sep = document.createElement("span");
        sep.className = "sp-sep";
        this.actionsEl.appendChild(sep);
      }
      const b = this.button(a.label, a.tooltip, () => this.runAction(a), a.icon ? ICON[a.icon] : undefined);
      b.disabled = (!!a.needsAnswer && !hasAnswer) || (!!a.needsTurns && !this.turns.length);
      this.actionsEl.appendChild(b);
    }

    this.body.innerHTML = "";
    if (!this.turns.length) {
      const empty = document.createElement("div");
      empty.className = "sp-empty";
      empty.innerHTML = `${escapeHtml(EMPTY_TEXT)}${mode?.hint ? `<br><span class="dim">${escapeHtml(mode.hint)}</span>` : ""}`;
      this.body.appendChild(empty);
    }
    this.renderQueue();
    for (const t of this.turns) {
      const q = document.createElement("div");
      q.className = "sp-q md";
      q.innerHTML = mdUser(t.question);
      this.body.appendChild(q);
      const a = document.createElement("div");
      a.className = "sp-a";
      let html = "";
      if (t.thinking?.trim()) html += `<details class="sp-thinking"><summary>Thinking</summary><div class="md">${md(t.thinking)}</div></details>`;
      if (t.answer) html += `<div class="md">${md(t.answer)}</div>`;
      for (const n of t.notes) html += `<div class="sp-note">${escapeHtml(n)}</div>`;
      if (t.error) html += `<div class="sp-error">${escapeHtml(t.error)}</div>`;
      if (t.pending) html += `<div class="sp-pending">${SPINNER} ${t.stopping ? "Stopping…" : "Waiting for a side answer…"} <span class="sp-pending-time" data-start="${t.startedAt}">0s</span></div>`;
      if (t.model && !t.pending) {
        const tok = t.usage?.totalTokens ? ` · ${t.usage.totalTokens.toLocaleString()} tokens` : "";
        html += `<div class="sp-meta">${escapeHtml(t.model)}${tok}</div>`;
      }
      a.innerHTML = html;
      this.api.linkify(a);
      if (t.pending && !t.stopping) {
        const stop = this.button("Stop", "Stop this side question", () => this.stop(t));
        stop.className = "link sp-stop";
        a.querySelector(".sp-pending")!.appendChild(stop);
      }
      this.body.appendChild(a);
    }
    this.body.scrollTop = this.body.scrollHeight;
    this.input.placeholder = this.turns.length ? FOLLOW_UP_PLACEHOLDER : PLACEHOLDER;
  }
}
