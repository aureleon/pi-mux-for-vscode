import * as path from "node:path";
import * as vscode from "vscode";
import { LEGACY_PROTOCOL, PREVIOUS_PROTOCOL, PROTOCOL, VERSION, type DaemonFinished, type DaemonList, type DaemonRevealResult, type DaemonSession, type DialogPolicy } from "./protocol";
import { canRestartDaemon, daemonCall, daemonCompatibilityMessage, daemonExecutable, daemonList, daemonProtocolDetails, isCompatible,
  restartDaemon, type DaemonOptions } from "./client";

/**
 * The one Pi item in the status bar. It shows the sessions that work in this window and the
 * sessions that run in the daemon without a window. Its list opens a session and changes the
 * settings of the daemon. It also reports the sessions that finished while no window had them.
 */

/** How pi processes reach the daemon, or undefined when the setting `pi.keepSessionsAlive` is off for this window. */
export function daemonOptions(context: vscode.ExtensionContext, attach = false): DaemonOptions | undefined {
  const cfg = vscode.workspace.getConfiguration("pi");
  const mode = cfg.get<string>("keepSessionsAlive", "off");
  if (!attach && mode !== "always" && !(mode === "remote" && vscode.env.remoteName)) return undefined;
  return { script: daemonExecutable(context.extensionPath, cfg.get<string>("daemonPath"), cfg.get<boolean>("experimental.nativeDaemon", false)),
    policy: cfg.get<DialogPolicy>("detachedDialogs", "wait") };
}

/**
 * Session files that processes in the daemon have open: detached ones, and the ones of other clients
 * (another window, or an extension host that stayed after a reload). A second process must not open
 * such a file: start it, and the daemon gives the process that has it.
 */
export async function daemonFiles(context: vscode.ExtensionContext): Promise<Set<string>> {
  if (!daemonOptions(context)) return new Set();
  const list = await daemonList();
  return new Set((list?.sessions ?? []).filter((s) => s.file).map((s) => path.resolve(s.file!)));
}

/** Run the focus command in the owner window so it works for multi-root and empty windows too. */
export function revealSessionWindow(reveal: () => void) {
  void vscode.commands.executeCommand("workbench.action.focusWindow").then(reveal, reveal);
}

export function duration(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return "less than a minute";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

interface LocalSessionRow {
  title: string;
  cwd: string;
  busy: boolean;
  waiting: number;
  show(): void;
}

interface PiSessionRow extends LocalSessionRow {
  file?: string;
  daemonBacked: boolean;
  stop(): Promise<void>;
}

export interface AcpSessionRow extends LocalSessionRow {
  profile?: string;
  key?: string;
}

function daemonUpdateAvailable(list: DaemonList): boolean {
  if (!isCompatible(list)) return false;
  if (list.protocol === LEGACY_PROTOCOL ? !list.canNavigate : list.protocol < PROTOCOL) return true;
  const parts = (v?: string) => v?.match(/^(\d+)\.(\d+)\.(\d+)$/)?.slice(1).map(Number);
  const current = parts(list.version), expected = parts(VERSION);
  if (!current || !expected) return false;
  const diff = expected.findIndex((part, i) => part !== current[i]);
  return diff >= 0 && expected[diff] > current[diff];
}

const daemonVersion = (list: DaemonList) => [list.protocol <= LEGACY_PROTOCOL ? "Node.js" : "pimuxd",
  list.version, `protocol ${list.protocol}`].filter(Boolean).join(" · ");
const updateReason = (list: DaemonList) => list.canNavigate
  ? "A newer daemon is available." : "Cross-window navigation and automatic reconnect need the update.";

/** What the status bar needs from the chats. */
export interface DaemonUiHost {
  cwd(): string;
  isAcpActive(): boolean;
  /** Live Pi and ACP chats in this window, including idle ones. */
  piSessions(): PiSessionRow[];
  acpSessions(): AcpSessionRow[];
  /** The session files that the processes of this window have open. */
  files(): Set<string>;
  /** Write a line to the Pi output. */
  log(line: string): void;
  /** Open the session file in a chat. */
  open(file: string): void;
  /** Reattach to a live ACP process without opening a Pi session file. */
  openAcp(session: DaemonSession): void;
  /** Attach only to a live Pi process. Do not start a second writer if it is gone. */
  reconnectPi(session: DaemonSession): void;
  /** Show the chat that has the session file, if one has. */
  show(file: string): boolean;
}

export function initDaemonUi(context: vscode.ExtensionContext, host: DaemonUiHost) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  item.command = "pi.daemonSessions";
  const here = (cwd: string) => path.resolve(cwd) === path.resolve(host.cwd());
  const workspaceCwds = () => [...new Set([host.cwd(), ...(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath)].map((cwd) => path.resolve(cwd)))];
  const title = (s: { name?: string; file?: string }) => s.name || (s.file ? path.basename(s.file, ".jsonl") : "Untitled session");

  /** Tell the user about sessions of this folder that finished without a window, once. */
  const report = async (finished: DaemonFinished[]) => {
    const mine = finished.filter((f) => here(f.cwd));
    if (!mine.length) return;
    await daemonCall({ op: "ack", files: mine.map((f) => f.file) });
    for (const f of mine.slice(0, 5)) {
      const auto = f.auto.length ? ` ${f.auto.length} question${f.auto.length === 1 ? " was" : "s were"} answered automatically.` : "";
      const msg = f.code === undefined
        ? `Pi finished "${title(f)}" while VS Code was disconnected.${auto}`
        : `Pi: "${title(f)}" exited (code ${f.code}) while VS Code was disconnected.${auto}`;
      (f.code === undefined ? vscode.window.showInformationMessage : vscode.window.showWarningMessage)(msg, "Open").then((pick) => pick === "Open" && host.open(f.file));
    }
    if (mine.length > 5) vscode.window.showInformationMessage(`Pi finished ${mine.length - 5} more sessions while VS Code was disconnected. See the session list.`);
  };

  /** The daemon's status at the last look. */
  let daemon: DaemonList | undefined;

  /** Draw the item from the sessions of this window and the last list of the daemon. */
  const render = () => {
    const known = daemon?.sessions ?? [];
    const pi = host.piSessions(), acp = host.acpSessions();
    const localKeys = new Set(acp.map((s) => s.key));
    const localFiles = host.files();
    const other = known.filter((s) => s.backend === "acp" ? !localKeys.has(s.key)
      : !(s.attached && s.file && localFiles.has(path.resolve(s.file))));
    const working = [...pi, ...acp].filter((s) => s.busy).length
      + other.filter((s) => s.attached && s.busy && (s.backend === "acp" || s.file)).length;
    const detached = known.filter((s) => !s.attached).length;
    // For a daemon-backed Pi chat without a file, only the daemon can identify its record.
    const waiting = [...other, ...acp, ...pi.filter((s) => !s.daemonBacked || !!s.file)].reduce((n, s) => n + s.waiting, 0);
    const update = daemon && daemonUpdateAvailable(daemon);
    const parts = [waiting ? `$(question) ${waiting}` : "", working ? `$(loading~spin)${working > 1 ? ` ${working}` : ""}` : "",
      detached ? `${detached} detached` : "", update ? "$(arrow-up)" : ""].filter(Boolean);
    item.text = ["$(server-process)", parts.join(" · ")].filter(Boolean).join(" ");
    item.name = "Agent Sessions";
    const counts = [waiting ? `${waiting} waiting for an answer` : "", working ? `${working} working` : "", detached ? `${detached} detached` : ""].filter(Boolean);
    item.accessibilityInformation = { label: ["Agent sessions", ...counts, ...(update ? ["daemon update available"] : [])].join(", ") };
    item.backgroundColor = waiting ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
    item.tooltip = [
      ...counts,
      daemon ? daemonVersion(daemon) : "Daemon not running",
      daemon && update ? `Daemon update available. ${updateReason(daemon)}` : "",
      "Click to show the sessions and the settings.",
    ].filter(Boolean).join("\n");
    item.show();
  };

  const openDetached = (s: DaemonSession, canNavigate?: boolean) => {
    if (s.backend === "acp") {
      const existing = host.acpSessions().find((row) => row.key === s.key);
      if (existing) existing.show();
      else host.openAcp(s);
    } else if (!s.file || !host.show(s.file)) {
      if (canNavigate) host.reconnectPi(s);
      else if (s.file && daemonOptions(context)) host.open(s.file);
      else void vscode.window.showInformationMessage("This daemon cannot reconnect to the Pi session. Update the daemon or enable Keep sessions alive.");
    }
  };

  const navigate = async (s: DaemonSession, canNavigate?: boolean) => {
    const reveal = (reconnect?: boolean) => daemonCall<DaemonRevealResult>({ op: "reveal", key: s.key, reconnect });
    if (s.canReveal && (await reveal())?.status === "revealed") return;
    const inWorkspace = workspaceCwds().includes(path.resolve(s.cwd));
    if (!s.attached && inWorkspace) return openDetached(s, canNavigate);
    const action = s.attached && inWorkspace ? "Switch Window" : "Open Workspace";
    const message = s.attached ? `This session is open in another VS Code window (${s.cwd}).` : `This session belongs to ${s.cwd}.`;
    if (await vscode.window.showInformationMessage(message, action) !== action) return;
    if (canNavigate && (await reveal(true))?.status === "revealed") return;
    if (action === "Switch Window") {
      await vscode.commands.executeCommand("workbench.action.switchWindow");
      void refresh();
    } else {
      await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(s.cwd), { forceNewWindow: true });
    }
  };

  let warned = false;

  let refreshing = false;
  /** Ask the daemon for its sessions, then draw the item. */
  const refresh = async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const claim = vscode.window.state.focused && vscode.workspace.isTrusted;
      const list = await daemonList(claim ? workspaceCwds() : undefined);
      if (list && !isCompatible(list) && daemonOptions(context) && !warned) {
        warned = true;
        host.log(`[pi] ${daemonProtocolDetails(list)}`);
        void vscode.window.showWarningMessage(daemonCompatibilityMessage(list));
      }
      daemon = list;
      render();
      for (const s of list?.reconnect ?? []) openDetached(s, list?.canNavigate);
      if (list?.finished.length) await report(list.finished);
    } finally {
      refreshing = false;
    }
  };

  let restarting = false;
  const restart = async (list: DaemonList) => {
    if (restarting) return;
    restarting = true;
    try {
      const cfg = vscode.workspace.getConfiguration("pi");
      const native = list.protocol > LEGACY_PROTOCOL || cfg.get<boolean>("experimental.nativeDaemon", false);
      const executable = daemonExecutable(context.extensionPath, cfg.get<string>("daemonPath"), native);
      if (await restartDaemon(list, executable, host.log)) {
        void vscode.window.showInformationMessage("Daemon restarted.");
      } else {
        const latest = await daemonList();
        const waiting = latest?.sessions.find((s) => s.waiting);
        const busy = latest?.sessions.find((s) => s.busy);
        const reason = latest?.pid !== list.pid ? "The daemon changed. Open Agent Sessions again."
          : waiting ? `Answer the pending request in “${title(waiting)}”, then try again.`
          : busy ? `Wait for “${title(busy)}” to finish, then try again.`
          : latest.canRestartIdle ? "The daemon did not confirm an idle restart. Try again."
          : "Close idle chats to update this older daemon. It cannot drain them safely.";
        void vscode.window.showWarningMessage(reason);
      }
    } catch (err) {
      const details = (err as { daemonDetails?: string } | undefined)?.daemonDetails;
      if (details) host.log(`[pi] ${details}`);
      void vscode.window.showErrorMessage(`Could not update the daemon. ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      restarting = false;
      void refresh();
    }
  };

  const backendLabel = (profile?: string) => profile ?? "Pi";

  /** The settings in the header's separate picker. */
  const SETTINGS = [
    {
      key: "keepSessionsAlive", label: "Keep sessions alive", fallback: "off",
      values: [
        { value: "off", label: "Off", detail: "Sessions stop when the VS Code window closes or disconnects" },
        { value: "remote", label: "Remote windows only", detail: "Sessions run in a daemon on the remote host (for example Remote-SSH)" },
        { value: "always", label: "Always", detail: "Sessions always run in a daemon, also on the local machine" },
      ],
    },
    {
      key: "detachedDialogs", label: "Detached dialogs (Pi only)", fallback: "wait",
      values: [
        { value: "wait", label: "Wait", detail: "Hold the question until you reconnect" },
        { value: "deny", label: "Deny", detail: "Cancel the question and keep going" },
        { value: "acceptRecommended", label: "Accept the recommended option", detail: "Answer yes, or pick the recommended option" },
      ],
    },
  ];
  type Setting = (typeof SETTINGS)[number];
  const valueOf = (st: Setting) => vscode.workspace.getConfiguration("pi").get<string>(st.key, st.fallback);

  /** Select a value for a setting of the daemon. It goes to the user settings. */
  const change = async (st: Setting) => {
    const now = valueOf(st);
    const picked = await vscode.window.showQuickPick(
      st.values.map((v) => ({ label: `${v.value === now ? "$(check)" : "$(blank)"} ${v.label}`, detail: v.detail, value: v.value })),
      { placeHolder: `${st.label} (applies to sessions that start after the change)` },
    );
    if (!picked || picked.value === now) return;
    await vscode.workspace.getConfiguration("pi").update(st.key, picked.value, vscode.ConfigurationTarget.Global);
    void refresh();
  };

  const pickSettings = async (list?: DaemonList) => {
    const item = await vscode.window.showQuickPick<vscode.QuickPickItem & { setting?: Setting }>([
      { label: list ? daemonVersion(list) : "Daemon not running", kind: vscode.QuickPickItemKind.Separator },
      ...SETTINGS.filter((st) => !host.isAcpActive() || st.key !== "detachedDialogs").map((st) => ({
        label: st.label,
        description: st.values.find((v) => v.value === valueOf(st))?.label ?? valueOf(st),
        setting: st,
      })),
    ], { title: "Agent Sessions Settings", placeHolder: "Choose a setting" });
    if (item?.setting) await change(item.setting);
  };

  const pick = async () => {
    const list = await daemonList();
    daemon = list;
    render();
    const known = list?.sessions ?? [];
    const localPi = host.piSessions();
    const localAcp = host.acpSessions();
    const localKeys = new Set(localAcp.map((s) => s.key));
    const mine = host.files();
    // Spares can report a file path before they have a tab or a file on disk.
    const sessions = known.filter((s) => !s.spare && (s.backend === "acp" ? !localKeys.has(s.key) && (!s.attached || !!s.canReveal)
      : s.file ? !(s.attached && mine.has(path.resolve(s.file))) : !s.attached && (s.busy || !!s.waiting)));
    type Item = vscode.QuickPickItem & { s?: DaemonSession; show?: () => void; stop?: () => Promise<void> };
    const qp = vscode.window.createQuickPick<Item>();
    const stopButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("debug-stop"), tooltip: "Stop this session" };
    const forgetButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("trash"), tooltip: "Remove saved chat" };
    const toItem = (s: DaemonSession, profile?: string): Item => ({
      label: `$(${s.waiting ? "question" : s.busy ? "loading~spin" : s.failed ? "error" : s.attached ? "circle-outline" : "debug-disconnect"}) ${title(s)}`,
      description: backendLabel(profile),
      buttons: s.backend === "acp" && s.failed && (list?.protocol ?? 0) >= PREVIOUS_PROTOCOL ? [forgetButton] : [stopButton],
      s,
    });
    const separator = (label: string): Item => ({ label, kind: vscode.QuickPickItemKind.Separator });
    const localItem = (r: LocalSessionRow & { stop?: () => Promise<void> }, profile?: string): Item => ({
      label: `$(${r.waiting ? "question" : r.busy ? "loading~spin" : "circle-outline"}) ${r.title}`,
      description: backendLabel(profile), show: r.show, stop: r.stop,
      buttons: r.stop ? [stopButton] : undefined,
    });
    const workspaces = new Map<string, { waiting: boolean; profile?: string; item: Item }[]>();
    const add = (cwd: string, item: Item, waiting: number, profile?: string) => {
      const folder = path.resolve(cwd);
      let rows = workspaces.get(folder);
      if (!rows) workspaces.set(folder, rows = []);
      rows.push({ waiting: waiting > 0, profile, item });
    };
    for (const row of localPi) add(row.cwd, localItem(row), row.waiting);
    for (const row of localAcp) {
      const profile = row.profile || "ACP";
      add(row.cwd, localItem(row, profile), row.waiting, profile);
    }
    // Detached sessions come before sessions in other windows for the same backend.
    for (const s of sessions.sort((a, b) => Number(a.attached) - Number(b.attached))) {
      const profile = s.backend === "acp" ? s.acpBackend?.name || "ACP" : undefined;
      add(s.cwd, toItem(s, profile), s.waiting, profile);
    }
    const current = path.resolve(host.cwd());
    const folders = [...workspaces].sort(([a], [b]) => Number(b === current) - Number(a === current) || a.localeCompare(b));
    for (const [, rows] of folders) rows.sort((a, b) => Number(b.waiting) - Number(a.waiting)
      || (a.profile ?? "").localeCompare(b.profile ?? ""));
    const names = new Map<string, number>();
    for (const [folder] of folders) {
      const name = path.basename(folder) || folder;
      names.set(name, (names.get(name) ?? 0) + 1);
    }
    const heading = (folder: string) => {
      const name = path.basename(folder) || folder;
      const label = names.get(name) === 1 ? name : folder;
      return folder === current ? `${label} · Current workspace` : label;
    };
    const settingsButton = { iconPath: new vscode.ThemeIcon("gear"), tooltip: "Agent Sessions Settings" };
    const updateButton = list && daemonUpdateAvailable(list) ? {
      iconPath: new vscode.ThemeIcon("arrow-up"),
      tooltip: canRestartDaemon(list) ? "Restart Daemon to Apply Update" : "Daemon Update Available",
    } : undefined;
    qp.title = "Agent Sessions";
    qp.buttons = updateButton ? [updateButton, settingsButton] : [settingsButton];
    qp.onDidTriggerButton((button) => {
      qp.hide();
      if (list && button === updateButton) void restart(list);
      else if (button === settingsButton) void pickSettings(list);
    });
    const showItems = (value: string) => {
      const query = value.trim().toLowerCase();
      qp.items = [
        ...folders.flatMap(([folder, rows]) => {
          // Let VS Code match titles and descriptions. Keep all rows for a path match.
          const pathMatch = !!query && folder.toLowerCase().includes(query);
          return [
            separator(heading(folder)),
            ...rows.map(({ item }) => pathMatch ? { ...item, alwaysShow: true } : item),
          ];
        }),
        ...(folders.length ? [] : [{ label: "No sessions to show" }]),
      ];
      if (!query) qp.activeItems = [];
    };
    qp.matchOnDescription = true;
    qp.placeholder = "Search sessions or workspaces";
    showItems("");
    qp.onDidChangeValue(showItems);
    qp.onDidTriggerItemButton(async (e) => {
      const { s, stop, label } = e.item;
      if (stop) {
        const name = label.replace(/^\$\([^)]*\) /, "");
        if (await vscode.window.showWarningMessage(`Stop "${name}"?`, { modal: true }, "Stop") !== "Stop") return;
        qp.hide();
        await stop().catch((err) => void vscode.window.showErrorMessage(`Could not stop “${name}”. ${err.message ?? err}`));
        void refresh();
        return;
      }
      if (!s) return;
      const forget = e.button === forgetButton;
      const action = forget ? "Remove" : "Stop";
      const yes = await vscode.window.showWarningMessage(`${action} "${title(s)}"?`, { modal: true }, action);
      if (yes !== action) return;
      await daemonCall({ op: !forget && (list?.protocol ?? 0) >= PREVIOUS_PROTOCOL ? "stop" : "kill", key: s.key });
      qp.hide();
      void refresh();
    });
    qp.onDidAccept(() => {
      const { s, show } = qp.selectedItems[0] ?? {};
      if (!s && !show) return;
      qp.hide();
      if (show) return show();
      if (s) void navigate(s, list?.canNavigate).catch((err) => {
        host.log(`[pi] Could not open session ${s.key}: ${err.message ?? err}`);
        void vscode.window.showErrorMessage(`Could not open “${title(s)}”. Open Agent Sessions again to refresh the list.`);
      });
    });
    qp.onDidHide(() => qp.dispose());
    qp.show();
    // Clear the default focus VS Code gives the first result on show.
    qp.activeItems = [];
  };

  const timer = setInterval(refresh, 10_000);
  context.subscriptions.push(
    item,
    { dispose: () => clearInterval(timer) },
    vscode.commands.registerCommand("pi.daemonSessions", pick),
    vscode.window.onDidChangeWindowState((state) => { if (state.focused) void refresh(); }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void refresh()),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("pi.keepSessionsAlive") && refresh()),
  );
  void refresh();
  return { refresh, render };
}
