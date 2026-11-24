import { marked } from "marked";
import { ACP_IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGE_TOTAL, type AcpComposer, type AcpConfigChoice, type AcpImage } from "../src/acp/sessionProtocol";
import { ansiToHtml, escapeHtml, stripAnsi } from "./ansi";
import { WEB_INTEGRATIONS, WEB_WORKAROUNDS, type PiCommand, type WebIntegration, type WebIntegrationInstance } from "./integrations";
import { TreeMenu } from "./treeMenu";
import { ACP_SPINNER, SPINNER } from "./spinner";
import { createFind } from "./find";
import { createLazyImages } from "./images";
import { highlightMarkdown } from "./mdHighlight";
import { StreamingMarkdown } from "./streamMd";
import { fmtDuration } from "./duration";
import { selectionMarkdown } from "./copyMd";

// ------------------------------------------------------------------ markdown

marked.use({
  gfm: true,
  breaks: false,
  renderer: {
    // Never render raw HTML from the model.
    html(token: any) {
      return escapeHtml(token.text ?? token.raw ?? "");
    },
  },
});
const md = (s: string) => marked.parse(s ?? "", { async: false }) as string;
/** Markdown for what the user typed: single newlines stay line breaks, like the input. */
const mdUser = (s: string) => marked.parse(s ?? "", { async: false, breaks: true }) as string;

// ------------------------------------------------------------------ icons

const I = {
  pi: `<svg viewBox="165 165 470 470" aria-hidden="true"><path fill="currentColor" d="M165.29 165.29H517.36V400H400V282.65H165.29ZM165.29 282.65H282.65V400H400V517.36H282.65V634.72H165.29ZM517.36 400H634.72V634.72H517.36Z"/></svg>`,
  group: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="6.1" r="2"/><circle cx="3.4" cy="4.3" r="1.5"/><circle cx="12.6" cy="4.3" r="1.5"/><path d="M4.5 13v-.7a3.5 3.5 0 0 1 7 0v.7a8 8 0 0 1-7 0ZM3.3 10.8a5.3 5.3 0 0 1-2-.6v-.7a2.4 2.4 0 0 1 3.4-2.2m8 3.5a5.3 5.3 0 0 0 2-.6v-.7a2.4 2.4 0 0 0-3.4-2.2"/></svg>`,
  history: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 1.5a6.5 6.5 0 1 1-6.1 8.7l1-.4A5.5 5.5 0 1 0 3.3 5H5.5v1h-4V2h1v2.1A6.5 6.5 0 0 1 8 1.5zM7.5 4h1v3.8l2.6 1.5-.5.9-3.1-1.8V4z"/></svg>`,
  plus: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M7.5 2h1v5.5H14v1H8.5V14h-1V8.5H2v-1h5.5z"/></svg>`,
  newChat: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M2 3.5A1.5 1.5 0 0 1 3.5 2h9A1.5 1.5 0 0 1 14 3.5v6a1.5 1.5 0 0 1-1.5 1.5H6.2L3 13.8V11h.5-.0A1.5 1.5 0 0 1 2 9.5v-6zm1.5-.5a.5.5 0 0 0-.5.5v6c0 .28.22.5.5.5H4v1.6L5.8 10h6.7a.5.5 0 0 0 .5-.5v-6a.5.5 0 0 0-.5-.5h-9zM7.5 4.5h1v1.5H10v1H8.5v1.5h-1V7H6V6h1.5z"/></svg>`,
  slash: `<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" rx="2" fill="none" stroke="currentColor"/><path d="M10 4.5 6 11.5" stroke="currentColor" stroke-width="1.2"/></svg>`,
  attach: `<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" d="M11 4.5 5.6 9.9a1.2 1.2 0 0 0 1.7 1.7l5.4-5.4a2.5 2.5 0 0 0-3.5-3.5L3.8 8.1a3.8 3.8 0 0 0 5.4 5.4L13.5 9"/></svg>`,
  image: `<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor"/><circle cx="5.5" cy="6" r="1.2" fill="currentColor"/><path d="m2 12 4-4 3 3 2-2 3 3" fill="none" stroke="currentColor"/></svg>`,
  send: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 2.5 13.5 8l-.7.7L8.5 4.4V14h-1V4.4L3.2 8.7l-.7-.7z"/></svg>`,
  arrowDown: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 13.5 2.5 8l.7-.7 4.3 4.3V2h1v9.6l4.3-4.3.7.7z"/></svg>`,
  stop: `<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/></svg>`,
  retry: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 2.5a5.5 5.5 0 1 0 5.4 6.5l1 .2A6.5 6.5 0 1 1 12.6 3.4V1.5h1v3.5h-3.5V4h1.8A5.5 5.5 0 0 0 8 2.5z"/></svg>`,
  grip: `<svg viewBox="0 0 16 16"><g fill="currentColor"><circle cx="6" cy="4" r="1.1"/><circle cx="10" cy="4" r="1.1"/><circle cx="6" cy="8" r="1.1"/><circle cx="10" cy="8" r="1.1"/><circle cx="6" cy="12" r="1.1"/><circle cx="10" cy="12" r="1.1"/></g></svg>`,
  chevron: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="m8 5.3 5 5-.7.7L8 6.7 3.7 11l-.7-.7z"/></svg>`,
  split: `<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor"/><path d="M8 2.5v11" stroke="currentColor"/></svg>`,
  close: `<svg viewBox="0 0 16 16"><path fill="currentColor" d="m8 7.3 3.6-3.6.7.7L8.7 8l3.6 3.6-.7.7L8 8.7l-3.6 3.6-.7-.7L7.3 8 3.7 4.4l.7-.7z"/></svg>`,
  terminal: `<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor"/><path d="m4 6 2 2-2 2M7.5 10.5h4" fill="none" stroke="currentColor"/></svg>`,
  tree: `<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" d="M2.5 3.5h5M4.5 3.5v8h3M4.5 7.5h3M9.5 7.5h4M9.5 11.5h4"/></svg>`,
  more: `<svg viewBox="0 0 16 16"><circle cx="3.5" cy="8" r="1.1" fill="currentColor"/><circle cx="8" cy="8" r="1.1" fill="currentColor"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor"/></svg>`,
  brain: `<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" d="M6 2.5a2 2 0 0 0-2 2 2 2 0 0 0-1.5 3 2 2 0 0 0 .5 3.5 2 2 0 0 0 3 2V2.5zM10 2.5a2 2 0 0 1 2 2 2 2 0 0 1 1.5 3 2 2 0 0 1-.5 3.5 2 2 0 0 1-3 2V2.5z"/></svg>`,
};


// ------------------------------------------------------------------ mount

/** What a chat needs from its page: the VS Code webview API, or a tile's share of it. */
export interface ChatApi {
  postMessage(m: any): void;
  getState(): any;
  setState(s: any): void;
}

export interface MountOptions {
  /** Show the header row (session tabs and actions): the sidebar. Editor tabs use VS Code's title bar. */
  header?: boolean;
  /** The session viewer: no composer. */
  readonly?: boolean;
  /** An ACP session uses the transcript and composer without Pi actions. */
  acp?: boolean;
  /** Mixed sidebar tiles keep a separate mounted chat for each backend. */
  backend?: {
    openDefault?(): boolean;
    pick(kind: "pi" | "acp", replaceEmpty?: boolean, profile?: string): void;
    pickDefault(): void;
    configure(): void;
    pickTab(key: string): void;
    closeTab(key: string): void;
  };
  autofocus?: boolean;
  logo?: string;
  /** The chat is a tile in the sidebar: the header can split it and close it. */
  tiles?: { split(): void; close(): void };
}

export interface SidebarTab {
  key: string;
  title: string;
  shown?: boolean;
  busy?: boolean;
  unread?: boolean;
  replacedPi?: string;
}

export interface ComposerDraft {
  text: string;
  attachments: ({ kind: "image"; image: AcpImage; name: string } | { kind: "file"; ref: string; name: string })[];
}

export interface ChatInstance {
  /** A message from the host for this chat. */
  receive(m: any): void;
  focus(): void;
  takeDraft(): ComposerDraft;
  restoreDraft(draft: ComposerDraft): void;
  setPeerTabs(tabs: SidebarTab[], active?: string): void;
  /** Number of tiles in the sidebar: closing a tile needs two, splitting needs fewer than `MAX_TILES`. */
  setTileCount(n: number): void;
  dispose(): void;
}

export const MAX_TILES = 4;

/** The chat that had focus last, for keys that come while nothing has focus (Esc stops that chat's run). */
let focusedFrame: HTMLElement | undefined;

/**
 * Build a chat in `frame` (an empty element). The page can hold several: the sidebar shows one per tile.
 * Listeners on the document go through `on`, so that `dispose` removes them with the chat.
 */
export function mountChat(frame: HTMLElement, vscode: ChatApi, opts: MountOptions = {}): ChatInstance {
  const life = new AbortController();
  function on<K extends keyof DocumentEventMap>(t: Document, type: K, fn: (e: DocumentEventMap[K]) => void, capture?: boolean): void;
  function on<K extends keyof WindowEventMap>(t: Window, type: K, fn: (e: WindowEventMap[K]) => void, capture?: boolean): void;
  function on<K extends keyof HTMLElementEventMap>(t: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, capture?: boolean): void;
  function on(t: EventTarget, type: string, fn: (e: any) => void, capture = false) {
    t.addEventListener(type, fn, { capture, signal: life.signal });
  }
  frame.classList.add("chat-frame");
  on(frame, "focusin", () => (focusedFrame = frame));
  on(frame, "mousedown", () => (focusedFrame = frame));
  /** Keys that reach the document go to the chat that has focus, or that had it last. */
  const isFocusedChat = () => !frame.hidden && (frame.contains(document.activeElement) || (focusedFrame ?? frame) === frame);

  /** Width classes: `narrow` and `tiny` for compact layouts, `wide` for side panels beside the chat. */
  function watchWidth() {
    const ro = new ResizeObserver(() => {
      const w = frame.clientWidth;
      const narrow = w <= 420;
      const changed = narrow !== frame.classList.contains("narrow");
      frame.classList.toggle("narrow", narrow);
      frame.classList.toggle("tiny", w <= 300);
      frame.classList.toggle("wide", w >= 640);
      if (changed) updatePlaceholder();
    });
    ro.observe(frame);
    life.signal.addEventListener("abort", () => ro.disconnect());
  }

  const post = (m: any) => vscode.postMessage(m);

  /** Keep the session file in the webview state, so that a chat tab opens the same session after a window reload. */
  function persistSession(file: string | undefined) {
    const prev = vscode.getState() ?? {};
    if (prev.sessionFile !== file) vscode.setState({ ...prev, sessionFile: file });
  }


  // ------------------------------------------------------------------ DOM

  const app = document.createElement("div");
  app.id = "app";
  app.className = "chat";
  frame.appendChild(app);
  app.innerHTML = `
    <header id="topbar" class="topbar hidden">
      <div id="tb-tabs" class="tb-tabs" role="tablist"><div class="tab active" role="tab"><span id="topbar-title" class="topbar-title tab-label placeholder">Loading…</span></div></div>
      <span class="topbar-actions">
        <button class="sp-icon" id="tb-terminal" title="Continue Session in Terminal" aria-label="Continue session in terminal">${I.terminal}</button>
        <button class="sp-icon" id="tb-tree" title="Session Tree (/tree)" aria-label="Session tree">${I.tree}</button>
        <button class="sp-icon" id="tb-history" title="Resume Session…" aria-label="Resume session">${I.history}</button>
        <button class="sp-icon" id="tb-new" title="New Session" aria-label="New session">${I.plus}</button>
        <button class="sp-icon hidden" id="tb-split" title="Split: add a chat to the sidebar" aria-label="Split">${I.split}</button>
      <button class="sp-icon" id="tb-more" title="More Actions…" aria-label="More actions" aria-haspopup="menu">${I.more}</button>
      </span>
      <div id="tb-menu" class="tb-menu hidden" role="menu">
        <button role="menuitem" data-action="rename">Rename Session…</button>
        <button role="menuitem" data-action="title">Generate Session Title</button>
        <button role="menuitem" data-action="find">Find in Chat…</button>
        <button role="menuitem" data-cmd="pi.newTerminal">Open in Terminal</button>
        <button role="menuitem" data-cmd="pi.openInTab">Open in New Tab</button>
        <button role="menuitem" data-msg="restart">Restart Agent Process</button>
      <button role="menuitem" data-action="closeTile" class="hidden">Close Tile</button>
      </div>
    </header>
    <div id="list-menu" class="list-menu hidden"></div>
    <div id="banner" class="banner hidden"></div>
    <main id="scroll" class="scroll">
      <div id="messages" class="messages"></div>
      <div id="queue" class="queue hidden"></div>
      <div id="empty" class="empty">
        <div class="empty-loading">${opts.acp ? ACP_SPINNER : SPINNER}<span>Loading session…</span></div>
        ${opts.acp ? `<div class="logo acp-logo" aria-hidden="true">${I.group}</div>` : '<img class="logo" id="empty-logo" alt="">'}
        <div class="empty-text">Ask Pi anything about your code.</div>
        <div class="hint">Type <kbd>/</kbd> for commands, <kbd>@</kbd> to mention files, <kbd>!</kbd> to run a shell command.</div>
      </div>
      <div id="working" class="working hidden">${opts.acp ? ACP_SPINNER : SPINNER}<span id="working-text">Working…</span></div>
    </main>
    <div id="dialogs"></div>
    <div class="bottom">
      <div id="widgets-above" class="widgets"></div>
      <div class="composer" id="composer">
        <div id="popup" class="popup hidden"></div>
        <div id="model-picker" class="model-picker hidden"></div>
        <div id="attachments" class="attachments hidden"></div>
        ${opts.acp ? '<div id="acp-attachment-status" class="acp-composer-status attachment-status" role="status"></div><div id="acp-operation" class="acp-composer-status" role="status"></div>' : ""}
        <div class="input-wrap">
          <div id="input-hl" class="input-hl" aria-hidden="true"></div>
          <textarea id="input" rows="1" spellcheck="true" placeholder="Ask Pi…  (/ commands, @ files, ! shell)"></textarea>
        </div>
        <div class="toolbar">
          <div class="backend-picker-wrap hidden" id="backend-picker-wrap">
            <button type="button" class="icon-btn backend-picker" id="btn-backend" aria-haspopup="menu" aria-expanded="false"></button>
            <div class="tb-menu backend-menu hidden" id="backend-menu" role="menu" aria-label="New session backend">
              <button type="button" role="menuitem" data-backend="pi">${I.pi}<span>New Pi Session</span><small class="backend-default">Default</small></button>
              <div id="backend-profiles" class="backend-profiles" role="presentation"></div>
              <button type="button" role="menuitem" data-backend="default">Set Default Backend…</button>
              <button type="button" role="menuitem" data-backend="configure">Configure ACP Profiles…</button>
            </div>
          </div>
          ${opts.acp ? '<span id="acp-profile" class="acp-profile" title="ACP profile">ACP</span>' : ""}
          <button class="icon-btn" id="btn-attach" title="Attach files">${I.attach}</button>
          <button class="icon-btn" id="btn-slash" title="Commands">${I.slash}</button>
          <button class="chip" id="btn-model" title="Select model and effort"><span id="model-name">…</span><span class="chip-level" id="thinking-level"></span></button>
          <span class="spacer"></span>
          <button class="ctx" id="ctx" title="Context usage · click to compact"></button>
          <button class="send" id="btn-send" title="Send (Enter)">${I.send}</button>
        </div>
      </div>
      <div id="widgets-below" class="widgets"></div>
      <div id="statusline" class="statusline"></div>
    </div>
  `;

  /** An element of this chat by id. Each chat (a tile in the sidebar) has its own copy of the ids. */
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => frame.querySelector(`#${id}`) as T;
  /** The session title. It moves between tabs (see renderTabs), so keep the element, not a lookup. */
  const titleEl = $("topbar-title");
  const LOGO = opts.logo ?? "";
  /** Read-only session viewer: no pi process and no composer. The host sends the transcript from the session file. */
  const READONLY = !!opts.readonly;
  if (READONLY) {
    frame.classList.add("readonly");
    $("empty").querySelector(".empty-text")!.textContent = "This session has no messages yet.";
  }
  const ACP = !!opts.acp;
  const backendMenu = $("backend-menu");
  const backendButton = $("btn-backend");
  function closeBackendMenu(restoreFocus = false) {
    if (backendMenu.classList.contains("hidden")) return false;
    backendMenu.classList.add("hidden");
    backendButton.setAttribute("aria-expanded", "false");
    if (restoreFocus) backendButton.focus();
    return true;
  }
  function renderBackendProfiles(names: string[], defaultProfile?: string) {
    const piDefault = backendMenu.querySelector(".backend-default");
    piDefault?.classList.toggle("hidden", !!defaultProfile && names.includes(defaultProfile));
    const focus = backendMenu.contains(document.activeElement);
    const namesOrSetup = names.length ? names : [undefined];
    $("backend-profiles").replaceChildren(...namesOrSetup.map((name) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.dataset.backend = "acp";
      if (name !== undefined) button.dataset.profile = name;
      button.innerHTML = I.group;
      const label = document.createElement("span");
      label.textContent = name === undefined ? "New ACP Session" : `New ${name} Chat`;
      button.title = label.textContent;
      button.append(label);
      if (name !== undefined && name === defaultProfile) button.append(el("small", "backend-default", "Default"));
      return button;
    }));
    if (focus && !backendMenu.contains(document.activeElement)) {
      backendMenu.querySelector<HTMLButtonElement>('button[data-backend="acp"]')?.focus();
    }
  }
  let openBackendMenu: ((index: number) => void) | undefined;
  if (opts.backend || ACP) {
    const wrap = $("backend-picker-wrap");
    const items = () => [...backendMenu.querySelectorAll<HTMLButtonElement>("button")];
    renderBackendProfiles([]);
    const name = ACP ? "ACP" : "Pi";
    backendButton.innerHTML = ACP ? I.group : I.pi;
    backendButton.title = `Backend: ${name}. Choose a backend for a new session`;
    backendButton.setAttribute("aria-label", backendButton.title);
    wrap.classList.remove("hidden");
    const open = (index: number) => {
      closeOverlay();
      backendMenu.classList.remove("hidden");
      backendButton.setAttribute("aria-expanded", "true");
      items()[index]?.focus();
    };
    openBackendMenu = open;
    backendButton.addEventListener("click", () => { if (!closeBackendMenu(true)) open(ACP ? 1 : 0); });
    backendButton.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      open(e.key === "ArrowDown" ? 0 : items().length - 1);
    });
    backendMenu.addEventListener("click", (e) => {
      const item = (e.target as Element).closest<HTMLButtonElement>("button[data-backend]");
      if (!item) return;
      closeBackendMenu(true);
      if (item.dataset.backend === "default") {
        if (opts.backend) opts.backend.pickDefault();
        else post({ type: "pickDefaultBackend" });
      } else if (item.dataset.backend === "configure") {
        if (opts.backend) opts.backend.configure();
        else post({ type: "configureAcpProfiles" });
      } else {
        const backend = item.dataset.backend === "acp" ? "acp" : "pi";
        const profile = item.dataset.profile;
        if (opts.backend) opts.backend.pick(backend, true, profile);
        else post({ type: "pickBackend", backend, profile });
      }
    });
    backendMenu.addEventListener("keydown", (e) => {
      const buttons = items();
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === "ArrowDown" ? (i + 1) % buttons.length
        : e.key === "ArrowUp" ? (i + buttons.length - 1) % buttons.length
          : e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : -1;
      if (next < 0) return;
      e.preventDefault();
      buttons[next]?.focus();
    });
    wrap.addEventListener("focusout", (e) => { if (!wrap.contains(e.relatedTarget as Node | null)) closeBackendMenu(); });
    on(document, "pointerdown", (e) => { if (!wrap.contains(e.target as Node)) closeBackendMenu(); });
    on(window, "blur", () => closeBackendMenu());
  }
  let acpComposer: AcpComposer = { images: false, config: false, compact: false, commands: [], canTitle: false };
  let acpCommands: Command[] = [];
  let acpReady = false;
  let acpSending = false;
  let acpOperation = "";
  if (ACP) {
    frame.classList.add("acp");
    $("empty").querySelector(".empty-text")!.textContent = "Ask the ACP agent about your code.";
    $("empty").querySelector(".hint")!.classList.add("hidden");
    for (const id of ["tb-terminal", "tb-tree", "tb-history"]) $(id).classList.add("hidden");
    $("tb-new").title = "New ACP Session";
    $("tb-new").setAttribute("aria-label", "New ACP Session");
    const piActions = "[data-cmd], [data-msg=restart]";
    $("tb-menu").querySelectorAll(piActions).forEach((b) => b.classList.add("hidden"));
  }
  frame.classList.add("loading"); // until the first snapshot (see setLoading)
  if (!ACP) $<HTMLImageElement>("empty-logo").src = LOGO;
  const scrollEl = $("scroll");
  const messagesEl = $("messages");
  const input = $<HTMLTextAreaElement>("input");
  const popup = $("popup");
  const sendBtn = $("btn-send");

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }

  // ------------------------------------------------------------------ state

  interface Command { name: string; description?: string; source: string }
  const BUILTINS: Command[] = [
    { name: "new", description: "Start a new session", source: "builtin" },
    { name: "resume", description: "Resume a previous session", source: "builtin" },
    { name: "model", description: "Select model", source: "builtin" },
    { name: "thinking", description: "Select thinking level", source: "builtin" },
    { name: "compact", description: "Compact context [instructions]", source: "builtin" },
    { name: "name", description: "Name this session", source: "builtin" },
    { name: "title", description: "Write a short title for this session with a small model", source: "builtin" },
    { name: "tree", description: "Navigate the session tree (branches, labels, summaries)", source: "builtin" },
    { name: "fork", description: "Fork from a previous message", source: "builtin" },
    { name: "clone", description: "Clone the current branch into a new session", source: "builtin" },
    { name: "session", description: "Show session stats", source: "builtin" },
    { name: "copy", description: "Copy last response", source: "builtin" },
    { name: "export", description: "Export session to HTML", source: "builtin" },
    { name: "restart", description: "Restart the pi process (reloads extensions)", source: "builtin" },
  ];

  let commands: Command[] = [];
  let state: any = {};
  let running = false;
  /** Role of the last user, assistant or tool message in the transcript. When it is "assistant", an empty composer offers Continue. */
  let lastRole = "";
  let runStart = 0;
  let outputTokens = 0;
  /** Output tokens of assistant messages that finished in this run. `usage` on events is per message, so the run total is summed here. */
  let runOutputDone = 0;
  /**
   * Images go as image content. Only Pi accepts other files as "@path" references.
   */
  type Attachment = ComposerDraft["attachments"][number];
  let attachments: Attachment[] = [];
  /** Image types that Pi sends inline. Other files go as paths. */
  const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
  let acpImageBytesPending = 0;
  const statuses = new Map<string, string>();
  const widgets = new Map<string, { lines: string[]; placement: string }>();
  /** Widgets the user minimized to their first line. They stay minimized while their lines change. */
  const minimizedWidgets = new Set<string>();
  const toolCards = new Map<string, ToolCard>();
  /** Integrations, with their hooks for this webview (see "integrations" at the end of the file). */
  const integrations: { def: WebIntegration; hooks: WebIntegrationInstance; active: boolean }[] = [];
  /** Hooks of the integrations whose pi extension is loaded. */
  const activeHooks = () => integrations.filter((x) => x.active).map((x) => x.hooks);
  const bashCards = new Map<string, ToolCard>();
  let firstUserText = "";

  // ------------------------------------------------------------------ scrolling

  let stick = true;
  scrollEl.addEventListener("scroll", () => {
    app.classList.toggle("scrolled", scrollEl.scrollTop > 0);
    stick = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 60;
  });
  let scrollQueued = false;
  /** Scroll to the bottom now (same frame as a render), so content never jumps for a frame. */
  function scrollNow() {
    if (stick) scrollEl.scrollTop = scrollEl.scrollHeight;
  }
  function autoscroll() {
    if (!stick || scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      scrollEl.scrollTop = scrollEl.scrollHeight;
    });
  }
  /**
   * Until the first snapshot arrives, the empty transcript shows a loading state instead of the
   * new-session welcome, so a resumed session does not look like a new one while pi starts.
   */
  function setLoading(on: boolean) {
    frame.classList.toggle("loading", on);
    if (on) {
      titleEl.textContent = "Loading…";
      titleEl.title = "";
      titleEl.classList.add("placeholder");
    } else updateTitle();
  }
  function updateEmpty() {
    $("empty").classList.toggle("hidden", messagesEl.childElementCount > 0);
  }

  // ------------------------------------------------------------------ helpers

  function textOf(content: any): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.filter((c) => c?.type === "text").map((c) => c.text).join("\n");
    return "";
  }
  function imagesOf(content: any): any[] {
    return Array.isArray(content) ? content.filter((c) => c?.type === "image") : [];
  }
  /** Transcript images load when they come near the view (webview/images.ts). */
  const lazyImages = createLazyImages(scrollEl);
  life.signal.addEventListener("abort", () => lazyImages.dispose());
  function fmtTokens(n: number): string {
    return n >= 1_000_000 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
  }
  function shortPath(p: string): string {
    if (!p) return "";
    const cwd = state.cwd as string | undefined;
    if (cwd && p.startsWith(cwd + "/")) return p.slice(cwd.length + 1);
    return p;
  }
  const isPathLike = (s: string) => /^(~|\.{1,2})?\/?[\w@.\-]+(\/[\w@.\-]+)*\/?(:\d+(-\d+)?)?$/.test(s) && s.includes("/") || /^[\w\-]+\.[a-z0-9]{1,6}(:\d+)?$/i.test(s);

  /** Make inline code that looks like a path clickable. */
  const COPY_ICON = `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M4 4V2.5A1.5 1.5 0 0 1 5.5 1h7A1.5 1.5 0 0 1 14 2.5v7a1.5 1.5 0 0 1-1.5 1.5H11v1.5A1.5 1.5 0 0 1 9.5 14h-7A1.5 1.5 0 0 1 1 12.5v-7A1.5 1.5 0 0 1 2.5 4H4zm1 0h4.5A1.5 1.5 0 0 1 11 5.5V10h1.5a.5.5 0 0 0 .5-.5v-7a.5.5 0 0 0-.5-.5h-7a.5.5 0 0 0-.5.5V4zM2.5 5a.5.5 0 0 0-.5.5v7c0 .28.22.5.5.5h7a.5.5 0 0 0 .5-.5v-7a.5.5 0 0 0-.5-.5h-7z"/></svg>`;
  const CHECK_ICON = `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M6.3 11.3 2.9 7.9l-.7.7 4.1 4.1 7.6-7.6-.7-.7z"/></svg>`;

  function linkify(root: HTMLElement) {
    root.querySelectorAll("code").forEach((c) => {
      if (c.parentElement?.tagName === "PRE") return;
      const t = c.textContent ?? "";
      if (isPathLike(t)) {
        c.classList.add("file-link");
        c.title = "Open file";
      }
    });
    // Code blocks get a header bar (language + Copy) above the scrolling <pre>, so the
    // button never overlaps code and doesn't scroll away with long lines.
    root.querySelectorAll("pre").forEach((pre) => {
      if (pre.parentElement?.classList.contains("code-block")) return;
      const code = pre.querySelector("code");
      const lang = (code?.className.match(/language-([\w+#.-]+)/)?.[1] ?? "").toLowerCase();
      const wrap = el("div", "code-block");
      const head = el("div", "code-head");
      head.appendChild(el("span", "code-lang", escapeHtml(lang || "text")));
      const b = el("button", "copy-btn", `${COPY_ICON}<span>Copy</span>`);
      b.title = "Copy code";
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const text = (code?.textContent ?? pre.textContent ?? "").replace(/\n$/, "");
        post({ type: "copy", text });
        b.classList.add("done");
        b.innerHTML = `${CHECK_ICON}<span>Copied</span>`;
        setTimeout(() => {
          b.classList.remove("done");
          b.innerHTML = `${COPY_ICON}<span>Copy</span>`;
        }, 1400);
      });
      head.appendChild(b);
      pre.replaceWith(wrap);
      wrap.append(head, pre);
    });
  }
  /** True when the user selected text inside `el` (a drag over a link), so the click must not open it. */
  function selectedIn(el: HTMLElement): boolean {
    const sel = getSelection();
    return !!sel && !sel.isCollapsed && sel.toString().trim() !== "" && el.contains(sel.anchorNode) && el.contains(sel.focusNode);
  }
  on(frame, "click", (e) => {
    const t = e.target as HTMLElement;
    const hit = t.closest(".file-link, a[href]") as HTMLElement | null;
    if (hit && selectedIn(hit)) {
      e.preventDefault();
      return;
    }
    const link = t.closest(".file-link") as HTMLElement | null;
    if (link) {
      const raw = link.dataset.path ?? link.textContent ?? "";
      const m = raw.match(/^(.*?)(?::(\d+)(?:-\d+)?)?$/)!;
      post({ type: "openFile", path: m[1], line: m[2] ? Number(m[2]) : undefined });
      return;
    }
    // Markdown links: web URLs open in the browser, anything else is treated as a path
    // (relative to the session cwd). Letting the webview follow a relative href resolves it
    // against the webview origin, which is wrong, especially under Remote-SSH.
    const a = t.closest("a[href]") as HTMLAnchorElement | null;
    if (a) {
      e.preventDefault();
      const href = a.getAttribute("href") ?? "";
      if (/^[a-z][\w+.-]*:/i.test(href) && !/^file:/i.test(href)) post({ type: "openExternal", url: href });
      else {
        let p = decodeURI(href.replace(/^file:\/\//i, "").replace(/#.*$/, ""));
        const m = p.match(/^(.*?)(?::(\d+)(?:-\d+)?)?$/)!;
        p = m[1];
        if (p) post({ type: "openFile", path: p, line: m[2] ? Number(m[2]) : undefined });
      }
    }
  });

  /**
   * Right-click on a link: VS Code's webview menu has only Cut/Copy/Paste, and Copy copies the
   * selection, which a right-click on a link does not make. Select the link text (unless the user
   * already selected text) and give the menu the target for "Copy Link Address" (`webview/context`).
   * Capture phase: VS Code reads `data-vscode-context` in its own `contextmenu` listener.
   */
  on(frame, "contextmenu", (e) => {
    const t = e.target as HTMLElement;
    const a = t.closest(".file-link, a[href]") as HTMLElement | null;
    if (!a) return;
    const href = a.getAttribute("href") ?? a.dataset.path ?? a.textContent ?? "";
    a.dataset.vscodeContext = JSON.stringify({ webviewSection: "link", href });
    const sel = getSelection();
    if (sel && (sel.isCollapsed || !sel.toString().trim())) {
      const r = document.createRange();
      r.selectNodeContents(a);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }, true);

  /**
   * Copy of selected transcript text through the host clipboard. VS Code routes Cmd/Ctrl+C and the
   * menu's Copy to the webview itself, and that copy can do nothing (seen on table cells). The host
   * write is the same path as the code-block Copy button. Text fields keep the native copy.
   * Rendered markdown is copied as markdown (`selectionMarkdown`), so bold, code and lists stay.
   */
  let lastCopy = { text: "", at: 0 };
  function copySelection(e?: ClipboardEvent): boolean {
    const a = document.activeElement;
    if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) return false;
    const sel = getSelection();
    // Several chats share the page (sidebar tiles): copy only a selection in this one.
    if (!sel || !frame.contains(sel.anchorNode)) return false;
    let text = sel.toString();
    if (!text.trim()) return false;
    try {
      text = selectionMarkdown(sel) ?? text;
    } catch (err) {
      console.warn("pi: markdown copy failed", err);
    }
    // Also give the copy event the markdown, so the native copy does not put plain text over it.
    if (e?.clipboardData) {
      e.clipboardData.setData("text/plain", text);
      e.preventDefault();
    }
    // A keypress and the copy event that VS Code sends for it give the same text: write it once.
    const now = performance.now();
    if (text !== lastCopy.text || now - lastCopy.at > 500) post({ type: "copy", text, quiet: true });
    lastCopy = { text, at: now };
    return true;
  }
  on(document, "keydown", (e) => {
    const mod = /Mac/.test(navigator.platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "c") copySelection();
  }, true);
  on(document, "copy", (e) => copySelection(e as ClipboardEvent), true);

  // ------------------------------------------------------------------ find

  const find = createFind({ scroll: scrollEl, messages: messagesEl, icons: { close: I.close, chevron: I.chevron } });
  life.signal.addEventListener("abort", () => find.hide());
  /** Open the find bar, with the selected text of the transcript (one line) in it. */
  function openFind() {
    const sel = window.getSelection();
    const text = sel && !sel.isCollapsed && sel.anchorNode && messagesEl.contains(sel.anchorNode) ? sel.toString() : "";
    find.show(text && !text.includes("\n") ? text.slice(0, 200) : undefined);
  }
  on(document, "keydown", (e) => {
    if (!isFocusedChat() || e.altKey) return;
    const mod = /Mac/.test(navigator.platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const key = e.key.toLowerCase();
    // Cmd/Ctrl+F opens the bar. With the bar open, F3 and Cmd/Ctrl+G go to the next match (with Shift: the previous one).
    if (mod && !e.shiftKey && key === "f") {
      // A navigator has its own search field.
      if (frame.querySelector(".list-menu:not(.hidden), .model-picker:not(.hidden)")) return;
      e.preventDefault();
      openFind();
    } else if (find.open && (e.key === "F3" || (mod && key === "g"))) {
      e.preventDefault();
      find.step(e.shiftKey ? -1 : 1);
    }
  }, true);

  // ------------------------------------------------------------------ timeline items

  /**
   * Time of the message that is being rendered (ms). Items of a snapshot get the time of their
   * message; live items get the clock.
   */
  let itemTime: number | undefined;
  function toMs(t: any): number | undefined {
    const n = typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;
    return Number.isFinite(n) ? n : undefined;
  }
  const itemNow = () => itemTime ?? Date.now();

  function addItem(kind: string, parent: HTMLElement = messagesEl): HTMLElement {
    const item = el("div", `item ${kind}`);
    item.dataset.ts = String(itemNow());
    parent.appendChild(item);
    updateEmpty();
    autoscroll();
    return item;
  }

  function renderUser(msg: any) {
    const text = textOf(msg.content);
    if (!firstUserText && text) {
      firstUserText = text;
      updateTitle();
    }
    const bubble = el("div", "user-msg");
    bubble.dataset.ts = String(itemNow());
    const body = el("div", "user-text md");
    body.innerHTML = mdUser(text);
    linkify(body);
    bubble.appendChild(body);
    const imgs = imagesOf(msg.content);
    if (imgs.length) {
      const row = el("div", "user-images");
      for (const im of imgs) {
        const img = el("img");
        lazyImages.set(img, im);
        row.appendChild(img);
      }
      bubble.appendChild(row);
    }
    // Collapse long prompts. The toggle row shows that an expanded prompt can collapse again.
    requestAnimationFrame(() => {
      if (body.scrollHeight > 140) {
        bubble.classList.add("collapsible", "collapsed");
        const toggle = el("button", "user-toggle");
        const sync = () => {
          const c = bubble.classList.contains("collapsed");
          toggle.innerHTML = `${CHEVRON_ICON}<span>${c ? "Show more" : "Show less"}</span>`;
          toggle.setAttribute("aria-expanded", String(!c));
        };
        sync();
        bubble.appendChild(toggle);
        bubble.addEventListener("click", (e) => {
          // Let links work and do not collapse while the user selects text.
          if ((e.target as HTMLElement).closest(".file-link, a[href]") || selectedIn(bubble)) return;
          bubble.classList.toggle("collapsed");
          sync();
        });
      }
    });
    messagesEl.appendChild(bubble);
    stick = true;
    updateEmpty();
    autoscroll();
  }

  function renderNote(text: string, cls = "") {
    const n = addItem(`note ${cls}`);
    n.innerHTML = md(text);
    return n;
  }

  // ------------------------------------------------------------------ assistant messages

  interface Block { type: string; el: HTMLElement; text: string; id?: string; sm?: StreamingMarkdown }
  class AssistantView {
    blocks = new Map<number, Block>();
    errorEl?: HTMLElement;
    private pendingRender = new Set<Block>();
    private rafQueued = false;

    block(index: number, type: string, id?: string, name?: string): Block {
      let b = this.blocks.get(index);
      if (b && b.type === type) return b;
      if (type === "text") {
        const item = addItem("text");
        item.appendChild(el("div", "md"));
        b = { type, el: item, text: "" };
      } else if (type === "thinking") {
        const item = addItem("thinking");
        item.innerHTML = `<details><summary>Thinking</summary><div class="thinking-body md"></div></details>`;
        item.classList.add("empty-thinking"); // hidden until the model sends thinking text
        b = { type, el: item, text: "" };
      } else {
        const card = getToolCard(id!, name ?? "tool");
        b = { type, el: card.item, text: "", id };
      }
      this.blocks.set(index, b);
      return b;
    }

    delta(b: Block, delta: string) {
      b.text += delta;
      this.pendingRender.add(b);
      if (this.rafQueued) return;
      this.rafQueued = true;
      requestAnimationFrame(() => {
        this.rafQueued = false;
        for (const x of this.pendingRender) this.renderBlock(x);
        this.pendingRender.clear();
        scrollNow();
      });
    }

    /** Incremental render: only markdown blocks whose source changed are rebuilt. */
    renderBlock(b: Block) {
      if (b.type === "text") {
        b.sm ??= new StreamingMarkdown(b.el.querySelector(".md") as HTMLElement, linkify);
        b.sm.update(b.text);
        b.el.classList.toggle("hidden", !b.text.trim());
      } else if (b.type === "thinking") {
        b.sm ??= new StreamingMarkdown(b.el.querySelector(".thinking-body") as HTMLElement, linkify);
        b.sm.update(b.text);
        b.el.classList.toggle("empty-thinking", !b.text.trim());
      }
    }

    /** Apply the authoritative final message. */
    finalize(msg: any) {
      (msg.content ?? []).forEach((c: any, i: number) => {
        if (c.type === "text") {
          const b = this.block(i, "text");
          b.text = c.text;
          this.renderBlock(b);
        } else if (c.type === "thinking") {
          if (!c.thinking?.trim()) return;
          const b = this.block(i, "thinking");
          b.text = c.thinking;
          this.renderBlock(b);
        } else if (c.type === "toolCall") {
          this.block(i, "toolCall", c.id, c.name);
          getToolCard(c.id, c.name).setArgs(c.arguments);
        }
      });
      if (msg.stopReason === "error") {
        const e = addItem("error");
        e.innerHTML = md(`**Error:** ${msg.errorMessage ?? "unknown error"}`);
      } else if (msg.stopReason === "aborted") {
        addItem("muted").textContent = "Interrupted by user";
      }
      autoscroll();
    }
  }
  let current: AssistantView | undefined;

  // ------------------------------------------------------------------ tool cards

  const TOOL_TITLES: Record<string, string> = { bash: "Bash", read: "Read", edit: "Edit", write: "Write", grep: "Grep", find: "Find", ls: "List" };
  /** pi's own tools. Their `details` are internal (diffs, truncation), so cards do not show them. */
  const BUILTIN_TOOLS = new Set(Object.keys(TOOL_TITLES));
  /** Rows of a tool card, top to bottom. */
  const ROW_ORDER = ["in", "out", "data"] as const;
  type RowKind = (typeof ROW_ORDER)[number];
  const MAX_DETAILS_CHARS = 20_000;

  class ToolCard {
    item: HTMLElement;
    private head: HTMLElement;
    private body: HTMLElement;
    private rows = new Map<RowKind, HTMLElement>();
    /** Tool calls that this tool made while it ran (`ctx.executeTool()`, for example from codemode). */
    private nestedBox?: HTMLElement;
    private nestedList?: HTMLElement;
    private nestedCount = 0;
    private nestedFailed = 0;
    private nestedIncomplete = false;
    /** The user opened or closed the nested calls; do not change that on completion. */
    private nestedToggled = false;
    /** Called once with the outcome, so a parent card can count failed nested calls. */
    onDone?: (isError: boolean) => void;
    args: any = {};
    done = false;
    /** When the tool started to run. Only known live; a snapshot has only the message times. */
    private execStart?: number;

    constructor(public id: string, public name: string, parent?: HTMLElement) {
      this.item = addItem("tool pending", parent);
      this.head = el("div", "tool-head");
      this.body = el("div", "tool-body hidden");
      this.item.append(this.head, this.body);
      this.renderHead();
    }

    /** The tool starts to run now. The card can exist earlier, while the model writes the call. */
    markStarted() {
      if (this.execStart || this.done) return;
      this.execStart = Date.now();
      this.item.dataset.ts = String(this.execStart);
    }

    setArgs(args: any) {
      if (!args) return;
      this.args = args;
      this.renderHead();
      const n = this.name;
      let inText: string | undefined;
      if (n === "bash") inText = args.command;
      else if (n === "write") inText = args.content;
      else if (n === "edit") inText = undefined;
      else if (!["read", "ls", "find", "grep"].includes(n)) inText = JSON.stringify(args, null, 2);
      if (inText !== undefined) this.setRow("in", "IN", escapeHtml(inText));
      if (n === "edit" && !this.done && Array.isArray(args.edits)) {
        this.setRow("out", "", args.edits.map((e: any) => diffFromEdit(e.oldText, e.newText)).join('<div class="diff-sep">⋯</div>'), "diff");
      }
    }

    private renderHead() {
      const a = this.args ?? {};
      const title = TOOL_TITLES[this.name] ?? this.name;
      let sub = "";
      let pathAttr = "";
      const p = a.path ?? a.file_path;
      if (this.name === "bash") sub = escapeHtml(a.description ?? (a.command ?? "").split("\n")[0]);
      else if (p && ["read", "edit", "write", "ls"].includes(this.name)) {
        const range = this.name === "read" && a.offset ? `:${a.offset}${a.limit ? `-${a.offset + a.limit - 1}` : ""}` : "";
        pathAttr = `${p}${a.offset ? `:${a.offset}` : ""}`;
        sub = `<span class="file-link" data-path="${escapeHtml(pathAttr)}">${escapeHtml(shortPath(p))}${range}</span>`;
      } else if (this.name === "grep") sub = `<code>${escapeHtml(a.pattern ?? "")}</code>${a.path ? ` in ${escapeHtml(shortPath(a.path))}` : ""}`;
      else if (this.name === "find") sub = `<code>${escapeHtml(a.pattern ?? "")}</code>${a.path ? ` in ${escapeHtml(shortPath(a.path))}` : ""}`;
      else {
        const first = Object.values(a).find((v) => typeof v === "string") as string | undefined;
        sub = escapeHtml((first ?? "").split("\n")[0].slice(0, 120));
      }
      this.head.innerHTML = `<span class="tool-name">${escapeHtml(title)}</span><span class="tool-sub">${sub}</span>`;
    }

    private setRow(which: RowKind, label: string, html: string, cls = "") {
      this.body.classList.remove("hidden");
      let row = this.rows.get(which);
      if (!row) {
        row = el("div", `tool-row ${which}`);
        row.innerHTML = `<div class="tool-label"></div><div class="tool-content"><pre></pre></div>`;
        row.addEventListener("click", () => row!.classList.toggle("expanded"));
        const next = ROW_ORDER.slice(ROW_ORDER.indexOf(which) + 1).map((k) => this.rows.get(k)).find(Boolean);
        if (next) this.body.insertBefore(row, next);
        else if (this.rows.size) [...this.rows.values()].pop()!.after(row);
        else this.body.prepend(row);
        this.rows.set(which, row);
      }
      (row.querySelector(".tool-label") as HTMLElement).textContent = label;
      const pre = row.querySelector("pre")!;
      pre.className = cls;
      pre.innerHTML = html;
      requestAnimationFrame(() => row!.classList.toggle("overflowing", pre.scrollHeight > pre.clientHeight + 4));
      autoscroll();
    }

    setPartial(result: any) {
      const t = resultText(result);
      if (t) this.setRow("out", "OUT", escapeHtml(tail(t)));
      this.setDetails(result?.details);
    }

    /** Structured `details` of an extension tool, as JSON. Extensions often report progress here. */
    private setDetails(details: any) {
      if (BUILTIN_TOOLS.has(this.name) || details == null || details === "") return;
      if (typeof details === "object" && !Object.keys(details).length) return;
      let t = typeof details === "string" ? details : JSON.stringify(details, null, 2);
      if (t.length > MAX_DETAILS_CHARS) t = t.slice(0, MAX_DETAILS_CHARS) + "\n…";
      this.setRow("data", "DATA", escapeHtml(t));
    }

    /** Card for a tool call that this tool made. Nested calls show as a small timeline under the card. */
    nested(id: string, name: string): ToolCard {
      if (!this.nestedBox) {
        this.nestedBox = el("div", `tool-nested${this.done ? "" : " open"}`);
        const toggle = el("button", "tool-nested-toggle");
        toggle.addEventListener("click", () => {
          this.nestedToggled = true;
          this.nestedBox!.classList.toggle("open");
        });
        this.nestedList = el("div", "tool-nested-list");
        this.nestedBox.append(toggle, this.nestedList);
        this.item.appendChild(this.nestedBox);
      }
      const c = new ToolCard(id, name, this.nestedList);
      c.item.classList.add("nested");
      c.onDone = (isError) => {
        if (isError) this.nestedFailed++;
        this.updateNested();
      };
      this.nestedCount++;
      this.updateNested();
      return c;
    }

    private updateNested() {
      const t = this.nestedBox?.querySelector(".tool-nested-toggle");
      if (!t) return;
      const n = this.nestedCount;
      const parts = [`${n} tool call${n === 1 ? "" : "s"}`];
      if (this.nestedFailed) parts.push(`${this.nestedFailed} failed`);
      if (this.nestedIncomplete) parts.push("record incomplete");
      t.innerHTML = `${CHEVRON_ICON}<span>${escapeHtml(parts.join(" · "))}</span>`;
    }

    /**
     * After a reload, only the tool result's `nestedCalls` record is left: names, arguments,
     * status and errors, but no results. Live calls already have their cards.
     */
    private setNestedRecord(record: any) {
      if (this.nestedCount || !Array.isArray(record?.calls) || !record.calls.length) return;
      for (const r of record.calls) {
        const c = this.nested(`${this.id}/record-${r.id}`, String(r.name ?? "tool"));
        delete c.item.dataset.ts; // the record has no times
        c.setArgs(r.arguments ?? (r.argumentsBytes ? { arguments: `(${r.argumentsBytes} bytes, not kept)` } : {}));
        c.done = true;
        c.item.classList.remove("pending");
        c.item.classList.add(r.status === "error" ? "failed" : r.status === "ok" ? "ok" : "unfinished");
        if (r.error) c.setRow("out", "ERR", escapeHtml(String(r.error)), "err");
        else if (r.status === "unfinished") c.setRow("out", "", "Still running when the calling tool finished.", "muted");
        if (r.status === "error") this.nestedFailed++;
      }
      this.nestedIncomplete = record.complete === false;
      this.updateNested();
    }

    setResult(result: any, isError: boolean) {
      const first = !this.done;
      this.done = true;
      this.item.classList.remove("pending");
      this.item.classList.add(isError ? "failed" : "ok");
      if (first) {
        // Live: show the run time. Snapshot: the start is not known, so show when the tool finished.
        const end = itemNow();
        if (this.execStart) this.item.dataset.dur = String(end - this.execStart);
        else if (itemTime !== undefined) {
          this.item.dataset.ts = String(end);
          this.item.dataset.finished = "1";
        }
      }
      this.setNestedRecord(result?.nestedCalls);
      if (this.nestedBox && !this.nestedToggled) this.nestedBox.classList.remove("open");
      if (first) this.onDone?.(isError);
      this.setDetails(result?.details);
      const diff = result?.details?.diff;
      if (this.name === "edit" && diff && !isError) {
        this.setRow("out", "", renderDiff(diff), "diff");
        return;
      }
      if (this.name === "write" && !isError) return; // IN already shows the content
      const text = resultText(result);
      const imgs = imagesOf(result?.content);
      if (text || !imgs.length) this.setRow("out", isError ? "ERR" : "OUT", escapeHtml(text || "(no output)"), isError ? "err" : "");
      for (const im of imgs) {
        const img = el("img", "tool-image");
        lazyImages.set(img, im);
        this.body.appendChild(img);
        this.body.classList.remove("hidden");
      }
    }
  }

  function tail(s: string, n = 400) {
    const lines = s.split("\n");
    return lines.length > n ? lines.slice(-n).join("\n") : s;
  }
  function resultText(result: any): string {
    return textOf(result?.content ?? "").replace(/\n+$/, "");
  }
  function renderDiff(diff: string): string {
    return diff
      .split("\n")
      .map((l) => {
        const c = l[0] === "+" ? "add" : l[0] === "-" ? "del" : "same";
        return `<span class="dl ${c}">${escapeHtml(l)}</span>`;
      })
      .join("");
  }
  function diffFromEdit(oldText = "", newText = ""): string {
    const del = oldText.split("\n").map((l) => `<span class="dl del">-${escapeHtml(l)}</span>`);
    const add = newText.split("\n").map((l) => `<span class="dl add">+${escapeHtml(l)}</span>`);
    return [...del, ...add].join("");
  }

  /** Card for a tool call. A nested call (`parentId` set) goes under the card of the call that made it. */
  function getToolCard(id: string, name: string, parentId?: string): ToolCard {
    let c = toolCards.get(id);
    if (!c) {
      const parent = parentId ? toolCards.get(parentId) : undefined;
      c = parent ? parent.nested(id, name) : new ToolCard(id, name);
      toolCards.set(id, c);
    }
    return c;
  }

  // ------------------------------------------------------------------ timestamps

  /** `14:32:05` today, `Mar 3 14:32:05` on another day, with the year when it is not this year. */
  function fmtTime(ts: number): string {
    const d = new Date(ts);
    const today = new Date();
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
    if (d.toDateString() === today.toDateString()) return time;
    const year = d.getFullYear() === today.getFullYear() ? undefined : "numeric";
    return `${d.toLocaleDateString([], { month: "short", day: "numeric", year })} ${time}`;
  }
  /** Short run times need tenths of a second: `0.4s`, `7.2s`, then `42s`, `3m 05s`. */
  function fmtRunTime(ms: number): string {
    return ms < 10_000 ? `${(Math.max(0, ms) / 1000).toFixed(1)}s` : fmtDuration(ms);
  }

  /**
   * Show the time of an item when the pointer is on it. The label is made on the first hover, so
   * items that replace their content after `addItem` keep it, and an idle transcript has no extra nodes.
   * The text is in a pseudo-element, so it is not part of a copied selection.
   */
  function showStamp(node: HTMLElement) {
    const ts = Number(node.dataset.ts);
    if (!ts) return;
    const host = node.classList.contains("tool") ? node.querySelector<HTMLElement>(":scope > .tool-head") : node;
    if (!host) return;
    let s = host.querySelector<HTMLElement>(":scope > .ts");
    if (!s) {
      s = el("span", "ts");
      host.appendChild(s);
    }
    const dur = node.dataset.dur ? Number(node.dataset.dur) : undefined;
    const full = new Date(ts).toLocaleString([], { dateStyle: "medium", timeStyle: "medium" });
    s.dataset.label = dur !== undefined ? `${fmtTime(ts)} · ${fmtRunTime(dur)}` : fmtTime(ts);
    s.title = node.dataset.finished ? `Finished ${full}` : dur !== undefined ? `Started ${full}\nRan for ${fmtRunTime(dur)}` : full;
  }
  messagesEl.addEventListener("mouseover", (e) => {
    const node = (e.target as HTMLElement).closest<HTMLElement>("[data-ts]");
    if (node && messagesEl.contains(node)) showStamp(node);
  });

  // ------------------------------------------------------------------ transcript

  /** Show an empty new session while the host starts it (+ and fresh starts), so nothing waits on pi. */
  function showNewSession() {
    setLoading(false);
    // Keep the session on screen for a switch back to its tab.
    if (!keepView()) resetTranscript();
    shownSig = undefined;
    state = { ...state, sessionName: undefined, sessionFile: undefined };
    updateTitle();
    frame.classList.remove("switching");
  }

  function resetTranscript() {
    messagesEl.innerHTML = "";
    toolCards.clear();
    bashCards.clear();
    current = undefined;
    firstUserText = "";
    lastRole = "";
    $("dialogs").innerHTML = "";
    updateEmpty();
  }

  function renderMessage(msg: any) {
    const prev = itemTime;
    itemTime = toMs(msg.timestamp) ?? prev;
    try {
      renderMessageBody(msg);
    } finally {
      itemTime = prev;
    }
  }

  function renderMessageBody(msg: any) {
    if (["user", "assistant", "toolResult", "bashExecution"].includes(msg.role)) lastRole = msg.role;
    switch (msg.role) {
      case "user":
        renderUser(msg);
        break;
      case "assistant": {
        const v = new AssistantView();
        v.finalize(msg);
        break;
      }
      case "toolResult":
        getToolCard(msg.toolCallId, msg.toolName).setResult(msg, msg.isError);
        break;
      case "bashExecution": {
        const c = new ToolCard(`bash-${msg.timestamp}`, "bash");
        c.setArgs({ command: msg.command, description: `! ${msg.command.split("\n")[0]}` });
        c.setResult({ content: [{ type: "text", text: msg.output }] }, !!msg.exitCode && !msg.cancelled);
        break;
      }
      case "custom":
        if (activeHooks().some((i) => i.renderCustomMessage?.(msg))) break;
        if (msg.display) {
          const n = renderNote(textOf(msg.content), "custom");
          n.dataset.type = msg.customType;
        }
        break;
      case "compactionSummary":
        renderCollapsible(msg.tokensBefore ? `Context compacted (from ${fmtTokens(msg.tokensBefore)} tokens)` : "Context compacted", msg.summary);
        break;
      case "branchSummary":
        renderCollapsible("Branch summary", msg.summary);
        break;
    }
  }

  function renderCollapsible(title: string, body: string) {
    const item = addItem("note summary");
    item.innerHTML = `<details><summary>${escapeHtml(title)}</summary><div class="md">${md(body)}</div></details>`;
  }

  // ------------------------------------------------------------------ events

  function onEvent(e: any) {
    if (TRANSCRIPT_EVENTS.has(e.type)) shownSig = undefined;
    switch (e.type) {
      case "agent_start":
        setRunning(true);
        break;
      case "agent_settled":
        acpSending = false;
        setRunning(false);
        break;
      case "message_start":
        if (e.message.role === "assistant") current = new AssistantView();
        else if (e.message.role !== "toolResult" && e.message.role !== "bashExecution") renderMessage(e.message);
        break;
      case "message_update": {
        const ev = e.assistantMessageEvent;
        if (!current) current = new AssistantView();
        if (e.usage?.output != null) outputTokens = runOutputDone + e.usage.output;
        switch (ev.type) {
          case "text_start":
            current.block(ev.contentIndex, "text");
            break;
          case "text_delta":
            current.delta(current.block(ev.contentIndex, "text"), ev.delta);
            break;
          case "thinking_start":
            current.block(ev.contentIndex, "thinking");
            break;
          case "thinking_delta":
            current.delta(current.block(ev.contentIndex, "thinking"), ev.delta);
            break;
          case "toolcall_start":
            current.block(ev.contentIndex, "toolCall", ev.id, ev.toolName);
            break;
          case "toolcall_end":
            current.block(ev.contentIndex, "toolCall", ev.toolCall.id, ev.toolCall.name);
            getToolCard(ev.toolCall.id, ev.toolCall.name).setArgs(ev.toolCall.arguments);
            break;
        }
        updateWorking();
        break;
      }
      case "message_end":
        if (e.message.role === "assistant" || e.message.role === "toolResult") lastRole = e.message.role;
        if (e.message.role === "assistant") {
          if (running) {
            runOutputDone += e.message.usage?.output ?? 0;
            outputTokens = runOutputDone;
          }
          (current ?? new AssistantView()).finalize(e.message);
          current = undefined;
        } else if (e.message.role === "toolResult") {
          getToolCard(e.message.toolCallId, e.message.toolName).setResult(e.message, e.message.isError);
        }
        break;
      case "tool_execution_start": {
        const c = getToolCard(e.toolCallId, e.toolName, e.parentToolCallId);
        c.markStarted();
        if (e.args && !Object.keys(c.args).length) c.setArgs(e.args);
        break;
      }
      case "tool_execution_update":
        getToolCard(e.toolCallId, e.toolName, e.parentToolCallId).setPartial(e.partialResult);
        break;
      case "tool_execution_end":
        getToolCard(e.toolCallId, e.toolName, e.parentToolCallId).setResult(e.result, e.isError);
        break;
      case "queue_update":
        renderQueue(e.steering ?? [], e.followUp ?? [], e.steeringImages ?? [], e.followUpImages ?? []);
        break;
      case "compaction_start":
        compacting = true;
        updateStats();
        updatePlaceholder();
        renderNote(`Compacting context (${e.reason})…`, "muted compaction live");
        break;
      case "compaction_end":
        compacting = false;
        for (const n of messagesEl.querySelectorAll(".note.compaction.live")) n.classList.remove("live");
        updateStats();
        updatePlaceholder();
        if (e.result) renderNote(`Context compacted: ${fmtTokens(e.result.tokensBefore)} → ~${fmtTokens(e.result.estimatedTokensAfter ?? 0)} tokens`, "muted");
        else if (e.errorMessage) renderNote(`Could not compact the context: ${e.errorMessage}`, "error");
        else if (e.aborted) renderNote("Compaction aborted", "muted");
        break;
      case "auto_retry_start":
        renderNote(`Retrying (${e.attempt}/${e.maxAttempts}) in ${Math.round(e.delayMs / 1000)}s — ${e.errorMessage}`, "muted");
        break;
      case "auto_retry_end":
        if (!e.success) renderNote(e.finalError ? `Automatic retry failed: ${e.finalError}` : "Automatic retry failed.", "error");
        break;
      case "session_info_changed":
        state.sessionName = e.name;
        updateTitle();
        break;
      case "thinking_level_changed":
        state.thinkingLevel = e.level;
        updateModel();
        break;
      case "extension_error":
        renderNote(`Extension error (${e.event}) in \`${shortPath(e.extensionPath)}\`: ${e.error}`, "error");
        break;
      case "bash_execution_update": {
        const c = bashCards.get(e.id);
        if (c) {
          (c as any)._out = ((c as any)._out ?? "") + e.delta;
          c.setPartial({ content: [{ type: "text", text: (c as any)._out }] });
        }
        break;
      }
      case "extension_ui_request":
        onExtensionUi(e);
        break;
      case "entry_appended":
        for (const i of activeHooks()) i.onEntry?.(e.entry);
        break;
    }
  }

  // ------------------------------------------------------------------ extension UI

  function onExtensionUi(r: any) {
    switch (r.method) {
      case "setStatus":
        if (r.statusText === undefined || r.statusText === null || r.statusText === "") statuses.delete(r.statusKey);
        else statuses.set(r.statusKey, r.statusText);
        renderStatus();
        break;
      case "setWidget":
        if (!r.widgetLines) widgets.delete(r.widgetKey);
        else widgets.set(r.widgetKey, { lines: r.widgetLines, placement: r.widgetPlacement ?? "aboveEditor" });
        renderWidgets();
        break;
      case "set_editor_text":
        input.value = r.text ?? "";
        resizeInput();
        input.focus();
        break;
      case "setTitle":
        break;
      case "notify": {
        const text = stripAnsi(r.message ?? "");
        for (const i of activeHooks()) i.onNotice?.(text, r.notifyType ?? "info");
        break; // the host shows it as a VS Code notification
      }
      case "select":
      case "confirm":
      case "input":
      case "editor":
        showDialog(r);
        break;
    }
  }

  function renderStatus() {
    const s = $("statusline");
    s.innerHTML = [...statuses.values()].map((t) => `<span class="status-item">${ansiToHtml(t)}</span>`).join("");
  }
  /** One DOM box per widget key. Boxes are updated in place: a rebuild between mousedown and mouseup would drop the click. */
  const widgetBoxes = new Map<string, { box: HTMLElement; body: HTMLElement; toggle: HTMLElement; html: string }>();
  function renderWidgets() {
    const above = $("widgets-above");
    const below = $("widgets-below");
    for (const [key, v] of widgetBoxes) {
      if (widgets.has(key)) continue;
      v.box.remove();
      widgetBoxes.delete(key);
    }
    const order: Record<string, HTMLElement[]> = { above: [], below: [] };
    for (const [key, w] of widgets) {
      const min = minimizedWidgets.has(key);
      let v = widgetBoxes.get(key);
      if (!v) {
        const box = el("div", "widget");
        box.dataset.key = key;
        const body = el("div", "widget-body");
        const toggle = el("button", "widget-toggle", I.chevron);
        toggle.addEventListener("click", () => {
          if (minimizedWidgets.has(key)) minimizedWidgets.delete(key);
          else minimizedWidgets.add(key);
          renderWidgets();
        });
        box.append(body, toggle);
        v = { box, body, toggle, html: "" };
        widgetBoxes.set(key, v);
      }
      // TUI widgets pad themselves with blank rows; the box has its own padding. Minimized: only the first line.
      const blank = (l: string) => !stripAnsi(l).trim();
      let lines = w.lines.slice();
      while (lines.length > 1 && blank(lines[0])) lines.shift();
      while (lines.length > 1 && blank(lines[lines.length - 1])) lines.pop();
      if (min) lines = lines.slice(0, 1);
      const html = lines.map((l) => `<div>${ansiToHtml(l) || "&nbsp;"}</div>`).join("");
      if (html !== v.html) {
        v.body.innerHTML = html;
        v.html = html;
      }
      v.box.classList.toggle("minimized", min);
      v.toggle.title = min ? "Expand" : "Minimize";
      v.toggle.setAttribute("aria-label", v.toggle.title);
      v.toggle.setAttribute("aria-expanded", String(!min));
      order[w.placement === "belowEditor" ? "below" : "above"].push(v.box);
    }
    // Append only when the order or parent differs, so boxes that stay put are not detached.
    for (const [parent, boxes] of [[above, order.above], [below, order.below]] as const) {
      if (parent.children.length === boxes.length && boxes.every((b, i) => parent.children[i] === b)) continue;
      parent.replaceChildren(...boxes);
    }
  }

  function showDialog(r: any) {
    const box = el("div", "dialog");
    box.dataset.id = r.id;
    const respond = (resp: any) => {
      post({ type: "uiResponse", response: { id: r.id, ...resp } });
      box.remove();
      input.focus();
    };
    const title = el("div", "dialog-title");
    title.innerHTML = ansiToHtml(r.title ?? "");
    box.appendChild(title);
    if (r.message) {
      const m = el("div", "dialog-message md");
      m.innerHTML = md(stripAnsi(r.message));
      box.appendChild(m);
    }
    const actions = el("div", "dialog-actions");
    let focusEl: HTMLElement | undefined;

    if (r.method === "select") {
      const list = el("div", "dialog-options");
      const opts: string[] = r.options ?? [];
      let filter: HTMLInputElement | undefined;
      let sel = 0;
      const buttons = opts.map((o, i) => {
        const b = el("button", "option");
        b.innerHTML = `<span class="num">${i < 9 ? i + 1 : ""}</span>${ansiToHtml(o)}`;
        b.addEventListener("click", () => respond({ value: o }));
        list.appendChild(b);
        return b;
      });
      const visible = () => buttons.filter((b) => !b.classList.contains("hidden"));
      const highlight = () => visible().forEach((b, i) => b.classList.toggle("active", i === sel));
      if (opts.length > 8) {
        filter = el("input", "dialog-input") as HTMLInputElement;
        filter.placeholder = "Filter…";
        filter.addEventListener("input", () => {
          const q = filter!.value.toLowerCase();
          buttons.forEach((b, i) => b.classList.toggle("hidden", !opts[i].toLowerCase().includes(q)));
          sel = 0;
          highlight();
        });
        box.appendChild(filter);
      }
      box.appendChild(list);
      highlight();
      box.tabIndex = 0;
      box.addEventListener("keydown", (e) => {
        const v = visible();
        if (e.key === "ArrowDown") { sel = Math.min(sel + 1, v.length - 1); highlight(); e.preventDefault(); }
        else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); highlight(); e.preventDefault(); }
        else if (e.key === "Enter") { v[sel]?.click(); e.preventDefault(); }
        else if (e.key === "Escape") respond({ cancelled: true });
        else if (!filter && /^[1-9]$/.test(e.key)) buttons[Number(e.key) - 1]?.click();
      });
      focusEl = filter ?? box;
      const cancel = el("button", "btn secondary", "Cancel");
      cancel.addEventListener("click", () => respond({ cancelled: true }));
      actions.appendChild(cancel);
    } else if (r.method === "confirm") {
      const yes = el("button", "btn", "Yes");
      const no = el("button", "btn secondary", "No");
      yes.addEventListener("click", () => respond({ confirmed: true }));
      no.addEventListener("click", () => respond({ confirmed: false }));
      actions.append(yes, no);
      box.tabIndex = 0;
      box.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === "y") yes.click();
        else if (e.key === "Escape" || e.key === "n") no.click();
      });
      focusEl = yes;
    } else {
      const multi = r.method === "editor";
      const field = (multi ? el("textarea", "dialog-input editor") : el("input", "dialog-input")) as HTMLInputElement | HTMLTextAreaElement;
      field.placeholder = r.placeholder ?? "";
      if (multi) field.value = r.prefill ?? "";
      box.appendChild(field);
      const ok = el("button", "btn", multi ? "Submit" : "OK");
      const cancel = el("button", "btn secondary", "Cancel");
      ok.addEventListener("click", () => respond({ value: field.value }));
      cancel.addEventListener("click", () => respond({ cancelled: true }));
      field.addEventListener("keydown", (e: any) => {
        if (e.key === "Enter" && (!multi || e.metaKey || e.ctrlKey)) { e.preventDefault(); ok.click(); }
        else if (e.key === "Escape") cancel.click();
      });
      actions.append(ok, cancel);
      focusEl = field;
    }
    box.appendChild(actions);

    if (r.timeout) {
      const bar = el("div", "dialog-timeout");
      bar.style.animationDuration = `${r.timeout}ms`;
      box.appendChild(bar);
      setTimeout(() => box.remove(), r.timeout + 200);
    }
    $("dialogs").appendChild(box);
    setTimeout(() => focusEl?.focus(), 0);
    stick = true;
    autoscroll();
  }

  // ------------------------------------------------------------------ header / footer

  /** The sidebar shows the title in its own header row; editor tabs get it reported via the host. */
  let lastTitle: string | undefined;
  let lastTitleKey: string | undefined;
  function updateTitle() {
    const t = state.sessionName || firstUserText.split("\n")[0].slice(0, 80) || undefined;
    titleEl.textContent = t ?? "New session";
    titleEl.title = t ? `${t}\nDouble-click to rename` : "Double-click to rename";
    titleEl.classList.toggle("placeholder", !t);
    // The file says which session the title is of: the webview can show a tab before the host switched to it.
    const key = `${state.sessionFile ?? ""}\n${t ?? ""}`;
    if (key === lastTitleKey) return;
    lastTitleKey = key;
    lastTitle = t;
    post({ type: "title", title: t, file: state.sessionFile });
  }
  function levelLabel(l?: string): string {
    if (!l) return "";
    return l === "xhigh" ? "X-High" : l[0].toUpperCase() + l.slice(1);
  }
  function updateModel() {
    if (ACP) return;
    const m = state.model;
    $("model-name").textContent = m ? (m.name ?? m.id) : "Select model";
    $("btn-model").title = m ? `${m.provider}/${m.id} — click to change model or effort` : "Select model";
    const lvl = state.thinkingLevel ?? "off";
    $("thinking-level").textContent = m?.reasoning ? levelLabel(lvl) : "";
    if (picker.open) picker.render();
  }
  let lastStats: any;
  let compacting = false;

  const acpIdle = () => acpReady && !running && !acpSending && !acpOperation;
  const acpUsage = () => Number.isFinite(acpComposer.usage) ? acpComposer.usage : undefined;
  const canAcpCompact = () => acpIdle() && acpComposer.compact;
  const acpWaitReason = () => !acpReady ? "ACP agent is not ready" : acpOperation || "Wait for the ACP agent to finish";

  function setAcpOperation(message: string) {
    acpOperation = message;
    $("acp-operation").textContent = message;
  }

  /** Keep disabled ACP controls focusable and hoverable so their tooltips still work. */
  function setAcpControl(button: HTMLElement, enabled: boolean, title: string, label = title) {
    button.setAttribute("aria-disabled", String(!enabled));
    button.setAttribute("aria-label", label);
    button.title = title;
  }

  function updateAcpControls() {
    const { images, model, effort, config, canTitle } = acpComposer;
    const idle = acpIdle();
    const wait = acpWaitReason();
    setAcpControl($("btn-attach"), acpReady && images,
      !acpReady ? wait : images ? "Attach images" : "This ACP agent does not accept images", "Attach images");
    setAcpControl($("btn-slash"), acpReady && !!acpCommands.length,
      !acpReady ? wait : acpCommands.length ? "Commands" : "This ACP agent has no commands", "Commands");
    $("model-name").textContent = model || (config ? "Configure agent" : "Model");
    $("thinking-level").textContent = effort ?? "";
    const selected = [model, effort].filter(Boolean).join(" · ");
    const action = !idle ? wait : config ? "Configure ACP agent" : "This ACP agent does not support configuration";
    setAcpControl($("btn-model"), idle && config, selected ? `${selected}\n${action}` : action,
      selected ? `Configure ACP agent: ${selected}` : "Configure ACP agent");
    const title = $("tb-menu").querySelector<HTMLElement>("[data-action=title]")!;
    setAcpControl(title, idle && canTitle,
      !idle ? wait : canTitle ? "Generate Session Title" : "Session title generation is unavailable", "Generate Session Title");
  }

  /** Context-usage button in the toolbar: shows %, click compacts (like /compact). */
  function updateStats(s: any = lastStats) {
    lastStats = s;
    const ctx = $<HTMLButtonElement>("ctx");
    const cu = s?.contextUsage;
    const percent = ACP ? acpUsage() : cu?.percent;
    const pct = percent != null ? `${Math.round(percent)}%` : ACP ? "–" : "";
    ctx.classList.toggle("hidden", !pct && !compacting);
    ctx.classList.toggle("compacting", compacting);
    if (!ACP) ctx.disabled = compacting || running;
    const frac = Math.max(0, Math.min(1, (percent ?? 0) / 100));
    const level = frac >= 0.9 ? "high" : frac >= 0.7 ? "warn" : "ok";
    ctx.dataset.level = compacting ? "busy" : level;
    // Ring gauge (r=6 → circumference ≈ 37.7) + percentage + hover-revealed action label.
    const C = 37.7;
    ctx.innerHTML = compacting
      ? `${ACP ? ACP_SPINNER : SPINNER}<span class="ctx-pct">Compacting…</span>`
      : `<svg class="ctx-ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" class="ctx-track"/><circle cx="8" cy="8" r="6" class="ctx-fill" stroke-dasharray="${(frac * C).toFixed(2)} ${C}" transform="rotate(-90 8 8)"/></svg><span class="ctx-pct">${pct}</span><span class="ctx-action">Compact</span>`;
    if (ACP) {
      const usage = percent === undefined ? "Context usage unavailable" : `Context usage: ${pct}`;
      const action = !acpIdle() ? acpWaitReason()
        : !acpComposer.compact ? "This ACP agent does not support compaction" : "Click to compact context";
      setAcpControl(ctx, canAcpCompact(), `${usage}\n${action}`);
      return;
    }
    const usage = cu
      ? `Context: ${cu.tokens != null ? fmtTokens(cu.tokens) : "?"} / ${fmtTokens(cu.contextWindow)} tokens (${pct || "?"})`
      : "Context usage";
    ctx.title = compacting
      ? "Compacting context…"
      : running
        ? `${usage}\nCompaction is available once Pi finishes`
        : `${usage}\nClick to compact now: older messages are summarized to free up context (/compact)`;
  }
  $("ctx").addEventListener("click", () => {
    if (ACP) {
      if (canAcpCompact()) post({ type: "acpCompact" });
      return;
    }
    if (compacting || running) return;
    post({ type: "builtin", name: "compact", arg: "" });
  });

  let workingTimer: number | undefined;
  const VERBS = ["Working", "Thinking", "Pondering", "Computing", "Tinkering", "Reasoning", "Cooking"];
  let verb = VERBS[0];
  function setRunning(r: boolean) {
    running = r;
    frame.classList.toggle("running", r);
    $("working").classList.toggle("hidden", !r);
    updatePlaceholder();
    if (r) {
      runStart = Date.now();
      outputTokens = 0;
      runOutputDone = 0;
      verb = VERBS[Math.floor(Math.random() * VERBS.length)];
      clearInterval(workingTimer);
      workingTimer = window.setInterval(updateWorking, 1000);
      updateWorking();
      stick = true;
      autoscroll();
    } else {
      clearInterval(workingTimer);
    }
    updateSendButton();
    if (ACP) updateAcpControls();
    updateStats();
  }
  /** Narrow chats (tiles side by side) get short placeholders without the key hints. */
  /** The chat is narrow (a tile, a thin sidebar). Set by `watchWidth`. */
  const isNarrow = () => frame.classList.contains("narrow");
  /** While pi compacts, messages wait in the queue and go to pi when compaction ends. */
  function updatePlaceholder() {
    if (ACP) {
      input.placeholder = running ? "Wait for the ACP agent…" : "Ask the ACP agent…";
      return;
    }
    if (isNarrow()) {
      input.placeholder = compacting ? "Queue for after compaction…" : running ? "Steer or queue…" : "Ask Pi…";
      return;
    }
    input.placeholder = running
      ? compacting
        ? "Queue a message for after compaction…  (Enter steers, ⌥Enter follow-up, Esc stops)"
        : "Queue another message…  (Enter steers, ⌥Enter follow-up, Esc stops)"
      : compacting
        ? "Queue a message for after compaction…  (Enter steers, ⌥Enter follow-up)"
        : "Ask Pi…  (/ commands, @ files, ! shell)";
  }
  function updateWorking() {
    if (!running) return;
    const toks = outputTokens ? ` · ↓ ${fmtTokens(outputTokens)} tokens` : "";
    $("working-text").textContent = `${verb}… (${fmtDuration(Date.now() - runStart)}${toks} · esc to interrupt)`;
  }

  type QueueKind = "steer" | "followUp";
  const QUEUE_TAG: Record<QueueKind, { label: string; title: string }> = {
    steer: { label: "steer", title: "Steer: pi reads it after the current tool call" },
    followUp: { label: "follow-up", title: "Follow-up: pi reads it when the run ends" },
  };
  /** The queued message being dragged, to reorder it among messages of the same kind. */
  let queueDrag: { kind: QueueKind; index: number } | undefined;

  /**
   * Queued messages show as dimmed user messages at the end of the transcript, in the order pi
   * delivers them (steering first). Each one can be removed, moved back to the input box to edit,
   * sent now, or dragged to reorder. A message with images shows them as small thumbnails.
   */
  function renderQueue(steering: string[], followUp: string[], steeringImages: (any[] | null)[] = [], followUpImages: (any[] | null)[] = []) {
    const q = $("queue");
    const items = [
      ...steering.map((text, index) => ({ text, index, kind: "steer" as QueueKind, images: steeringImages[index] ?? [] })),
      ...followUp.map((text, index) => ({ text, index, kind: "followUp" as QueueKind, images: followUpImages[index] ?? [] })),
    ];
    q.classList.toggle("hidden", !items.length);
    q.innerHTML = "";
    for (const it of items) {
      const op = (name: "remove" | "sendNow" | "move" | "edit", to?: number) =>
        post({ type: "queueOp", op: name, kind: it.kind, index: it.index, text: it.text, to });
      const row = el("div", "user-msg queued-msg");
      row.draggable = true;
      const tag = el("span", "tag", QUEUE_TAG[it.kind].label);
      tag.title = QUEUE_TAG[it.kind].title;
      const text = el("span", "queued-text");
      text.textContent = it.text.replace(/\s+/g, " ").trim();
      text.title = it.text;
      const thumbs = el("span", "queued-images");
      for (const img of it.images) {
        if (!img?.data) continue;
        const t = document.createElement("img");
        t.src = `data:${img.mimeType};base64,${img.data}`;
        t.alt = "Attached image";
        t.draggable = false;
        thumbs.appendChild(t);
      }
      thumbs.title = it.images.length === 1 ? "1 image" : `${it.images.length} images`;
      const actions = el("span", "queued-actions");
      const btn = (icon: string, title: string, fn: () => void) => {
        const b = el("button", "icon-btn", icon);
        b.title = title;
        b.setAttribute("aria-label", title);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          fn();
        });
        actions.appendChild(b);
      };
      btn(I.arrowDown, "Move to input box to edit", () => op("edit"));
      btn(I.send, "Send now (stops the current run)", () => op("sendNow"));
      btn(I.close, "Remove", () => op("remove"));
      const grip = el("span", "queued-grip", I.grip);
      grip.title = "Drag to reorder";
      row.append(grip, tag, ...(thumbs.childElementCount ? [thumbs] : []), text, actions);
      row.addEventListener("dragstart", (e) => {
        queueDrag = { kind: it.kind, index: it.index };
        e.dataTransfer!.effectAllowed = "move";
        row.classList.add("dragging");
      });
      row.addEventListener("dragend", () => {
        queueDrag = undefined;
        row.classList.remove("dragging");
        q.querySelectorAll(".drop-before, .drop-after").forEach((n) => n.classList.remove("drop-before", "drop-after"));
      });
      // Drop on the top half to go before this message, on the bottom half to go after it.
      const after = (e: DragEvent) => e.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2;
      row.addEventListener("dragover", (e) => {
        if (!queueDrag || queueDrag.kind !== it.kind) return;
        e.preventDefault();
        row.classList.toggle("drop-after", after(e));
        row.classList.toggle("drop-before", !after(e));
      });
      row.addEventListener("dragleave", () => row.classList.remove("drop-before", "drop-after"));
      row.addEventListener("drop", (e) => {
        if (!queueDrag || queueDrag.kind !== it.kind) return;
        e.preventDefault();
        const from = queueDrag.index;
        let to = it.index + (after(e) ? 1 : 0);
        if (from < to) to--; // the list is one shorter once the message is taken out
        if (to !== from) {
          const list = it.kind === "steer" ? steering : followUp;
          post({ type: "queueOp", op: "move", kind: it.kind, index: from, text: list[from], to });
        }
      });
      q.appendChild(row);
    }
    if (items.length > 1) {
      const clear = el("button", "link queue-clear", "Clear queue");
      clear.title = "Move all queued messages back to the input box";
      clear.addEventListener("click", () => post({ type: "clearQueue" }));
      q.appendChild(clear);
    }
    scrollNow();
  }

  // Sidebar header row: session name + session actions (replaces the native view toolbar).
  if (opts.header) {
    $("topbar").classList.remove("hidden");
    frame.classList.add("has-topbar");
    $("tb-terminal").addEventListener("click", () => post({ type: "openTerminal" }));
    $("tb-tree").addEventListener("click", () => post({ type: "builtin", name: "tree", arg: "" }));
    $("tb-history").addEventListener("click", () => post({ type: "builtin", name: "resume", arg: "" }));
    $("tb-new").addEventListener("click", () => {
    if (opts.backend?.openDefault?.()) return;
    if (ACP) {
      openBackendMenu?.(1);
      return;
    }
    // Show the new session now; the host sends it when it is ready (at once if a spare process waits).
    if (!running) {
      // Draw the new tab now, after all the tabs. The shown tab keeps its title as a plain tab.
      if (lastTabs) setTabsNow([...lastTabs.map((t) => (t.shown ? { ...t, shown: false, title: titleEl.textContent || t.title } : t)), NEW_TAB]);
      showNewSession();
    }
    post({ type: "builtin", name: "new", arg: "" });
  });
    const menu = $("tb-menu");
    const closeMenu = () => menu.classList.add("hidden");
    $("tb-more").addEventListener("click", (e) => {
      e.stopPropagation();
      menu.classList.toggle("hidden");
      if (!menu.classList.contains("hidden")) menu.querySelector<HTMLElement>("button")?.focus();
    });
    menu.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("button");
      if (!b || b.getAttribute("aria-disabled") === "true") return;
      closeMenu();
      if (b.dataset.action === "rename") renameInline();
      else if (b.dataset.action === "title") post(ACP ? { type: "acpTitleRequest" } : { type: "builtin", name: "title", arg: "" });
      else if (b.dataset.action === "find") openFind();
      else if (b.dataset.action === "closeTile") opts.tiles?.close();
      else if (b.dataset.cmd) post({ type: "runCommand", command: b.dataset.cmd });
      else if (b.dataset.msg) post({ type: b.dataset.msg });
    });
    menu.addEventListener("keydown", (e) => {
      const items = [...menu.querySelectorAll<HTMLElement>("button:not(.hidden)")];
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
      } else if (e.key === "Escape") {
        e.stopPropagation();
        closeMenu();
        $("tb-more").focus();
      }
    });
    on(document, "click", (e) => !menu.contains(e.target as Node) && closeMenu());
    on(window, "blur", closeMenu);
    titleEl.addEventListener("dblclick", renameInline);
    $("tb-split").addEventListener("click", () => opts.tiles?.split());
    // A vertical wheel scrolls the tabs sideways.
    $("tb-tabs").addEventListener("wheel", (e) => {
      if (!e.deltaY || e.deltaX) return;
      $("tb-tabs").scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
  }

  /** A session tab in the sidebar header (see `syncTabs` in controller.ts). */
  type TabInfo = SidebarTab;
  let peerTabs: SidebarTab[] = [];
  let peerActive: string | undefined;

  function peerTab(t: SidebarTab, backend: "Pi" | "ACP", active = false) {
    const tab = el("div", `tab${active ? " active" : ""}${t.busy ? " busy" : ""}${t.unread ? " unread" : ""}`);
    tab.classList.add("backend-peer");
    tab.dataset.backend = backend.toLowerCase();
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(active));
    tab.title = `${t.title} (${backend})`;
    if (backend === "ACP") tab.append(el("span", "acp-tab-dot"));
    if (active) {
      titleEl.textContent = t.title;
      titleEl.classList.remove("placeholder");
      tab.append(titleEl);
    } else tab.append(el("span", "tab-label", escapeHtml(t.title)));
    const close = el("button", "tab-close", I.close);
    close.setAttribute("aria-label", `Close ${backend} tab`);
    close.title = `Close ${backend} tab`;
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      opts.backend?.closeTab(t.key);
    });
    tab.append(el("span", "tab-mark", t.busy ? (backend === "ACP" ? ACP_SPINNER : SPINNER) : t.unread ? "●" : ""), close);
    tab.addEventListener("click", () => { if (!active) opts.backend?.pickTab(t.key); });
    tab.addEventListener("auxclick", (e) => { if (e.button === 1) opts.backend?.closeTab(t.key); });
    return tab;
  }

  function setPeerTabs(tabs: SidebarTab[], active?: string) {
    if (JSON.stringify(tabs) === JSON.stringify(peerTabs) && active === peerActive) return;
    peerTabs = tabs;
    peerActive = active;
    if (ACP) renderPeerTabs();
    else setTabsNow(lastTabs ?? [NEW_TAB]);
  }

  function renderPeerTabs() {
    const strip = $("tb-tabs");
    if (!opts.backend || strip.querySelector(".topbar-rename")) return;
    strip.replaceChildren(...peerTabs.map((t) => peerTab(t, t.key.startsWith("acp-") ? "ACP" : "Pi", t.key === peerActive)));
    strip.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /**
   * Draw the session tabs. The shown tab uses `#topbar-title` as its label, so the title, the loading
   * state and the rename in place work as without tabs. Other tabs show the title that the host sends.
   */
  let pendingTabs: TabInfo[] | undefined;
  /** The tab of a new session that the host has not reported yet. */
  const NEW_TAB: TabInfo = { key: "", title: "", shown: true, busy: false, unread: false };
  /** Draw tabs that the webview expects, before the host sends them (a click on + or on ×). */
  function setTabsNow(tabs: TabInfo[]) {
    lastTabsJson = "";
    renderTabs(tabs);
  }
  let lastTabsJson = "";
  /**
   * The tab that you clicked last, and the number of the click. Tabs that the host sent before it had the
   * click (their `pick` is lower) show this tab, so that they do not take the click back.
   */
  let picked: { key: string; seq: number } | undefined;
  let pickSeq = 0;
  /** Tabs from the host: until the host has the last click, keep the clicked tab shown. */
  function hostTabs(tabs: TabInfo[], pick: number): TabInfo[] {
    if (!picked) return tabs;
    if (pick >= picked.seq || !tabs.some((t) => t.key === picked!.key)) {
      picked = undefined;
      return tabs;
    }
    const key = picked.key;
    return tabs.map((t) => (t.shown === (t.key === key) ? t : { ...t, shown: t.key === key }));
  }
  /** The tabs as the host sent them, to draw them again when the session on screen changes. */
  let lastTabs: TabInfo[] | undefined;
  function renderTabs(tabs: TabInfo[]) {
    lastTabs = tabs;
    const strip = $("tb-tabs");
    // Redraw only on a change: a redraw between mousedown and click would lose the click.
    const json = JSON.stringify(tabs);
    if (json === lastTabsJson && !pendingTabs) return;
    // Do not take the rename box away while the user types; draw the tabs when the rename ends.
    if (strip.querySelector(".topbar-rename")) {
      pendingTabs = tabs;
      return;
    }
    pendingTabs = undefined;
    lastTabsJson = json;
    strip.replaceChildren();
    // The title needs a tab. The host sends a placeholder for a new session; this is a fallback.
    // No shown tab: the tab of the session on screen (a preview) is the shown one, else a placeholder.
    if (!tabs.some((t) => t.shown)) {
      const i = state.sessionFile ? tabs.findIndex((t) => t.key === state.sessionFile) : -1;
      tabs = i >= 0 ? tabs.map((t, j) => (j === i ? { ...t, shown: true } : t)) : [...tabs, { key: "", title: "", shown: true, busy: false, unread: false }];
    }
    for (const t of tabs) {
      const tab = el("div", `tab${t.shown ? " active" : ""}${t.busy ? " busy" : ""}${t.unread ? " unread" : ""}`);
      tab.dataset.key = t.key;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(t.shown));
      if (t.shown) {
        // The webview does not show this session yet (the host switched to it): show its title from the host until it does.
        if (t.key && t.key !== state.sessionFile && t.title) {
          titleEl.textContent = t.title;
          titleEl.classList.remove("placeholder");
        } else if (t.key && t.key === state.sessionFile) {
          // An earlier draw put another tab's title here: show this session's own title again.
          updateTitle();
        }
        tab.append(titleEl);
      } else {
        const label = el("span", "tab-label", escapeHtml(t.title));
        tab.title = t.busy ? `${t.title}\nWorking…` : t.unread ? `${t.title}\nFinished in the background` : t.title;
        tab.append(label);
      }
      // While the session works, the π spinner sits where the close button is; hover shows the button.
      const mark = el("span", "tab-mark", t.busy ? SPINNER : t.unread ? "●" : "");
      const close = el("button", "tab-close", I.close);
      close.title = "Close Tab";
      close.setAttribute("aria-label", "Close tab");
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        // Closing the shown tab: show the neighbour now, with its kept transcript if there is one.
        // A tab that works asks first on the host, so it stays until the host sends the tabs.
        if (t.shown && !t.busy && lastTabs) {
          const rest = lastTabs.filter((x) => x.key !== t.key);
          const i = Math.min(lastTabs.findIndex((x) => x.key === t.key), rest.length - 1);
          const next = rest[i];
          if (next) {
            if (!showKept(next.key)) frame.classList.add("switching");
            setTabsNow(rest.map((x) => ({ ...x, shown: x.key === next.key })));
          }
        }
        post({ type: "tabClose", key: t.key });
      });
      // Also the tab of a new session that is still loading: closing it stops the load.
      tab.append(mark, close);
      tab.addEventListener("click", () => {
        if (t.shown || !t.key) return;
        // Show the switch at once; the host sends the session and the tabs when it is loaded. The tabs move
        // first: the title element goes to the clicked tab (with its title), and the tab you leave keeps its
        // own title, before the kept transcript of the clicked tab changes the title.
        if (lastTabs) setTabsNow(lastTabs.map((x) => (x.shown ? { ...x, shown: false, title: titleEl.textContent || x.title } : x.key === t.key ? { ...x, shown: true } : x)));
        if (!showKept(t.key)) frame.classList.add("switching");
        picked = { key: t.key, seq: ++pickSeq };
        post({ type: "tabPick", key: t.key, seq: picked.seq });
      });
      // Middle click closes, like editor tabs.
      tab.addEventListener("auxclick", (e) => e.button === 1 && post({ type: "tabClose", key: t.key }));
      strip.append(tab);
    }
    for (const t of peerTabs) strip.append(peerTab(t, "ACP"));
    strip.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /** Show the split button while there is room for another tile, and "Close Tile" while there are two or more. */
  function setTileCount(n: number) {
    $("tb-split").classList.toggle("hidden", !opts.tiles || n >= MAX_TILES);
    $("tb-menu").querySelector("[data-action=closeTile]")!.classList.toggle("hidden", !opts.tiles || n < 2);
  }

  /**
   * Edit the session name in place in the sidebar header. Enter or blur saves, Esc cancels.
   * The title changes when pi reports `session_info_changed`, so a failed rename leaves it as it was.
   */
  function renameInline() {
    if (titleEl.classList.contains("hidden")) return;
    const old = state.sessionName || (ACP ? peerTabs.find((t) => t.key === peerActive)?.title : lastTitle) || "";
    // The session that the box is for: a click on another tab ends the rename after the webview shows that tab.
    const file = state.sessionFile;
    const box = el("input", "topbar-rename");
    box.value = old;
    box.placeholder = "Session name";
    box.setAttribute("aria-label", "Session name");
    titleEl.classList.add("hidden");
    titleEl.before(box);
    box.focus();
    box.select();
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      const name = box.value.trim();
      box.remove();
      titleEl.classList.remove("hidden");
      if (ACP && opts.backend) renderPeerTabs();
      else if (pendingTabs) renderTabs(pendingTabs);
      // Only a name that you changed: a box that closes as it was (a click elsewhere) does not name the session.
      if (save && name && name !== old) post({ type: "rename", file, name });
    };
    box.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    box.addEventListener("blur", () => finish(true));
  }

  // ------------------------------------------------------------------ composer

  /** Live markdown styling: re-render the backdrop copy of the input and keep it scrolled in sync. */
  const inputHl = $("input-hl");
  function syncHighlight() {
    inputHl.innerHTML = highlightMarkdown(input.value);
    inputHl.scrollTop = input.scrollTop;
  }
  input.addEventListener("scroll", () => (inputHl.scrollTop = input.scrollTop));

  /**
   * Grow the input with its text, up to its max-height. With CSS `field-sizing: content` the browser does
   * this itself. The fallback measures scrollHeight, which forces a layout of the whole page on each key.
   */
  const FIELD_SIZING = CSS.supports("field-sizing", "content");
  function resizeInput() {
    if (!FIELD_SIZING) {
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 300) + "px";
    }
    syncHighlight();
    updateSendButton();
  }
  /** Last state of the send button, so a key press that does not change it does not touch the DOM. */
  let sendBtnState = "";
  function updateSendButton() {
    const hasText = !!input.value.trim() || attachments.length > 0;
    const stop = running && (ACP || !hasText);
    const retry = !running && !hasText && lastRole === "assistant" && !READONLY && !ACP;
    const disabled = !stop && !retry && (!hasText || (ACP && (!acpIdle() || acpImageBytesPending > 0)));
    const key = `${stop}|${running}|${hasText}|${retry}|${disabled}`;
    if (key === sendBtnState) return;
    sendBtnState = key;
    sendBtn.innerHTML = stop ? I.stop : retry ? I.retry : I.send;
    sendBtn.classList.toggle("stop", stop);
    sendBtn.classList.toggle("retry", retry);
    sendBtn.title = stop ? "Stop (Esc)" : retry ? "Continue" : running ? "Queue message (Enter)" : "Send (Enter)";
    sendBtn.toggleAttribute("disabled", disabled);
  }

  function renderAttachments() {
    const a = $("attachments");
    a.classList.toggle("hidden", !attachments.length);
    a.innerHTML = "";
    attachments.forEach((at, i) => {
      const chip = el("div", "attachment");
      if (at.kind === "image") {
        const img = el("img");
        img.src = `data:${at.image.mimeType};base64,${at.image.data}`;
        chip.appendChild(img);
      } else {
        chip.innerHTML = `<span class="attachment-icon">${FILE_ICON}</span>`;
        chip.title = at.ref;
      }
      const name = el("span");
      name.textContent = at.name;
      chip.appendChild(name);
      const x = el("button", "icon-btn", I.close);
      x.addEventListener("click", () => {
        attachments.splice(i, 1);
        renderAttachments();
      });
      chip.appendChild(x);
      a.appendChild(chip);
    });
    updateSendButton();
  }

  function submit(mode?: "steer" | "followUp") {
    const text = input.value;
    const trimmed = text.trim();
    if (ACP) {
      if (!acpIdle() || acpImageBytesPending) return;
      const images = acpComposer.images ? attachments.flatMap((a) => a.kind === "image" ? [a.image] : []) : [];
      if (!trimmed && !images.length) return;
      // The host generates a title outside the prompt run, so it does not settle the run.
      acpSending = trimmed !== "/title" || images.length > 0;
      hidePopup();
      post({ type: "prompt", text, images });
      clearInput();
      updateAcpControls();
      updateStats();
      stick = true;
      return;
    }
    if (!trimmed && !attachments.length) {
      if (running) post({ type: "abort" });
      return;
    }
    hidePopup();

    // Shell escape: !cmd (in context) / !!cmd (excluded from context)
    if (trimmed.startsWith("!") && !attachments.length) {
      const exclude = trimmed.startsWith("!!");
      const command = trimmed.slice(exclude ? 2 : 1).trim();
      if (command) post({ type: "bash", command, exclude });
      clearInput();
      return;
    }

    // Builtin slash commands (unless an extension/prompt/skill shadows them)
    const m = trimmed.match(/^\/(\S+)\s*([\s\S]*)$/);
    if (m && !attachments.length && activeHooks().some((i) => i.interceptCommand?.(m[1], m[2]))) {
      clearInput();
      return;
    }
    if (m && !attachments.length) {
      const builtin = BUILTINS.find((b) => b.name === m[1]);
      const shadowed = commands.some((c) => c.name === m[1]);
      if (builtin && !shadowed) {
        post({ type: "builtin", name: m[1], arg: m[2].trim() });
        clearInput();
        return;
      }
    }

    const refs = attachments.flatMap((a) => (a.kind === "file" ? [/\s/.test(a.ref) ? `@"${a.ref}"` : `@${a.ref}`] : []));
    const images = attachments.flatMap((a) => (a.kind === "image" ? [a.image] : []));
    const full = refs.length ? (trimmed ? `${text.trimEnd()}\n\n` : "") + refs.join(" ") : text;
    post({ type: "prompt", text: full, images, mode });
    clearInput();
    stick = true;
  }
  function clearInput() {
    input.value = "";
    attachments = [];
    if (ACP) $("acp-attachment-status").textContent = "";
    renderAttachments();
    resizeInput();
  }

  // ------------------------------------------------------------------ autocomplete

  interface PopupItem { label: string; detail?: string; tag?: string; icon?: string; apply: () => void }
  let popupItems: PopupItem[] = [];
  let popupSel = 0;
  let fileReq = 0;
  let fileToken: { start: number; end: number } | undefined;

  /** Pending "hide on blur" timer; cancelled when the popup is (re)opened or the input refocuses. */
  let blurHideTimer: number | undefined;
  function cancelBlurHide() {
    clearTimeout(blurHideTimer);
    blurHideTimer = undefined;
  }

  function showPopup(items: PopupItem[]) {
    cancelBlurHide();
    popupItems = items;
    popupSel = 0;
    if (!items.length) return hidePopup();
    popup.classList.remove("hidden");
    renderPopup();
  }
  function renderPopup() {
    popup.innerHTML = "";
    popupItems.forEach((it, i) => {
      const row = el("div", `popup-item${i === popupSel ? " active" : ""}`);
      row.innerHTML = `${it.icon ? `<span class="popup-icon">${it.icon}</span>` : ""}<span class="popup-label">${escapeHtml(it.label)}</span>${it.detail ? `<span class="popup-detail">${escapeHtml(it.detail)}</span>` : ""}${it.tag ? `<span class="popup-tag">${escapeHtml(it.tag)}</span>` : ""}`;
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        it.apply();
      });
      popup.appendChild(row);
    });
    (popup.children[popupSel] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  }
  function hidePopup() {
    popup.classList.add("hidden");
    popupItems = [];
    fileToken = undefined;
  }

  function showCommandCompletions(query: string) {
    const q = query.toLowerCase();
    const all = ACP ? (acpReady ? acpCommands : [])
      : [...commands.filter((c) => !BUILTINS.some((b) => b.name === c.name)), ...BUILTINS, ...commands.filter((c) => BUILTINS.some((b) => b.name === c.name))];
    const seen = new Set<string>();
    const list = all
      .filter((c) => (seen.has(c.name) ? false : (seen.add(c.name), true)))
      .filter((c) => c.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
      .slice(0, 50);
    showPopup(
      list.map((c) => ({
        label: `/${c.name}`,
        detail: c.description,
        tag: c.source === "builtin" ? "" : c.source,
        apply: () => {
          input.value = `/${c.name} `;
          hidePopup();
          resizeInput();
          input.focus();
        },
      })),
    );
  }

  function updateAutocomplete() {
    const v = input.value;
    const pos = input.selectionStart ?? v.length;
    // Slash commands: only at start, before the first space.
    const slash = v.match(/^\/(\S*)$/);
    if (slash && pos <= v.length) {
      showCommandCompletions(slash[1]);
      return;
    }
    if (ACP) return hidePopup();
    // @file mentions
    const before = v.slice(0, pos);
    const at = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (at) {
      fileToken = { start: pos - at[1].length - 1, end: pos };
      post({ type: "searchFiles", query: at[1], requestId: ++fileReq });
      return;
    }
    hidePopup();
  }

  interface PathItem { label: string; insert: string; detail?: string; dir: boolean }

  const FOLDER_ICON = `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M1.5 3h4.3l1.5 1.5h7.2v8.5h-13V3zm1 1v8h11V5.5H6.9L5.4 4H2.5z"/></svg>`;
  const FILE_ICON = `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M3.5 1.5h6l3 3v10h-9v-13zm1 1v11h7V5H9V2.5H4.5z"/></svg>`;

  /**
   * Show @-mention completions. Picking a folder inserts "@folder/" and immediately
   * lists its contents (drill down, like shell completion); picking a file inserts
   * "@path " and closes the list. Paths with spaces are quoted.
   */
  function onFileResults(requestId: number, items: PathItem[]) {
    if (requestId !== fileReq || !fileToken) return;
    const tok = fileToken;
    showPopup(
      (items ?? []).map((it) => ({
        label: it.label,
        detail: it.detail,
        icon: it.dir ? FOLDER_ICON : FILE_ICON,
        apply: () => {
          const text = it.dir ? `@${it.insert}` : it.insert.includes(" ") ? `@"${it.insert}" ` : `@${it.insert} `;
          input.value = input.value.slice(0, tok.start) + text + input.value.slice(tok.end);
          const p = tok.start + text.length;
          input.setSelectionRange(p, p);
          resizeInput();
          input.focus();
          if (it.dir) updateAutocomplete(); // drill into the folder
          else hidePopup();
        },
      })),
    );
    fileToken = tok;
  }

  input.addEventListener("input", () => {
    resizeInput();
    updateAutocomplete();
  });
  input.addEventListener("keydown", (e) => {
    if (!popup.classList.contains("hidden") && popupItems.length) {
      if (e.key === "ArrowDown") { popupSel = (popupSel + 1) % popupItems.length; renderPopup(); e.preventDefault(); return; }
      if (e.key === "ArrowUp") { popupSel = (popupSel - 1 + popupItems.length) % popupItems.length; renderPopup(); e.preventDefault(); return; }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        const it = popupItems[popupSel];
        // Send a typed /title even if the host did not advertise it.
        const text = input.value.trim();
        if (e.key === "Enter" && (it.label === text || (ACP && text === "/title"))) { hidePopup(); }
        else { e.preventDefault(); it.apply(); return; }
      }
      if (e.key === "Escape") { hidePopup(); e.preventDefault(); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit(e.altKey ? "followUp" : "steer");
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!closeOverlay() && running) post({ type: "abort" });
    }
  });
  input.addEventListener("blur", () => {
    cancelBlurHide();
    blurHideTimer = window.setTimeout(hidePopup, 150);
  });
  input.addEventListener("focus", cancelBlurHide);
  input.addEventListener("paste", (e) => {
    if (ACP && (!acpReady || !acpComposer.images)) return;
    const items = e.clipboardData?.items ?? [];
    if (ACP) $("acp-attachment-status").textContent = "";
    for (const it of items) {
      if (it.kind === "file" && (!ACP || it.type.startsWith("image/"))) {
        e.preventDefault();
        const f = it.getAsFile();
        if (f) readAttachment(f);
      }
    }
  });
  const composer = $("composer");
  composer.addEventListener("dragover", (e) => {
    if (ACP) {
      const transfer = e.dataTransfer;
      if (!transfer || !transfer.types.some((type) => type === "Files" || type === "text/uri-list")) return;
      e.preventDefault();
      const acceptsImage = acpReady && acpComposer.images
        && [...transfer.items].some((it) => it.kind === "file" && (!it.type || ACP_IMAGE_TYPES.has(it.type)));
      if (!acceptsImage) transfer.dropEffect = "none";
      composer.classList.toggle("drag", acceptsImage);
      return;
    }
    e.preventDefault();
    composer.classList.add("drag");
  });
  composer.addEventListener("dragleave", () => composer.classList.remove("drag"));
  composer.addEventListener("drop", (e) => {
    composer.classList.remove("drag");
    const files = e.dataTransfer?.files;
    if (ACP) {
      if (files?.length || e.dataTransfer?.types.includes("text/uri-list")) e.preventDefault();
      if (!files?.length || !acpReady || !acpComposer.images) return;
      $("acp-attachment-status").textContent = "";
      for (const f of files) readAttachment(f);
      return;
    }
    if (files?.length) {
      e.preventDefault();
      for (const f of files) readAttachment(f);
      return;
    }
    const uri = e.dataTransfer?.getData("text/uri-list") || e.dataTransfer?.getData("text/plain");
    if (uri) {
      e.preventDefault();
      const refs = uri.split(/\r?\n/).filter(Boolean).map((u) => "@" + decodeURIComponent(u.replace(/^file:\/\//, "")).replace((state.cwd ?? "") + "/", ""));
      insertText(refs.join(" ") + " ");
    }
  });
  /** Count decoded bytes without decoding the data a second time. */
  function imageBytes(data: string) {
    return data.length * 3 / 4 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  }

  function acpImageFits(mimeType: string, bytes: number) {
    if (!acpReady || !acpComposer.images) return false;
    const total = attachments.reduce((sum, a) => sum + (a.kind === "image" ? imageBytes(a.image.data) : 0), acpImageBytesPending);
    const mib = 1024 * 1024;
    const error = !ACP_IMAGE_TYPES.has(mimeType) ? "Attach a PNG, JPEG, GIF, or WebP image."
      : bytes <= 0 ? "Cannot attach an empty image."
        : bytes > MAX_IMAGE_BYTES ? `An image cannot exceed ${MAX_IMAGE_BYTES / mib} MiB.`
          : total + bytes > MAX_IMAGE_TOTAL ? `Images cannot exceed ${MAX_IMAGE_TOTAL / mib} MiB per prompt.` : "";
    if (error) $("acp-attachment-status").textContent = error;
    return !error;
  }

  function addAcpImage(image: AcpImage, name: string) {
    if (image?.type !== "image" || typeof image.data !== "string" || !acpImageFits(image.mimeType, imageBytes(image.data))) return;
    attachments.push({ kind: "image", image, name });
    renderAttachments();
  }

  /** Only Pi saves non-image files to the host so it can read them as paths. */
  function readAttachment(f: File) {
    const r = new FileReader();
    if (ACP) {
      if (!acpImageFits(f.type, f.size)) return;
      // Reserve space before reading so a batch cannot exceed the prompt limit.
      acpImageBytesPending += f.size;
      updateSendButton();
      const draft = attachments;
      r.onloadend = () => {
        acpImageBytesPending -= f.size;
        if (draft === attachments && acpReady && acpComposer.images) {
          const data = String(r.result ?? "").split(",")[1];
          if (data) addAcpImage({ type: "image", data, mimeType: f.type }, f.name || "pasted image");
          else $("acp-attachment-status").textContent = "Could not read the image.";
        }
        updateSendButton();
      };
      r.readAsDataURL(f);
      return;
    }
    r.onload = () => {
      const data = String(r.result).split(",")[1] ?? "";
      if (IMAGE_TYPES.includes(f.type)) {
        attachments.push({ kind: "image", image: { type: "image", data, mimeType: f.type }, name: f.name || "pasted image" });
        renderAttachments();
      } else post({ type: "saveAttachment", name: f.name || "pasted file", data });
    };
    r.readAsDataURL(f);
  }
  function insertText(text: string, replace = false) {
    if (replace) input.value = text;
    else {
      const s = input.selectionStart ?? input.value.length;
      const pre = input.value.slice(0, s);
      const sep = pre && !/\s$/.test(pre) ? " " : "";
      input.value = pre + sep + text + input.value.slice(input.selectionEnd ?? s);
    }
    resizeInput();
    input.focus();
  }

  sendBtn.addEventListener("click", () => {
    if (sendBtn.classList.contains("stop")) post({ type: "abort" });
    else if (sendBtn.classList.contains("retry")) {
      post({ type: "continue" });
      stick = true;
    } else submit("steer");
  });
  $("btn-model").addEventListener("click", (e) => {
    e.stopPropagation();
    if (ACP) {
      if (picker.open || (acpIdle() && acpComposer.config)) picker.toggle();
      return;
    }
    picker.toggle();
  });
  $("btn-attach").addEventListener("click", () => {
    if (ACP) {
      if (!acpReady || !acpComposer.images) return;
      $("acp-attachment-status").textContent = "";
    }
    post({ type: "pickAttachments" });
  });

  // ------------------------------------------------------------------ image preview

  /** Images that open enlarged on click: user and tool images, composer attachments, markdown images. */
  const PREVIEWABLE = ".user-images img, img.tool-image, .attachment img, .queued-images img, .md img";
  let lightbox: HTMLElement | null = null;

  function openLightbox(src: string, alt: string) {
    closeLightbox();
    const box = el("div", "lightbox");
    box.tabIndex = -1;
    const img = el("img") as HTMLImageElement;
    img.src = src;
    img.alt = alt;
    const x = el("button", "icon-btn lightbox-close", I.close);
    x.title = "Close (Esc)";
    box.append(img, x);
    // A click anywhere closes, so the preview never traps the user.
    box.addEventListener("click", () => closeLightbox());
    document.body.appendChild(box);
    lightbox = box;
    box.focus();
  }

  /** Returns true if a preview was open. */
  function closeLightbox(): boolean {
    if (!lightbox) return false;
    lightbox.remove();
    lightbox = null;
    return true;
  }

  on(frame, "click", (e) => {
    const t = e.target as HTMLElement | null;
    if (!(t instanceof HTMLImageElement) || !t.src || !t.matches(PREVIEWABLE) || t.closest(".lightbox")) return;
    e.preventDefault();
    e.stopPropagation();
    openLightbox(t.src, t.alt || "");
  }, true);
  // Composer toolbar buttons must not steal focus from the input: a blur would schedule
  // hiding the "/" popup right after the click opened it (it then flashed and vanished).
  for (const b of frame.querySelectorAll<HTMLElement>(".composer .toolbar button")) {
    if (!b.closest(".backend-menu")) b.addEventListener("mousedown", (e) => e.preventDefault());
  }
  $("btn-slash").addEventListener("click", () => {
    if (ACP) {
      if (!acpReady || !acpCommands.length) return;
      input.focus();
      showCommandCompletions("");
      return;
    }
    // Always opens (or keeps open) the command list; Esc or clicking elsewhere closes it.
    if (!input.value.startsWith("/")) input.value = "/" + input.value;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    updateAutocomplete();
  });
  /**
   * Closes the topmost open menu or navigator. Returns true if one was open, so Esc acts on it
   * and does not abort the run (focus can leave a menu's search field, e.g. after a click on a row).
   */
  function closeOverlay(): boolean {
    if (closeLightbox()) return true;
    if (closeBackendMenu(true)) return true;
    if (find.open) { find.hide(); return true; }
    if (treeMenu.open) { treeMenu.escape(); return true; }
    if (listMenu.open) { listMenu.hide(); return true; }
    if (picker.open) { picker.hide(); return true; }
    const more = $("tb-menu");
    if (more && !more.classList.contains("hidden")) { more.classList.add("hidden"); $("tb-more").focus(); return true; }
    if (!popup.classList.contains("hidden")) { hidePopup(); return true; }
    return false;
  }
  on(document, "keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !isFocusedChat()) return;
    if ($("dialogs").childElementCount) return;
    if (closeOverlay()) { e.preventDefault(); return; }
    if (running && document.activeElement !== input) post({ type: "abort" });
  });

  // ------------------------------------------------------------------ model picker

  interface ModelInfo { provider: string; id: string; name: string; reasoning: boolean; contextWindow?: number; images?: boolean; detail?: string }

  // ------------------------------------------------------------------ effort slider

  let thinkingLevels: string[] = ["off"];

  /**
   * Stepped effort slider shown in the model menu's footer. The DOM is built once
   * and updated in place (never re-created while it is being dragged), and uses
   * pointer capture on a padded hit area so clicks near the track register.
   */
  class EffortSlider {
    private label: HTMLElement;
    private hit: HTMLElement;
    private track: HTMLElement;
    private dots: HTMLElement;
    private levels: string[] = [];
    private labels?: Map<string, string>;
    private current = "off";
    private idx = 0;
    private dragging = false;

    constructor(private root: HTMLElement, private onCommit: (level: string) => void) {
      root.innerHTML = `
        <div class="mp-effort-label">Effort <span class="dim"></span></div>
        <div class="slider-hit" tabindex="0" role="slider" aria-label="Effort" title="Click or drag · ←/→">
          <div class="slider"><div class="slider-fill"></div><div class="slider-dots"></div><div class="slider-knob"></div></div>
        </div>`;
      this.label = root.querySelector(".mp-effort-label .dim")!;
      this.hit = root.querySelector(".slider-hit")!;
      this.track = root.querySelector(".slider")!;
      this.dots = root.querySelector(".slider-dots")!;

      this.hit.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        this.hit.focus();
        try { this.hit.setPointerCapture(e.pointerId); } catch {}
        this.dragging = true;
        this.root.classList.add("dragging");
        this.moveTo(e.clientX);
      });
      this.hit.addEventListener("pointermove", (e) => {
        if (this.dragging) this.moveTo(e.clientX);
      });
      const end = (e: PointerEvent) => {
        if (!this.dragging) return;
        this.dragging = false;
        this.root.classList.remove("dragging");
        try { this.hit.releasePointerCapture(e.pointerId); } catch {}
        this.commit();
      };
      this.hit.addEventListener("pointerup", end);
      this.hit.addEventListener("pointercancel", end);
      this.hit.addEventListener("keydown", (e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") { this.step(-1); e.preventDefault(); e.stopPropagation(); }
        else if (e.key === "ArrowRight" || e.key === "ArrowUp") { this.step(1); e.preventDefault(); e.stopPropagation(); }
      });
    }

    /** Sync with the current model's levels and state (ignored mid-drag). */
    update(levels: string[], current: string, visible: boolean, labels?: Map<string, string>) {
      this.root.classList.toggle("hidden", !visible);
      this.current = current;
      this.labels = labels;
      if (this.dragging) return;
      if (levels.join() !== this.levels.join()) {
        this.levels = [...levels];
        this.dots.innerHTML = levels.map((_, i) => `<i style="--p:${levels.length > 1 ? i / (levels.length - 1) : 0}"></i>`).join("");
      }
      this.show(Math.max(0, levels.indexOf(current)));
    }

    step(d: number) {
      if (this.levels.length < 2) return;
      this.show(Math.min(this.levels.length - 1, Math.max(0, this.idx + d)));
      this.commit();
    }

    private moveTo(clientX: number) {
      const r = this.track.getBoundingClientRect();
      const inset = 8; // knob radius: first/last stops sit inside the track ends
      const f = Math.min(1, Math.max(0, (clientX - r.left - inset) / Math.max(1, r.width - inset * 2)));
      this.show(Math.round(f * (this.levels.length - 1)));
    }

    private show(i: number) {
      this.idx = i;
      const p = this.levels.length > 1 ? i / (this.levels.length - 1) : 0;
      this.track.style.setProperty("--p", String(p));
      this.dots.querySelectorAll("i").forEach((d, j) => d.classList.toggle("on", j <= i));
      const level = this.levels[i] ?? "off";
      const label = this.labels?.get(level) ?? levelLabel(level);
      this.label.textContent = `(${label})`;
      this.hit.setAttribute("aria-valuemin", "0");
      this.hit.setAttribute("aria-valuemax", String(Math.max(0, this.levels.length - 1)));
      this.hit.setAttribute("aria-valuenow", String(i));
      this.hit.setAttribute("aria-valuetext", label);
    }

    private commit() {
      const level = this.levels[this.idx];
      if (level && level !== this.current) this.onCommit(level);
    }
  }

  class ModelPicker {
    open = false;
    private root = $("model-picker");
    private models: ModelInfo[] = [];
    private recent: string[] = [];
    private enabled?: string[];
    private scopeSource?: string;
    private unmatched: string[] = [];
    private showAll = false;
    private query = "";
    private sel = 0;
    private flat: ModelInfo[] = [];
    private search!: HTMLInputElement;
    private list!: HTMLElement;
    private loaded = false;
    private effort!: EffortSlider;
    private acpChoices: AcpConfigChoice[] = [];
    private acpChoice?: AcpConfigChoice;
    private acpTabSignature = "";

    constructor() {
      this.root.innerHTML = `
        <div class="mp-config-tabs hidden" role="group" aria-label="Agent settings"></div>
        <input class="mp-search" placeholder="Select a model" spellcheck="false" aria-label="Search models">
        <div class="mp-list" tabindex="-1"></div>
        <div class="mp-scope"></div>
        <div class="mp-effort"></div>`;
      this.search = this.root.querySelector(".mp-search")!;
      this.list = this.root.querySelector(".mp-list")!;
      this.effort = new EffortSlider(this.root.querySelector(".mp-effort")!, (level) => {
        if (ACP) {
          const effort = this.acpEffort;
          if (effort && acpIdle() && acpComposer.config) post({ type: "acpSetConfig", id: effort.id, value: level });
          else this.renderEffort();
          return;
        }
        state.thinkingLevel = level; // optimistic; host confirms via state
        updateModel();
        post({ type: "setThinking", level });
      });
      this.search.addEventListener("input", () => {
        this.query = this.search.value;
        this.sel = 0;
        this.renderList();
      });
      this.search.addEventListener("keydown", (e) => this.onKey(e));
      this.root.addEventListener("mousedown", (e) => e.stopPropagation());
      on(document, "mousedown", (e) => {
        if (this.open && !$("btn-model").contains(e.target as Node)) this.hide(false);
      });
    }

    setData(models: ModelInfo[], levels: string[], recent: string[], enabled?: string[], scopeSource?: string, unmatched?: string[]) {
      this.enabled = enabled;
      this.scopeSource = scopeSource;
      this.unmatched = unmatched ?? [];
      this.models = models ?? [];
      thinkingLevels = levels?.length ? levels : ["off"];
      this.recent = recent ?? [];
      this.loaded = true;
      if (this.open) this.render();
    }

    private get acpEffort() {
      return this.acpChoices.find((c) => c.category === "thought_level" || /^(effort|effortLevel|thought_level)$/i.test(c.id));
    }

    private get acpTabs() {
      const rank = (c: AcpConfigChoice) => c.category === "model" || c.id === "model" ? 0 : c.category === "mode" || c.id === "mode" ? 1 : 2;
      return this.acpChoices.filter((c) => c !== this.acpEffort && c.options.length > 1).sort((a, b) => rank(a) - rank(b));
    }

    setAcpData(choices: AcpConfigChoice[]) {
      const selectedId = this.acpChoice?.id;
      this.acpChoices = choices;
      const tabs = this.acpTabs;
      this.selectAcpChoice(tabs.find((c) => c.id === selectedId) ?? tabs[0], false);
      this.loaded = true;
      if (this.open && acpComposer.config) this.render();
    }

    private selectAcpChoice(choice?: AcpConfigChoice, resetSearch = true) {
      this.acpChoice = choice;
      const name = choice?.name ?? "model";
      this.search.placeholder = `Select ${name.toLowerCase()}`;
      this.search.setAttribute("aria-label", `Search ${name.toLowerCase()} options`);
      this.models = choice?.options.map((o) => ({ provider: name, id: o.value, name: o.label, reasoning: false, detail: o.description })) ?? [];
      if (!resetSearch) return;
      this.search.value = this.query = "";
      this.sel = -1;
      this.render();
      this.search.focus();
    }

    toggle() {
      this.open ? this.hide() : this.show("");
    }

    show(query: string, focusEffort = false) {
      if (ACP && (!acpIdle() || !acpComposer.config)) return;
      hidePopup();
      closeBackendMenu();
      if (ACP) this.selectAcpChoice(this.acpTabs[0], false);
      this.open = true;
      this.query = query;
      this.search.value = query;
      this.sel = -1; // select the current model on first render
      this.showAll = false;
      this.root.classList.remove("hidden");
      $("btn-model").classList.add("active");
      if (!this.loaded) this.list.innerHTML = `<div class="mp-empty">Loading models…</div>`;
      if (!ACP) post({ type: "getModels" });
      this.render();
      if (focusEffort && (!ACP || (this.acpEffort?.options.length ?? 0) > 1)) this.focusEffort();
      else this.search.focus();
    }

    hide(focusInput = true) {
      if (!this.open) return;
      this.open = false;
      this.root.classList.add("hidden");
      $("btn-model").classList.remove("active");
      if (focusInput) input.focus();
    }

    render() {
      if (ACP) this.renderAcpTabs();
      this.renderList();
      this.renderEffort();
    }

    private isCurrent(m: ModelInfo) {
      if (ACP) return this.acpChoice?.value === m.id;
      return state.model && state.model.id === m.id && state.model.provider === m.provider;
    }

    private matches(m: ModelInfo, q: string) {
      if (!q) return true;
      const hay = `${m.name} ${m.id} ${m.provider}`.toLowerCase();
      return q.toLowerCase().split(/\s+/).every((t) => hay.includes(t));
    }

    private renderEffort() {
      if (ACP) {
        const effort = this.acpEffort;
        this.effort.update(effort?.options.map((o) => o.value) ?? [], effort?.value ?? "", (effort?.options.length ?? 0) > 1,
          new Map(effort?.options.map((o) => [o.value, o.label])));
        return;
      }
      const visible = !!state.model?.reasoning && thinkingLevels.length > 1;
      this.effort.update(thinkingLevels, state.thinkingLevel ?? "off", visible);
    }

    private ctx(m: ModelInfo) {
      if (!m.contextWindow) return "";
      return m.contextWindow >= 1_000_000 ? `${+(m.contextWindow / 1_000_000).toFixed(1)}M context` : `${Math.round(m.contextWindow / 1000)}k context`;
    }

    /** One muted line: context · price · capabilities. Full id/provider is in the tooltip. */
    private detail(m: ModelInfo) {
      if (ACP) return m.detail ?? "";
      return [this.ctx(m), m.reasoning ? "reasoning" : "", m.images ? "images" : ""].filter(Boolean).join(" · ");
    }

    /** Everything else goes into the tooltip. */
    private tooltip(m: ModelInfo) {
      if (ACP) return m.name === m.id ? m.name : `${m.name} (${m.id})`;
      const lines = [`${m.provider}/${m.id}`];
      if (m.contextWindow) lines.push(this.ctx(m));
      if (m.reasoning) lines.push("Supports reasoning");
      return lines.join("\n");
    }

    private renderList() {
      if (!this.loaded) return;
      const q = this.query.trim();
      const key = (m: ModelInfo) => `${m.provider}/${m.id}`;
      const byKey = new Map(this.models.map((m) => [key(m), m]));
      const sections: { title?: string; items: ModelInfo[] }[] = [];
      const multiProvider = new Set(this.models.map((m) => m.provider)).size > 1;
      const enabled = this.enabled?.map((k) => byKey.get(k)).filter((m): m is ModelInfo => !!m);
      const scoped = !!enabled?.length && !this.showAll;
      const cur = this.models.find((m) => this.isCurrent(m));

      const grouped = (items: ModelInfo[], fallbackTitle?: string) => {
        if (multiProvider) {
          const groups = new Map<string, ModelInfo[]>();
          for (const m of items) groups.set(m.provider, [...(groups.get(m.provider) ?? []), m]);
          for (const [p, list] of groups) sections.push({ title: p, items: list });
        } else sections.push({ title: fallbackTitle ?? items[0]?.provider, items });
      };

      if (scoped) {
        // enabledModels configured: show exactly that list (in pattern order).
        if (!q) {
          if (cur && !enabled!.some((m) => key(m) === key(cur))) sections.push({ title: "Current", items: [cur] });
          sections.push({ title: "Enabled models", items: enabled! });
        } else {
          const hits = enabled!.filter((m) => this.matches(m, q));
          if (hits.length) sections.push({ title: "Enabled models", items: hits });
          const enabledKeys = new Set(enabled!.map(key));
          const others = this.models.filter((m) => !enabledKeys.has(key(m)) && this.matches(m, q));
          if (others.length) sections.push({ title: "Other models", items: others });
        }
      } else {
        if (!q && !ACP) {
          const recent = [cur, ...this.recent.map((k) => byKey.get(k))]
            .filter((m): m is ModelInfo => !!m)
            .filter((m, i, a) => a.findIndex((x) => key(x) === key(m)) === i);
          if (recent.length) sections.push({ title: "Recent", items: recent });
        }
        const all = this.models.filter((m) => this.matches(m, q));
        grouped(all, q ? undefined : all[0]?.provider ?? "All models");
      }
      this.renderScope(enabled);

      this.flat = sections.flatMap((s) => s.items);
      if (this.sel < 0) this.sel = Math.max(0, this.flat.findIndex((m) => this.isCurrent(m)));
      this.sel = Math.min(this.sel, this.flat.length - 1);

      this.list.innerHTML = "";
      if (!this.flat.length) {
        this.list.innerHTML = `<div class="mp-empty">${ACP ? (q ? `No options match “${escapeHtml(q)}”` : "No options to select") : (!this.models.length ? "No models are available. Check your model provider settings and credentials." : q ? `No models match “${escapeHtml(q)}”` : "No models to select")}</div>`;
        return;
      }
      let idx = 0;
      const showHeaders = sections.filter((x) => x.items.length).length > 1;
      for (const s of sections) {
        if (!s.items.length) continue;
        if (s.title && showHeaders) this.list.appendChild(el("div", "mp-section", escapeHtml(s.title)));
        for (const m of s.items) {
          const i = idx++;
          const row = el("div", `mp-item${i === this.sel ? " active" : ""}${this.isCurrent(m) ? " current" : ""}`);
          const detail = this.detail(m);
          row.title = this.tooltip(m);
          row.innerHTML = `<div class="mp-text"><div class="mp-name">${escapeHtml(m.name)}</div>${detail ? `<div class="mp-detail">${escapeHtml(detail)}</div>` : ""}</div>${this.isCurrent(m) ? `<span class="mp-check">✓</span>` : ""}`;
          row.addEventListener("mousemove", () => {
            if (this.sel === i) return;
            this.sel = i;
            this.list.querySelectorAll(".mp-item").forEach((r, j) => r.classList.toggle("active", j === i));
          });
          row.addEventListener("click", () => this.choose(m));
          this.list.appendChild(row);
        }
      }
      this.scrollToSel();
    }

    private renderAcpTabs() {
      const row = this.root.querySelector<HTMLElement>(".mp-config-tabs")!;
      const tabs = this.acpTabs;
      const visible = tabs.length > 1;
      row.classList.toggle("hidden", !visible);
      this.root.classList.toggle("has-config-tabs", visible);
      const signature = JSON.stringify(tabs.map(({ id, name }) => [id, name]));
      if (signature !== this.acpTabSignature) {
        this.acpTabSignature = signature;
        row.replaceChildren(...tabs.map(({ id, name }) => {
          const button = el("button");
          button.type = "button";
          button.dataset.configId = id;
          button.textContent = name;
          button.addEventListener("click", () => {
            const choice = this.acpTabs.find((c) => c.id === id);
            if (choice && choice.id !== this.acpChoice?.id) this.selectAcpChoice(choice);
          });
          return button;
        }));
      }
      row.querySelectorAll("button").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.configId === this.acpChoice?.id));
      });
    }

    private renderScope(enabled?: ModelInfo[]) {
      const box = this.root.querySelector(".mp-scope") as HTMLElement;
      if (ACP) {
        box.classList.add("hidden");
        return;
      }
      const src = this.scopeSource ? shortPath(this.scopeSource).replace(/^\/Users\/[^/]+/, "~") : "settings.json";
      const text = enabled?.length && !this.showAll ? `${enabled.length} enabled` : `${this.models.length} models`;
      const tip = enabled?.length ? `enabledModels from ${src}` : `No enabledModels set in ${src}`;
      const warn = this.unmatched.length ? ` <span class="warn" title="Unmatched patterns:\n${escapeHtml(this.unmatched.join("\n"))}">⚠ ${this.unmatched.length}</span>` : "";
      box.innerHTML = `<span class="mp-scope-text" title="${escapeHtml(tip)}">${text}${warn}</span>`;
      if (enabled?.length) {
        const t = el("button", "link", this.showAll ? "Enabled only" : "Show all");
        t.addEventListener("click", () => {
          this.showAll = !this.showAll;
          this.sel = -1;
          this.renderList();
          this.search.focus();
        });
        box.appendChild(t);
      }
      const edit = el("button", "link", "Edit");
      edit.title = "Edit enabledModels in settings.json";
      edit.addEventListener("click", () => {
        post({ type: "editEnabledModels" });
        this.hide();
      });
      box.appendChild(edit);
    }

    private scrollToSel() {
      (this.list.querySelectorAll(".mp-item")[this.sel] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
    }

    private choose(m: ModelInfo) {
      if (ACP) {
        if (this.acpChoice && acpIdle() && acpComposer.config && !this.isCurrent(m)) {
          post({ type: "acpSetConfig", id: this.acpChoice.id, value: m.id });
        }
        this.hide();
        return;
      }
      if (!this.isCurrent(m)) {
        state.model = { ...state.model, ...m }; // optimistic; host sends full state
        post({ type: "setModel", provider: m.provider, id: m.id });
      }
      this.hide();
    }

    private onKey(e: KeyboardEvent) {
      const n = this.flat.length;
      if (e.key === "ArrowDown") { if (n) this.sel = (this.sel + 1) % n; this.renderList(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { if (n) this.sel = (this.sel - 1 + n) % n; this.renderList(); e.preventDefault(); }
      else if (e.key === "Enter") { const m = this.flat[this.sel]; if (m) this.choose(m); e.preventDefault(); }
      else if (e.key === "Escape") { this.hide(); e.preventDefault(); e.stopPropagation(); }
      else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && (!this.search.value || e.altKey)) {
        this.effort.step(e.key === "ArrowLeft" ? -1 : 1);
        e.preventDefault();
      } else if (!ACP && e.key === "Tab") { this.effort.step(e.shiftKey ? -1 : 1); e.preventDefault(); }
    }

    focusEffort() {
      (this.root.querySelector(".slider-hit") as HTMLElement | null)?.focus();
    }
  }
  const picker = new ModelPicker();


  // ------------------------------------------------------------------ dropdown list (sessions, fork)

  interface ListItem {
    id: string;
    label: string;
    /** Session name, if the session has one (the label can be the first message). */
    name?: string;
    meta?: string;
    cols?: string[];
    group?: string;
    search?: string;
    current?: boolean;
    /** Hidden unless "Show archived" is on; rows then offer Unarchive. */
    archived?: boolean;
    /** The session is working right now (spinner instead of the dot). */
    running?: boolean;
    /** Open in a background process; can't be archived. */
    busy?: boolean;
    /** Open in another chat (sidebar or tab); opening it shows that chat. */
    elsewhere?: boolean;
    /** Id of the item this one is nested under (a forked or extension-started session). */
    parent?: string;
    depth?: number;
  }

  const ARCHIVE_ICON = `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M1.5 2h13v3.5h-1V14h-11V5.5h-1V2zm1 1v1.5h11V3h-11zm1 2.5V13h9V5.5h-9zM6 7h4v1H6V7z"/></svg>`;
  const CHEVRON_ICON = `<svg viewBox="0 0 16 16"><path fill="currentColor" d="m6 3.6 4.4 4.4L6 12.4l-.7-.7L9 8 5.3 4.3z"/></svg>`;
  /** Parent with a nested child: marks the count of nested sessions (subagents, forks). */
  const NESTED_ICON = `<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" d="M4.5 4v4.5a2 2 0 0 0 2 2H9"/><rect x="9.5" y="8" width="5" height="5" rx="1" fill="none" stroke="currentColor"/><circle cx="4.5" cy="4" r="1.75" fill="currentColor"/></svg>`;
  const VIEW_ICON = `<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor"/></svg>`;
  const RENAME_ICON = `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M13.2 1.6a1.5 1.5 0 0 1 2.1 2.1L5.6 13.4 2 14.4l1-3.6 9.7-9.7.5.5zM4 11.3l-.5 1.7 1.7-.5 8.4-8.4-1.2-1.2L4 11.3zm9.2-9.2-.7.7 1.2 1.2.7-.7a.5.5 0 0 0 0-.7l-.5-.5a.5.5 0 0 0-.7 0z"/></svg>`;
  const SIDE_ICON = `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M1.5 2h13l.5.5v11l-.5.5h-13l-.5-.5v-11l.5-.5zM2 3v10h5.5V3H2zm6.5 0v10H14V3H8.5z"/></svg>`;
  const UNARCHIVE_ICON = `<svg viewBox="0 0 16 16"><path fill="currentColor" d="M1.5 2h13v3.5h-1V14h-11V5.5h-1V2zm1 1v1.5h11V3h-11zm1 2.5V13h9V5.5h-9zM8 6.3l2.4 2.4-.7.7L8.5 8.2V12h-1V8.2L6.3 9.4l-.7-.7L8 6.3z"/></svg>`;

  /**
   * Header-anchored navigator for sessions (/resume) and /fork. Shares its look with the
   * tree navigator (webview/treeMenu.ts): same box, search field, row metrics and footer.
   * Sessions can be archived: hidden from the list (kept on disk, still resumable by pi).
   * Sessions that came from another one (forks, subagents) are nested under it and collapsed.
   */
  class ListMenu {
    open = false;
    private root = $("list-menu");
    private search!: HTMLInputElement;
    private list!: HTMLElement;
    private footer!: HTMLElement;
    private kind = "";
    get kindOpen() {
      return this.open ? this.kind : "";
    }
    private items: ListItem[] = [];
    private flat: ListItem[] = [];
    private sel = 0;
    private emptyText = "";
    private showArchived = false;
    /** Ids of nested items whose children are shown. */
    private expanded = new Set<string>();
    private byId = new Map<string, ListItem>();
    /** Number of visible items nested directly under each item (archived ones count only when shown). */
    private kids = new Map<string, number>();

    constructor() {
      this.root.innerHTML =
        `<div class="lm-head"><input class="mp-search" spellcheck="false">` +
        `<button class="lm-close" title="Close (Esc)" aria-label="Close">${I.close}</button></div>` +
        `<div class="mp-list"></div><div class="menu-footer"></div>`;
      this.search = this.root.querySelector(".mp-search")!;
      this.root.querySelector(".lm-close")!.addEventListener("click", () => this.hide());
      this.list = this.root.querySelector(".mp-list")!;
      this.footer = this.root.querySelector(".menu-footer")!;
      this.search.addEventListener("input", () => {
        this.sel = 0;
        this.render();
      });
      this.search.addEventListener("keydown", (e) => {
        const n = this.flat.length;
        if (e.key === "ArrowDown" && n) { this.sel = (this.sel + 1) % n; this.render(); e.preventDefault(); }
        else if (e.key === "ArrowUp" && n) { this.sel = (this.sel - 1 + n) % n; this.render(); e.preventDefault(); }
        else if (e.key === "PageDown" && n) { this.sel = Math.min(n - 1, this.sel + 10); this.render(); e.preventDefault(); }
        else if (e.key === "PageUp" && n) { this.sel = Math.max(0, this.sel - 10); this.render(); e.preventDefault(); }
        else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && this.kind === "session") {
          const it = this.flat[this.sel];
          if (it && !it.id.startsWith("bg:")) this.act(it, "view");
          e.preventDefault();
        }
        else if (e.key === "Enter" && e.altKey && this.kind === "session") {
          const it = this.flat[this.sel];
          if (it && this.canSide(it)) this.act(it, "side");
          e.preventDefault();
        }
        else if (e.key === "Enter") { const it = this.flat[this.sel]; if (it) this.choose(it); e.preventDefault(); }
        else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && !this.search.value && this.flat[this.sel]) {
          const it = this.flat[this.sel];
          const kids = this.kids.get(it.id);
          if (e.key === "ArrowRight" && kids && !this.expanded.has(it.id)) this.toggle(it);
          else if (e.key === "ArrowLeft" && kids && this.expanded.has(it.id)) this.toggle(it);
          else if (e.key === "ArrowLeft" && it.parent && this.byId.has(it.parent)) {
            this.sel = Math.max(0, this.flat.findIndex((x) => x.id === it.parent));
            this.render();
          }
          e.preventDefault();
        }
        else if (e.key === "F2" && this.kind === "session") {
          const it = this.flat[this.sel];
          if (it) this.rename(it);
          e.preventDefault();
        }
        else if (e.key === "Backspace" && (e.metaKey || e.ctrlKey) && this.kind === "session") {
          const it = this.flat[this.sel];
          if (it && !it.current && !it.busy && !it.elsewhere) this.act(it, it.archived ? "unarchive" : "archive");
          e.preventDefault();
        } else if (e.key === "Escape") { this.hide(); e.preventDefault(); e.stopPropagation(); }
      });
      this.root.addEventListener("mousedown", (e) => e.stopPropagation());
      on(document, "mousedown", () => {
        if (this.open) this.hide();
      });
    }

    show(kind: string, placeholder: string, items: ListItem[], empty = "Nothing here", refresh = false) {
      treeMenu.hide();
      picker.hide(false);
      hidePopup();
      const keepId = refresh ? this.flat[this.sel]?.id : undefined;
      this.kind = kind;
      this.items = items;
      this.byId = new Map(items.map((it) => [it.id, it]));
      this.emptyText = empty;
      if (!refresh) {
        this.search.value = "";
        this.sel = 0;
        this.showArchived = false;
        this.expanded.clear();
        // Show where the current session and the background sessions are, if they are nested.
        for (const it of items.filter((x) => x.current || x.busy)) {
          for (let p = it.parent; p && !this.expanded.has(p); p = this.byId.get(p)?.parent) this.expanded.add(p);
        }
      }
      this.search.placeholder = placeholder;
      this.open = true;
      this.root.classList.remove("hidden");
      this.render(keepId);
      this.search.focus();
    }

    hide() {
      if (!this.open) return;
      this.open = false;
      this.root.classList.add("hidden");
      input.focus();
    }

    private render(keepId?: string) {
      const q = this.search.value.trim().toLowerCase();
      const words = q.split(/\s+/).filter(Boolean);
      const ancestors = (it: ListItem) => {
        const out: ListItem[] = [];
        for (let p = it.parent && this.byId.get(it.parent); p && !out.includes(p); p = p.parent && this.byId.get(p.parent)) out.push(p);
        return out;
      };
      const hidden = (it: ListItem) => !!it.archived && !this.showArchived;
      const matches = new Set(this.items.filter((it) => {
        if (hidden(it) || ancestors(it).some(hidden)) return false;
        const hay = `${it.label} ${it.search ?? ""} ${it.meta ?? ""} ${(it.cols ?? []).join(" ")}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      }));
      // With a query, show each match with the sessions it is nested under; without one, follow the folds.
      const shown = new Set<ListItem>();
      for (const it of matches) {
        const up = ancestors(it);
        if (words.length) [it, ...up].forEach((x) => shown.add(x));
        else if (up.every((p) => this.expanded.has(p.id))) shown.add(it);
      }
      this.flat = this.items.filter((it) => shown.has(it));
      this.kids.clear();
      for (const it of this.items) {
        if (it.parent && !hidden(it)) this.kids.set(it.parent, (this.kids.get(it.parent) ?? 0) + 1);
      }
      const nested = this.kids.size > 0;
      if (keepId) {
        const i = this.flat.findIndex((it) => it.id === keepId);
        if (i >= 0) this.sel = i;
      }
      this.sel = Math.min(this.sel, Math.max(0, this.flat.length - 1));
      this.list.innerHTML = "";
      if (!this.flat.length) {
        const allArchived = !q && !this.showArchived && this.items.some((it) => it.archived);
        this.list.innerHTML = `<div class="mp-empty">${escapeHtml(q ? `No matches for “${q}”` : allArchived ? "All sessions here are archived" : this.emptyText)}</div>`;
      }
      const archivable = this.kind === "session";
      let group: string | undefined;
      this.flat.forEach((it, i) => {
        if (it.group && it.group !== group && !it.depth) {
          group = it.group;
          this.list.appendChild(el("div", "lm-group", escapeHtml(group)));
        }
        const row = el("div", `mp-item lm-item${i === this.sel ? " active" : ""}${it.current ? " current" : ""}${it.archived ? " archived" : ""}${archivable ? " has-action" : ""}${it.depth ? " nested" : ""}${nested ? " has-kids" : ""}`);
        row.title = it.search || it.label;
        const cols = it.cols ?? (it.meta ? [it.meta] : []);
        const open = this.expanded.has(it.id) || (!!words.length && this.flat.some((x) => x.parent === it.id));
        const kids = this.kids.get(it.id) ?? 0;
        const twisty = !nested ? "" : kids
          ? `<button class="lm-twisty${open ? " open" : ""}" title="${open ? "Hide" : "Show"} ${kids} nested session${kids === 1 ? "" : "s"} (${open ? "←" : "→"})">${CHEVRON_ICON}</button>`
          : `<span class="lm-twisty"></span>`;
        row.innerHTML =
          `<span class="lm-dot${it.running ? " lm-running" : ""}">${it.running ? SPINNER : it.current ? "●" : ""}</span>` +
          `<span class="lm-main" style="padding-left:${(it.depth ?? 0) * 16}px">${twisty}<span class="lm-label">${escapeHtml(it.label)}</span></span>` +
          // The nested count sits with the other columns, so it does not read as part of the title.
          (nested ? `<span class="lm-kids-col">${kids && !open ? `<span class="lm-kids" title="${kids} nested session${kids === 1 ? "" : "s"} (subagents, forks)">${NESTED_ICON}${kids}</span>` : ""}</span>` : "") +
          cols.map((c, j) => `<span class="lm-col lm-col-${j}">${escapeHtml(c)}</span>`).join("");
        row.querySelector("button.lm-twisty")?.addEventListener("click", (e) => {
          e.stopPropagation();
          this.sel = i;
          this.toggle(it);
          this.search.focus();
        });
        if (archivable) {
          const actions = el("span", "lm-actions");
          const v = el("button", "lm-action", VIEW_ICON);
          v.title = "View read-only in a new tab (⌘↵). It shows new messages as they are written.";
          v.disabled = it.id.startsWith("bg:");
          v.addEventListener("click", (e) => {
            e.stopPropagation();
            this.act(it, "view");
          });
          const sd = el("button", "lm-action", SIDE_ICON);
          sd.title = it.current ? "This session is open here" : it.busy ? "A session that runs in the background stays in this chat" : it.elsewhere ? "Show the chat that has this session open (⌥↵)" : "Open to the side (⌥↵ or ⌥-click)";
          sd.disabled = !this.canSide(it);
          sd.addEventListener("click", (e) => {
            e.stopPropagation();
            this.act(it, "side");
          });
          const r = el("button", "lm-action", RENAME_ICON);
          r.title = "Rename (F2)";
          r.addEventListener("click", (e) => {
            e.stopPropagation();
            this.rename(it);
          });
          const b = el("button", "lm-action lm-archive", it.archived ? UNARCHIVE_ICON : ARCHIVE_ICON);
          b.title = it.current ? "The current session can't be archived" : it.busy ? "A running session can't be archived" : it.elsewhere ? "A session that is open in another chat can't be archived" : it.archived ? "Unarchive (⌘⌫)" : "Archive: hide from this list (⌘⌫)";
          b.disabled = !!it.current || !!it.busy || !!it.elsewhere;
          b.addEventListener("click", (e) => {
            e.stopPropagation();
            this.act(it, it.archived ? "unarchive" : "archive");
          });
          actions.append(r, sd, v, b);
          row.appendChild(actions);
        }
        row.addEventListener("click", (e) => {
          if (e.altKey && archivable && this.canSide(it)) this.act(it, "side");
          else this.choose(it);
        });
        this.list.appendChild(row);
      });
      (this.list.querySelectorAll(".lm-item")[this.sel] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
      this.renderFooter();
    }

    private renderFooter() {
      const f = this.footer;
      f.innerHTML = "";
      const hint = el("div", "menu-hint");
      const archivedCount = this.items.filter((it) => it.archived).length;
      const nested = this.kids.size > 0;
      hint.textContent = this.kind === "session" ? `Enter to open${nested ? " · → to expand" : ""} · ⌥↵ to the side · F2 to rename · ⌘↵ to view · ⌘⌫ to archive` : this.kind === "fork" ? "Enter to fork from this message" : "";
      f.appendChild(hint);
      if (this.kind === "session" && archivedCount) {
        const t = el("button", "link menu-toggle", this.showArchived ? "Hide archived" : `Show archived (${archivedCount})`);
        t.addEventListener("click", () => {
          const id = this.flat[this.sel]?.id;
          this.showArchived = !this.showArchived;
          this.render(id);
          this.search.focus();
        });
        f.appendChild(t);
      }
    }

    private toggle(it: ListItem) {
      if (this.expanded.has(it.id)) this.expanded.delete(it.id);
      else this.expanded.add(it.id);
      this.render(it.id);
    }

    /**
     * Edit the name of a session in its row. Enter or blur saves, Esc cancels. The host renames it
     * and sends the list again, so the list shows the saved name.
     */
    private rename(it: ListItem) {
      const row = this.list.querySelectorAll<HTMLElement>(".lm-item")[this.flat.indexOf(it)];
      const label = row?.querySelector<HTMLElement>(".lm-label");
      if (!row || !label) return;
      const box = el("input", "lm-rename");
      box.value = it.name ?? (it.label === "(empty session)" ? "" : it.label);
      box.placeholder = "Session name";
      box.setAttribute("aria-label", "Session name");
      box.spellcheck = false;
      label.replaceWith(box);
      box.addEventListener("click", (e) => e.stopPropagation());
      box.focus();
      box.select();
      let done = false;
      const finish = (save: boolean) => {
        if (done) return;
        done = true;
        const name = box.value.trim();
        if (save && name && name !== it.name) {
          label.textContent = name;
          post({ type: "listAction", kind: this.kind, id: it.id, action: "rename", name });
        }
        box.replaceWith(label);
        if (this.open) this.search.focus();
      };
      box.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); finish(true); }
        else if (e.key === "Escape") { e.preventDefault(); finish(false); }
      });
      box.addEventListener("blur", () => finish(true));
    }

    /** A session can open in a tab of its own unless it is shown here or runs in this chat's background. */
    private canSide(it: ListItem) {
      return !it.current && !it.busy && !it.id.startsWith("bg:");
    }

    private act(it: ListItem, action: "archive" | "unarchive" | "view" | "side") {
      if (action === "view" || action === "side") this.hide();
      post({ type: "listAction", kind: this.kind, id: it.id, action });
    }

    private choose(it: ListItem) {
      this.hide();
      post({ type: "listPick", kind: this.kind, id: it.id });
    }
  }
  const listMenu = new ListMenu();

  const treeMenu = new TreeMenu(
    {
      post,
      escapeHtml,
      onOpen: () => {
        listMenu.hide();
        picker.hide(false);
        hidePopup();
      },
      onClose: () => input.focus(),
    },
    $("app"),
  );

  // ------------------------------------------------------------------ banner

  function showBanner(html: string, actions: { label: string; fn: () => void }[] = [], cls = "error") {
    const b = $("banner");
    b.className = `banner ${cls}`;
    b.innerHTML = `<div class="banner-body">${html}</div>`;
    const row = el("div", "banner-actions");
    for (const a of actions) {
      const btn = el("button", "btn", a.label);
      btn.addEventListener("click", a.fn);
      row.appendChild(btn);
    }
    b.appendChild(row);
  }
  function hideBanner() {
    $("banner").className = "banner hidden";
  }

  // ------------------------------------------------------------------ widget width

  /** Modules that render widgets to text (see `WebIntegrationApi.onWidgetColumns`). */
  const widgetColumnListeners: ((columns: number) => void)[] = [];

  /** Count the monospace characters that fit in a widget box, and tell the listeners when it changes. */
  function watchWidgetColumns() {
    const bottom = frame.querySelector<HTMLElement>(".bottom")!;
    const probe = el("div", "widget-body");
    probe.style.cssText = "position:absolute;visibility:hidden;left:0;top:0;padding:0;border:0;";
    probe.textContent = "0".repeat(100);
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      frame.appendChild(probe);
      const charWidth = probe.getBoundingClientRect().width / 100;
      probe.remove();
      // .bottom padding (10px each side), the widget border (2px), body padding (12px) and the toggle with its margin (23px).
      const inner = bottom.clientWidth - 20 - 2 - 12 - 23;
      const columns = charWidth > 0 ? Math.floor(inner / charWidth) : 0;
      if (columns >= 20 && columns !== last) {
        last = columns;
        for (const cb of widgetColumnListeners) cb(columns);
      }
    };
    new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, 300);
    }).observe(bottom);
    measure();
  }

  // ------------------------------------------------------------------ host messages

  /** The VS Code bridge registers internal `vscode:*` commands; never show them. */
  function visibleCommands(list?: Command[]): Command[] | undefined {
    return list?.filter((c) => !c.name.startsWith("vscode:"));
  }

  /**
   * Which messages the transcript on screen shows: the signature of the snapshot it was drawn from
   * (also a preview from the session file, or a kept view). Live events clear it. A snapshot with the
   * same signature keeps the transcript, with its scroll position.
   */
  let shownSig: string | undefined;
  const snapshotSig = (m: any) => {
    const msgs = m.messages ?? [];
    const last = msgs[msgs.length - 1];
    return `${m.state?.sessionFile}|${msgs.length}|${last?.timestamp ?? ""}|${last?.role ?? ""}`;
  };
  /** Events that change the transcript, so it no longer matches its snapshot. */
  const TRANSCRIPT_EVENTS = new Set(["agent_start", "message_start", "message_update", "message_end", "tool_execution_start", "tool_execution_update", "tool_execution_end"]);

  // ---------------------------------------------------------------- kept views of other tabs

  /**
   * The transcripts of tabs that you left, by session file (the last few). A switch back shows the
   * kept one at once, and pi's snapshot keeps it if nothing changed. Busy sessions are not kept.
   */
  interface KeptView {
    sig?: string;
    /**
     * A hidden element in the page that holds the transcript. Off screen messages keep their
     * remembered height there (content-visibility), so the scroll position comes back; a detached
     * fragment would forget it.
     */
    holder: HTMLElement;
    toolCards: Map<string, ToolCard>;
    bashCards: Map<string, ToolCard>;
    firstUserText: string;
    lastRole: string;
    scrollTop: number;
    stick: boolean;
    state: any;
  }
  const keptViews = new Map<string, KeptView>();
  const KEEP_VIEWS = 8;

  /** Keep the transcript on screen for its session. It leaves the page: the transcript is empty after this. */
  function keepView(): boolean {
    const file = state.sessionFile;
    if (!file || running || current || !messagesEl.childElementCount) return false;
    // Read the scroll position first: moving the messages out resets it.
    const scrollTop = scrollEl.scrollTop;
    const atBottom = stick || scrollEl.scrollHeight - scrollTop - scrollEl.clientHeight < 60;
    const holder = el("div", "messages kept-view");
    holder.append(...messagesEl.childNodes);
    scrollEl.appendChild(holder);
    keptViews.get(file)?.holder.remove();
    keptViews.delete(file);
    keptViews.set(file, {
      sig: shownSig, holder, toolCards: new Map(toolCards), bashCards: new Map(bashCards),
      firstUserText, lastRole, scrollTop, stick: atBottom, state: { ...state },
    });
    while (keptViews.size > KEEP_VIEWS) {
      const [old, v] = keptViews.entries().next().value!;
      v.holder.remove();
      keptViews.delete(old);
    }
    resetTranscript();
    return true;
  }

  /** Show the kept transcript of `file`. The caller sets `state`. */
  function restoreView(file: string): KeptView | undefined {
    const v = keptViews.get(file);
    if (!v) return undefined;
    keptViews.delete(file);
    resetTranscript();
    messagesEl.append(...v.holder.childNodes);
    v.holder.remove();
    for (const [k, c] of v.toolCards) toolCards.set(k, c);
    for (const [k, c] of v.bashCards) bashCards.set(k, c);
    firstUserText = v.firstUserText;
    lastRole = v.lastRole;
    shownSig = v.sig;
    updateEmpty();
    stick = v.stick;
    if (stick) scrollNow();
    else scrollEl.scrollTop = v.scrollTop;
    return v;
  }

  /** A click on a tab: show its kept transcript at once, if there is one. Returns false if there is none. */
  function showKept(file: string): boolean {
    if (!keptViews.has(file) || running || current) return false;
    keepView();
    const v = restoreView(file)!;
    state = { ...state, sessionFile: file, sessionName: v.state.sessionName, model: v.state.model, thinkingLevel: v.state.thinkingLevel };
    updateTitle();
    updateModel();
    return true;
  }

  function applySnapshot(m: any) {
    const prevFile = state.sessionFile;
    const file = m.state?.sessionFile;
    const sig = snapshotSig(m);
    // Another session: keep the one on screen, and take up the kept view of this one.
    if (file !== prevFile && !READONLY) {
      keepView();
      if (file) restoreView(file);
    }
    state = { ...m.state, cwd: m.cwd ?? state.cwd };
    persistSession(state.sessionFile);
    // Tabs that came before the session was known have no shown tab: mark this session's tab now.
    if (lastTabs && !lastTabs.some((t) => t.shown)) {
      lastTabsJson = "";
      renderTabs(lastTabs);
    }
    if (m.commands) commands = visibleCommands(m.commands)!;
    // The transcript on screen shows these messages already: keep it (and its scroll position).
    const same = !m.preview && !!shownSig && shownSig === sig && !state.isStreaming;
    shownSig = sig;
    if (same) {
      // The kept view of an idle session can follow a busy one: stop the busy one's working line.
      if (running) setRunning(false);
      updateTitle();
      updateModel();
      hideBanner();
      setLoading(false);
      return;
    }
    resetTranscript();
    for (const msg of m.messages ?? []) renderMessage(msg);
    setRunning(!!state.isStreaming);
    // A run that started before this snapshot (e.g. a session shown again after running in the background).
    if (running && m.runStartedAt) {
      runStart = m.runStartedAt;
      // Count output of the assistant messages that this run already finished.
      runOutputDone = (m.messages ?? [])
        .filter((x: any) => x.role === "assistant" && (x.timestamp ?? 0) >= runStart)
        .reduce((n: number, x: any) => n + (x.usage?.output ?? 0), 0);
      outputTokens = runOutputDone;
      updateWorking();
    }
    updateTitle();
    updateModel();
    stick = true;
    autoscroll();
    hideBanner();
    setLoading(false);
  }

  function receive(m: any) {
    switch (m.type) {
      case "init":
      case "reset":
        frame.classList.remove("switching");
        if (READONLY) {
          applySnapshot(m);
          showBanner(
            `<b>Read-only view of this session.</b><div class="dim">New messages show when pi writes them to the session file.</div>`,
            [{ label: "Open in Chat", fn: () => post({ type: "openInChat" }) }],
            "info",
          );
          break;
        }
        if (m.commands) updateIntegrations(m.commands);
        for (const i of activeHooks()) i.onSnapshot?.(m.extEntries ?? []);
        // The host replays the session's statuses, widgets, queue and open dialogs after the snapshot.
        statuses.clear();
        renderStatus();
        widgets.clear();
        renderWidgets();
        renderQueue([], []);
        compacting = false;
        applySnapshot(m);
        // A kept view can have the note of a compaction that still ran. The host sends `compaction_start` again if it still runs.
        for (const n of messagesEl.querySelectorAll(".note.compaction.live")) n.remove();
        break;
      case "state":
        state = { ...state, ...m.state };
        persistSession(state.sessionFile);
        updateModel();
        updateTitle();
        break;
      case "tabs":
        if (opts.header) renderTabs(hostTabs(m.tabs ?? [], Number(m.pick) || 0));
        break;
      case "tabShown":
        // The host is done with the last click on a tab: stop waiting for its session.
        if (m.seq === pickSeq) frame.classList.remove("switching");
        break;
      case "stats":
        updateStats(m.stats);
        break;
      case "commands":
        commands = visibleCommands(m.commands) ?? commands;
        if (m.commands) updateIntegrations(m.commands);
        break;
      case "event":
        onEvent(m.event);
        break;
      case "appendMessages":
        // Read-only viewer: entries that pi wrote to the session file since the last update.
        for (const msg of m.messages ?? []) renderMessage(msg);
        autoscroll();
        break;
      case "terminalAttached":
        setRunning(false);
        setLoading(false);
        frame.classList.add("in-terminal");
        showBanner(
          `<b>This session is open in the terminal</b>${m.title ? ` (${escapeHtml(m.title)})` : ""}.<div class="dim">Chat is paused here. Close the terminal or choose <b>Reattach Here</b> to continue in VS Code.</div>`,
          [
            { label: "Show Terminal", fn: () => post({ type: "showTerminal" }) },
            { label: "Reattach Here", fn: () => post({ type: "reattach" }) },
          ],
          "info",
        );
        break;
      case "terminalDetached":
        frame.classList.remove("in-terminal");
        hideBanner();
        break;
      case "starting":
        hideBanner();
        // A new session: show its empty welcome at once, not "Loading session".
        if (m.fresh) showNewSession();
        else setLoading(true);
        break;
      case "acpAccent": {
        if (!ACP) break;
        const color = typeof m.color === "string" ? m.color.trim() : "";
        const style = frame.style;
        if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color)) style.setProperty("--acp-custom-accent", color);
        else style.removeProperty("--acp-custom-accent");
        break;
      }
      case "acpProfiles":
        if ((opts.backend || ACP) && Array.isArray(m.names)) {
          renderBackendProfiles(m.names.filter((name: unknown) => typeof name === "string"), m.defaultProfile);
        }
        break;
      case "acpProfile":
        if (ACP && typeof m.name === "string") {
          const label = $("acp-profile");
          label.textContent = m.name;
          label.title = `ACP profile: ${m.name}`;
        }
        break;
      case "acpComposer": {
        if (!ACP) break;
        const capabilities: AcpComposer = m.capabilities;
        acpComposer = capabilities;
        picker.setAcpData(m.choices ?? []);
        acpCommands = capabilities.commands.flatMap(({ name, description }) => {
          const command = name.replace(/^\//, "");
          return /^[^/\s]+$/.test(command) && command !== "title" ? [{ name: command, description, source: "ACP" }] : [];
        });
        if (capabilities.canTitle) acpCommands.unshift({ name: "title", description: "Generate a title for this session", source: "builtin" });
        if (acpReady && !capabilities.images) {
          composer.classList.remove("drag");
          if (attachments.length) {
            attachments = [];
            $("acp-attachment-status").textContent = "This ACP agent no longer accepts images.";
            renderAttachments();
          }
        }
        if (!popup.classList.contains("hidden")) updateAutocomplete();
        updateAcpControls();
        updateStats();
        break;
      }
      case "acpOperation":
        if (!ACP) break;
        setAcpOperation(m.message);
        acpSending = false;
        updateAcpControls();
        updateSendButton();
        updateStats();
        break;
      case "acpStatus":
        if (!ACP) break;
        acpReady = !!m.ready;
        acpSending = false;
        if (!acpReady) {
          setAcpOperation("");
          hidePopup();
          composer.classList.remove("drag");
        }
        if (acpReady && !acpComposer.images && attachments.length) {
          attachments = [];
          $("acp-attachment-status").textContent = "This ACP agent does not accept the transferred images.";
          renderAttachments();
        }
        updateAcpControls();
        updateSendButton();
        updateStats();
        if (m.error) {
          setRunning(false);
          setLoading(false);
          const heading = m.startupFailed ? "Could not start the ACP agent" : "ACP agent stopped";
          showBanner(`<b>${heading}</b><div>${escapeHtml(m.error)}</div>`, [
            { label: m.recoverable ? "Reopen Saved Chat" : "Restart", fn: () => post({ type: "restart" }) },
          ]);
        }
        break;
      case "exited": {
        setRunning(false);
        setLoading(false);
        showBanner(
          `<b>${m.startupFailed ? "Could not start Pi" : "Pi stopped"}</b>${m.signal ? ` (signal ${escapeHtml(m.signal)})` : typeof m.code === "number" ? ` (exit code ${m.code})` : ""}.${m.hint ? `<div>${escapeHtml(m.hint)}</div>` : ""}${m.stderr ? `<pre>${escapeHtml(m.stderr)}</pre>` : ""}`,
          [{ label: "Restart", fn: () => post({ type: "restart" }) }],
        );
        break;
      }
      case "error":
        frame.classList.remove("switching");
        if (ACP && acpSending) {
          acpSending = false;
          updateAcpControls();
          updateSendButton();
          updateStats();
        }
        setLoading(false);
        renderNote(`**Error:** ${m.message}`, "error");
        break;
      case "insertText":
        insertText(m.text, m.replace);
        break;
      case "restoreQueue":
        if (m.text) insertText(ACP && input.value ? `${m.text}\n\n${input.value}` : m.text, ACP || !input.value.trim());
        for (const image of m.images ?? []) {
          if (image?.type === "image" && typeof image.mimeType === "string" && typeof image.data === "string") {
            attachments.push({ kind: "image", image, name: "image" });
          }
        }
        if (m.images?.length) renderAttachments();
        break;
      case "models":
        picker.setData(m.models, m.levels, m.recent, m.enabled, m.scopeSource, m.unmatched);
        break;
      case "openModelPicker":
        picker.show(m.query ?? "", !!m.focusEffort);
        break;
      case "openTree":
        if (treeMenu.open && !m.refresh && !m.selectId) treeMenu.hide();
        else treeMenu.show(m);
        break;
      case "openFind":
        openFind();
        break;
      case "treeBusy":
        treeMenu.setBusy(m.text ?? "");
        break;
      case "openList":
        if (m.refresh && listMenu.kindOpen === m.kind) listMenu.show(m.kind, m.placeholder, m.items ?? [], m.empty, true);
        else if (listMenu.open && m.kind === listMenu.kindOpen) listMenu.hide();
        else if (!m.refresh) listMenu.show(m.kind, m.placeholder, m.items ?? [], m.empty);
        break;
      case "ext":
        integrations.find((x) => x.def.id === m.id)?.hooks.onMessage?.(m.payload);
        break;
      case "openEffortPicker":
        picker.show("", true);
        break;
      case "fileResults":
        onFileResults(m.requestId, m.items ?? []);
        break;
      case "addImage":
        if (ACP) addAcpImage(m.image, m.name || "image");
        else {
          attachments.push({ kind: "image", image: m.image, name: m.name });
          renderAttachments();
        }
        break;
      case "addFile":
        if (ACP) break;
        attachments.push({ kind: "file", ref: m.ref, name: m.name });
        renderAttachments();
        break;
      case "bashStart": {
        const c = new ToolCard(m.id, "bash");
        c.markStarted();
        c.setArgs({ command: m.command, description: `! ${m.command.split("\n")[0]}` });
        bashCards.set(m.id, c);
        stick = true;
        autoscroll();
        break;
      }
      case "bashEnd": {
        const c = bashCards.get(m.id);
        if (c) {
          const r = m.result ?? {};
          c.setResult({ content: [{ type: "text", text: r.output ?? "" }] }, !!r.exitCode && !r.cancelled);
          bashCards.delete(m.id);
        }
        break;
      }
    }
  }

  // ------------------------------------------------------------------ integrations

  /** Turn integrations on or off when the commands change (a new session or /restart can load other extensions). */
  function updateIntegrations(list: PiCommand[]) {
    for (const x of integrations) {
      if (!x.def.matches) continue; // workarounds are always active
      const active = x.def.matches(list);
      if (active === x.active) continue;
      x.active = active;
      x.hooks.onActiveChange?.(active);
    }
  }

  for (const def of ACP ? [] : [...WEB_INTEGRATIONS, ...WEB_WORKAROUNDS]) {
    const key = `ext:${def.id}`;
    const hooks = def.create({
      post: (payload) => post({ type: "ext", id: def.id, payload }),
      frame,
      addItem: (cls) => addItem(cls),
      addToolbarButton: ({ icon, title, onClick }) => {
        const header = !!opts.header;
        const b = el("button", header ? "sp-icon" : "icon-btn", icon);
        b.title = title;
        b.setAttribute("aria-label", title);
        b.addEventListener("click", onClick);
        if (header) $("tb-tree").before(b);
        else {
          // Do not take focus from the input, like the other composer toolbar buttons.
          b.addEventListener("mousedown", (e) => e.preventDefault());
          $("btn-slash").after(b);
        }
        return b;
      },
      addComposerItem: (item, menu) => {
        // Like the other composer toolbar buttons: do not take focus from the input.
        item.addEventListener("mousedown", (e) => e.preventDefault());
        $("ctx").before(item);
        if (menu) $("model-picker").after(menu);
      },
      hidePopup: () => hidePopup(),
      onWidgetColumns: (cb) => void widgetColumnListeners.push(cb),
      icons: { close: I.close },
      insertText: (text) => insertText(text),
      focusComposer: () => input.focus(),
      md,
      mdUser,
      escapeHtml,
      linkify,
      loadState: <T>() => vscode.getState()?.[key] as T | undefined,
      saveState: (value) => vscode.setState({ ...(vscode.getState() ?? {}), [key]: value }),
    });
    integrations.push({ def, hooks, active: !def.matches });
  }

  updateEmpty();
  updatePlaceholder();
  if (ACP) {
    updateAcpControls();
    updateStats();
  }
  resizeInput();
  if (opts.autofocus !== false) input.focus();
  watchWidth();
  watchWidgetColumns(); // before "ready", so a module can tell the host the width before the first pi process starts
  post({ type: "ready" });


  return {
    receive,
    focus: () => { if (!frame.hidden) input.focus(); },
    takeDraft: () => {
      const draft = { text: input.value, attachments };
      clearInput();
      return draft;
    },
    restoreDraft: (draft) => {
      const files = ACP ? draft.attachments.flatMap((a) => a.kind === "file" ? [a.ref] : []) : [];
      input.value = [draft.text, ...files].filter(Boolean).join("\n");
      attachments = ACP ? draft.attachments.filter((a) => a.kind === "image") : draft.attachments;
      renderAttachments();
      resizeInput();
    },
    setPeerTabs,
    setTileCount: (n) => setTileCount(n),
    dispose: () => {
      life.abort();
      if (workingTimer) clearInterval(workingTimer);
      if (focusedFrame === frame) focusedFrame = undefined;
      frame.remove();
    },
  };
}
