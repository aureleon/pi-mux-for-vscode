import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, closeSync, existsSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const treeDepth = 1024;
const treeSessionId = "tree-smoke";
const maxLine = 32 * 1024 * 1024;
if (process.argv[2] === "pi") {
  const [, , , mode, file] = process.argv;
  const emit = (m) => console.log(JSON.stringify(m));
  if (mode === "--session") {
    // Keep the writer alive through SIGTERM to check the socket and lock lifetime.
    closeSync(openSync(`${file}.writer`, "wx"));
    writeFileSync(file, "Saved Pi history\n");
    const keepAlive = setInterval(() => {}, 100);
    process.once("SIGTERM", () => {
      writeFileSync(`${file}.stopping`, String(process.pid));
      setTimeout(() => {
        unlinkSync(`${file}.writer`);
        clearInterval(keepAlive);
        process.exit(0);
      }, 1250);
    });
  }
  let treeRequests = 0;
  let replyToOldOwner;
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    const reply = (data) => emit({ type: "response", id: m.id, command: m.type, success: true, data });
    if (m.type === "prompt") {
      assert.equal(m.message, "Run after prepare");
      emit({ type: "test_preflighting" });
      setTimeout(() => reply({ disposition: "handled" }), 500);
      return;
    }
    if (m.type === "get_tree") {
      assert.equal(mode, "trees");
      switch (++treeRequests) {
        case 1: {
          let children = [];
          for (let i = treeDepth - 1; i >= 0; i--) {
            children = [{ entry: { type: "message", id: `entry-${i}`, parentId: i ? `entry-${i - 1}` : null,
              message: { role: "user", content: `Message ${i}` } }, children }];
          }
          reply({ tree: children, leafId: `entry-${treeDepth - 1}` });
          break;
        }
        case 2:
          replyToOldOwner = () => reply({ tree: [], leafId: "old-owner" });
          emit({ type: "test_tree_pending" });
          break;
        case 3:
          // Keep the first reply pending until the next owner reuses the client id.
          replyToOldOwner();
          reply({ tree: [], leafId: "new-owner" });
          break;
        case 4:
          // The text alone fills the byte limit, so the JSONL record exceeds it.
          reply({ tree: [{ entry: { type: "message", id: "large", parentId: null,
            message: { role: "user", content: "x".repeat(maxLine) } }, children: [] }], leafId: "large" });
          break;
        default: throw new Error(`Unexpected tree request: ${treeRequests}`);
      }
      return;
    }
    assert.equal(m.type, "get_state");
    if (m.id?.startsWith("pimuxd-restart:")) appendFileSync("pi-probes", `${process.pid} ${m.id}\n`);
    reply({ pid: process.pid, isStreaming: false, isCompacting: false, pendingMessageCount: mode === "queued" ? 1 : 0,
      messageCount: ["fileless", "--session"].includes(mode) ? 1 : 0,
      sessionFile: mode === "trees" ? undefined : file, sessionId: mode === "trees" ? treeSessionId : undefined });
  });
} else if (process.argv[2] === "agent") {
  const emit = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const lines = createInterface({ input: process.stdin });
  let promptId;
  let permissionCancelled = false;
  lines.on("line", (line) => {
    const m = JSON.parse(line);
    const reply = (result) => emit({ id: m.id, result });
    switch (m.method) {
      case "initialize": reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } }); break;
      case "session/new": reply({ sessionId: "test-agent-id" }); break;
      case "session/load":
        assert.equal(m.params.sessionId, "test-agent-id");
        reply({});
        break;
      case "session/prompt":
        assert.equal(m.params.prompt[0].text, "Hold for approval");
        promptId = m.id;
        permissionCancelled = false;
        emit({ method: "session/update", params: { sessionId: m.params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Partial answer" } } } });
        emit({ id: "permission-1", method: "session/request_permission", params: {
          sessionId: m.params.sessionId, toolCall: { toolCallId: "tool", title: "Test approval" },
          options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
        } });
        break;
      case "session/cancel":
        assert(permissionCancelled);
        emit({ id: promptId, result: { stopReason: "cancelled" } });
        break;
      case undefined:
        assert.equal(m.id, "permission-1");
        assert.equal(m.result?.outcome?.outcome, "cancelled");
        permissionCancelled = true;
        break;
      default: throw new Error(`Unexpected call: ${m.method}`);
    }
  });
} else {
  const [binaryArg, scratchArg] = process.argv.slice(2);
  assert(binaryArg && scratchArg, "Usage: node tools/smoke-pimuxd.mjs BINARY SCRATCH_DIR");
  const binary = resolve(binaryArg);
  const cwd = resolve(scratchArg);
  await mkdir(cwd, { recursive: true });
  // macOS Unix sockets have a short path limit. Use the same relative path for both ends.
  process.chdir(cwd);
  const env = { ...process.env, PIMUXD_DIR: "state" };
  let daemon;
  const send = (sock, value) => sock.write(JSON.stringify(value) + "\n");
  async function dial(op) {
    const sock = connect("state/daemon.sock");
    await once(sock, "connect");
    const messages = [];
    const lines = createInterface({ input: sock });
    lines.on("line", (line) => messages.push(JSON.parse(line)));
    sock.on("error", () => {});
    send(sock, op);
    return {
      sock, messages, send: (m) => send(sock, m),
      async until(pred) {
        for (let i = 0; i < 250; i++) {
          const match = messages.find(pred);
          if (match) return match;
          await delay(20);
        }
        const tail = messages.slice(-10).map(({ type, id, command }) => ({ type, id, command }));
        throw new Error(`Timed out after ${messages.length} records. Last records: ${JSON.stringify(tail)}`);
      },
    };
  }
  const call = async (op) => {
    const peer = await dial(op);
    try { return await peer.until(() => true); } finally { peer.sock.destroy(); }
  };
  async function start() {
    daemon = spawn(binary, ["serve"], { cwd, env: { ...env, PATH: "/nonexistent" }, stdio: "inherit" });
    for (let i = 0; i < 100; i++) {
      try {
        const hello = await call({ op: "hello" });
        assert.equal(hello.protocol, 9);
        assert.equal(hello.canNavigate, true);
        assert.equal(hello.canMarkSpare, true);
        assert.equal(hello.canRestartIdle, true);
        return;
      }
      catch { if (daemon.exitCode !== null) break; await delay(25); }
    }
    throw new Error("Daemon did not start");
  }
  const list = (opts) => call({ op: "list", ...opts });
  const session = async (key) => (await list()).sessions.find((row) => row.key === key);
  const reveal = (key, reconnect = false) => call({ op: "reveal", key, reconnect });
  async function waitDetached(key) {
    for (let i = 0; i < 100; i++) {
      const row = await session(key);
      if (row?.attached === false) return row;
      await delay(20);
    }
    throw new Error(`Session did not detach: ${key}`);
  }
  async function waitGone(key) {
    for (let i = 0; i < 100; i++) {
      if (!(await session(key))) return;
      await delay(20);
    }
    throw new Error(`Session did not exit: ${key}`);
  }
  const prepare = (m) => m.type === "daemon_prepare_restart";
  const vote = (owner, token, ready = true) => owner.send({ type: "daemon_restart_vote", token, ready });
  const restart = () => ({ op: "restart_idle", pid: daemon.pid });
  async function checkPiAttach() {
    // Skip Pi's --mode rpc prefix before launching the mock agent.
    const command = resolve("pi-mock");
    await writeFile(command, '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o700 });
    const owner = await dial({ op: "open", command, args: [process.execPath, script, "pi"], env, cwd, canReveal: true, spare: true });
    owner.send({ type: "get_state" });
    const pid = (await owner.until((m) => m.type === "response")).data.pid;
    const [{ key, spare }] = (await list()).sessions;
    assert.equal(spare, true);
    async function markSpare(value) {
      owner.send({ type: "daemon_set_spare", spare: value });
      const id = `after-mark-spare-${value}-${owner.messages.length}`;
      owner.send({ type: "get_state", id });
      await owner.until((m) => m.type === "response" && m.id === id);
      assert.equal((await session(key)).spare, value);
    }
    await markSpare(false);
    await markSpare(true);
    await markSpare(false);
    const attach = { op: "pi_attach", key, policy: "deny" };
    assert.equal((await call({ ...attach, key: "missing-pi" })).type, "daemon_exit");
    assert.equal((await call({ ...attach, takeover: true })).type, "daemon_exit");
    assert.match((await call(restart())).error, /does not support idle restart/);
    assert.deepEqual(await reveal(key), { status: "revealed" });
    await owner.until((m) => m.type === "daemon_reveal");
    owner.sock.destroy();
    await waitDetached(key);
    assert.match((await call(restart())).error, /live agent is detached/);
    assert.deepEqual(await reveal(key, true), { status: "queued" });
    const next = await dial({ ...attach, canPrepareRestart: true });
    await next.until((m) => m.type === "daemon_attached");
    assert.equal((await session(key)).canReveal, false);
    assert.deepEqual(await reveal(key, true), { status: "unavailable" });
    next.send({ type: "get_state" });
    assert.equal((await next.until((m) => m.type === "response")).data.pid, pid);
    next.sock.destroy();
    await waitDetached(key);
    assert.equal((await list({ reconnectCwds: [cwd] })).reconnect, undefined);
    assert.equal((await call({ op: "kill", key })).ok, true);
    await waitGone(key);
  }
  async function checkPiTrees() {
    const launch = { op: "open", command: resolve("pi-mock"), env, cwd,
      args: [process.execPath, script, "pi", "trees", `--session-id=${treeSessionId}`] };
    const owner = await dial(launch);
    let next;
    const response = (peer, id) => peer.until((m) => m.type === "response" && m.id === id);
    try {
      owner.send({ type: "get_state", id: "before-tree" });
      const pid = (await response(owner, "before-tree")).data.pid;
      assert(Number.isInteger(pid));
      const [{ key }] = (await list()).sessions;
      owner.send({ type: "get_tree", id: "deep" });
      const deep = await response(owner, "deep");
      assert.equal(deep.command, "get_tree");
      assert.equal(deep.success, true);
      assert.equal(deep.data.leafId, `entry-${treeDepth - 1}`);
      let nodes = deep.data.tree;
      for (let i = 0; i < treeDepth; i++) {
        assert.equal(nodes?.length, 1, `Tree node ${i} is missing or has siblings`);
        assert.equal(nodes[0].entry?.id, `entry-${i}`);
        nodes = nodes[0].children;
      }
      assert.equal(nodes?.length, 0);

      owner.send({ type: "get_tree", id: "reused" });
      await owner.until((m) => m.type === "test_tree_pending");
      next = await dial({ ...launch, takeover: true });
      await next.until((m) => m.type === "daemon_attached");
      next.send({ type: "get_tree", id: "reused" });
      const current = await response(next, "reused");
      assert.equal(current.command, "get_tree");
      assert.equal(current.success, true);
      assert.equal(current.data.leafId, "new-owner");

      next.send({ type: "get_tree", id: "oversized" });
      const oversized = await response(next, "oversized");
      assert.equal(oversized.command, "get_tree");
      assert.equal(oversized.success, false);
      assert.match(oversized.error?.slice(0, 200) ?? "", /32\s*MiB/i);
      next.send({ type: "get_state", id: "after-tree" });
      const after = await response(next, "after-tree");
      assert.equal(after.success, true);
      assert.equal(after.data.pid, pid);
      assert.equal(next.messages.filter((m) => m.type === "response" && m.id === "reused").length, 1);
      assert.equal((await call({ op: "kill", key })).ok, true);
      await waitGone(key);
    } finally {
      owner.sock.destroy();
      next?.sock.destroy();
    }
  }
  async function checkPiRestart() {
    const launch = { op: "open", command: resolve("pi-mock"), args: [process.execPath, script, "pi"],
      env, cwd, canPrepareRestart: true };
    const wrongPid = await call({ ...restart(), pid: daemon.pid + 1 });
    assert.equal(wrongPid.ok, false);
    assert.match(wrongPid.error, /PID changed/);
    for (const [mode, error] of [["fileless", /not saved/], ["queued", /did not confirm idle/]]) {
      const owner = await dial({ ...launch, args: [...launch.args, mode] });
      owner.send({ type: "get_state", id: "initial" });
      await owner.until((m) => m.id === "initial");
      const result = call(restart());
      const { token } = await owner.until(prepare);
      vote(owner, token);
      const refused = await result;
      assert.equal(refused.ok, false);
      assert.match(refused.error, error);
      await owner.until((m) => m.type === "daemon_cancel_restart" && m.token === token);
      assert(!owner.messages.some((m) => m.id?.startsWith("pimuxd-restart:")));
      const [{ key }] = (await list()).sessions;
      assert.equal((await call({ op: "kill", key })).ok, true);
      owner.sock.destroy();
      await waitGone(key);
    }
    const disconnecting = await dial(launch);
    disconnecting.send({ type: "get_state", id: "disconnecting" });
    await disconnecting.until((m) => m.id === "disconnecting");
    const [disconnectedRow] = (await list()).sessions;
    const disconnected = call(restart());
    await disconnecting.until(prepare);
    disconnecting.sock.destroy();
    assert.match((await disconnected).error, /controller disconnected/);
    await waitDetached(disconnectedRow.key);
    assert.equal((await call({ op: "kill", key: disconnectedRow.key })).ok, true);
    await waitGone(disconnectedRow.key);

    const file = resolve("pi-session.jsonl");
    launch.args.push("--session", file);
    const owner = await dial(launch);
    owner.send({ type: "get_state", id: "initial" });
    const { data: { pid: writer } } = await owner.until((m) => m.id === "initial");
    const [{ key }] = (await list()).sessions;

    const timed = call(restart());
    const { token: timedToken } = await owner.until(prepare);
    assert.match((await call(restart())).error, /restart in progress/);
    assert.match((await call({ ...launch, takeover: true })).error, /restart in progress/);
    assert.match((await timed).error, /timed out/);
    await owner.until((m) => m.type === "daemon_cancel_restart" && m.token === timedToken);

    const refused = call(restart());
    const { token: refusedToken } = await owner.until((m) => prepare(m) && m.token !== timedToken);
    vote(owner, timedToken);
    vote(owner, refusedToken, false);
    assert.match((await refused).error, /not ready/);
    await owner.until((m) => m.type === "daemon_cancel_restart" && m.token === refusedToken);

    const cancelled = call(restart());
    const { token: cancelledToken } = await owner.until((m) => prepare(m) && m.token > refusedToken);
    owner.send({ type: "prompt", id: "preflight", message: "Run after prepare" });
    assert.match((await cancelled).error, /owner input/);
    await owner.until((m) => m.type === "daemon_cancel_restart" && m.token === cancelledToken);
    await owner.until((m) => m.type === "test_preflighting");
    assert.match((await call(restart())).error, /unconfirmed work/);
    await owner.until((m) => m.id === "preflight" && m.data?.disposition === "handled");

    const empty = await dial({ ...launch, args: launch.args.slice(0, 3) });
    empty.send({ type: "get_state", id: "empty" });
    await empty.until((m) => m.id === "empty");
    const watcher = await dial({ op: "observe", key });
    await watcher.until((m) => m.type === "daemon_observing");
    const vetoed = call(restart());
    const { token: vetoedToken } = await owner.until((m) => prepare(m) && m.token > cancelledToken);
    assert.equal((await empty.until(prepare)).token, vetoedToken);
    const countProbes = async (token) => (await readFile("pi-probes", "utf8")).split("\n")
      .filter((line) => line.startsWith(`${writer} pimuxd-restart:${token}:`)).length;
    vote(owner, vetoedToken);
    vote(owner, vetoedToken);
    for (let i = 0; i < 50 && !(await countProbes(vetoedToken)); i++) await delay(20);
    assert.equal(await countProbes(vetoedToken), 1);
    vote(owner, vetoedToken, false);
    assert.match((await vetoed).error, /not ready/);
    await empty.until((m) => m.type === "daemon_cancel_restart" && m.token === vetoedToken);

    const pid = daemon.pid;
    const exited = once(daemon, "exit");
    const attempt = call(restart());
    const { token } = await owner.until((m) => prepare(m) && m.token > vetoedToken);
    assert.equal((await empty.until((m) => prepare(m) && m.token !== vetoedToken)).token, token);
    const rejected = await call({ op: "pi_attach", key });
    assert.match(rejected.error, /restart in progress/);
    vote(watcher, token, false);
    vote(empty, token);
    vote(owner, token);
    assert.deepEqual(await attempt, { ok: true });
    for (const peer of [owner, empty]) {
      assert.deepEqual(await peer.until((m) => m.type === "daemon_restarting"), { type: "daemon_restarting", token, pid });
    }
    assert(!watcher.messages.some(prepare));
    assert.equal(await countProbes(token), 1);
    assert(!owner.messages.some((m) => m.id?.startsWith("pimuxd-restart:")));
    for (let i = 0; i < 100 && !existsSync(`${file}.stopping`); i++) await delay(20);
    assert.equal(await readFile(`${file}.stopping`, "utf8"), String(writer));
    assert(existsSync("state/daemon.sock"));
    assert(existsSync(`${file}.writer`));
    const early = spawn(binary, ["serve"], { cwd, env, stdio: "ignore" });
    assert.equal((await once(early, "exit"))[0], 1);
    assert(existsSync(`${file}.writer`));
    assert.deepEqual(await exited, [0, null]);
    assert.equal(await countProbes(vetoedToken), 1);
    assert(!existsSync("state/daemon.sock"));
    for (const peer of [owner, empty, watcher]) peer.sock.destroy();
    await start();
    assert.equal((await list()).sessions.length, 0);
    const reopened = await dial(launch);
    reopened.send({ type: "get_state", id: "reopened" });
    assert.notEqual((await reopened.until((m) => m.id === "reopened")).data.pid, writer);
    const [replacement] = (await list()).sessions;
    assert.equal((await call({ op: "kill", key: replacement.key })).ok, true);
    reopened.sock.destroy();
    await waitGone(replacement.key);
  }
  const key = "acp-smoke";
  const launch = { command: process.execPath, args: [script, "agent"], env, cwd, acpBackend: { name: "First profile" } };
  const second = { ...launch, args: [...launch.args, "second"], acpBackend: { name: "Second profile" } };
  const ready = (m) => m.type === "acpStatus" && m.ready === true;
  try {
    await start();
    await checkPiAttach();
    await checkPiTrees();
    await checkPiRestart();
    const controller = await dial({ op: "acp_open", key, ...launch, canReveal: true, canPrepareRestart: true });
    await controller.until(ready);
    const other = await dial({ op: "acp_open", key: "second", ...second });
    await other.until(ready);
    const { sessions, canNavigate } = await list();
    assert.equal(canNavigate, true);
    const ownerRow = sessions.find((s) => s.key === key);
    assert.equal(ownerRow.canReveal, true);
    const backend = ownerRow.acpBackend;
    assert.equal(backend.name, "First profile");
    assert.equal(backend.fingerprint, createHash("sha256").update(JSON.stringify([launch.command, launch.args])).digest("hex"));
    assert.equal(sessions.find((s) => s.key === "second").acpBackend.name, "Second profile");
    assert.deepEqual(await reveal("second", true), { status: "unavailable" });
    assert.equal((await call({ op: "kill", key: "second" })).ok, true);
    other.sock.destroy();
    await waitGone("second");
    assert.match((await call({ op: "shutdown" })).error, /live sessions/);
    const observer = await dial({ op: "acp_observe", key, canReveal: true });
    await observer.until(ready);
    assert.deepEqual(await reveal(key, true), { status: "revealed" });
    assert.deepEqual(await controller.until((m) => m.type === "daemon_reveal"), { type: "daemon_reveal" });
    assert.equal((await call({ op: "acp_attach", key })).type, "acp_attachError");
    observer.send({ type: "prompt", text: "Must not run" });
    controller.send({ type: "prompt", text: "Hold for approval" });
    await controller.until((m) => m.type === "permission");
    const draft = { text: "Keep my draft", images: [{ type: "image", mimeType: "image/png", data: "YQ==" }] };
    controller.send({ type: "prompt", ...draft });
    assert.deepEqual(await controller.until((m) => m.type === "restoreQueue"), { type: "restoreQueue", ...draft });
    assert.equal((await controller.until((m) => m.type === "error" && m.message.startsWith("Message not sent."))).message,
      "Message not sent. Wait for the agent to finish.");
    assert.match((await call(restart())).error, /active, waiting, or unconfirmed work/);
    assert(!controller.messages.some(prepare));
    controller.sock.destroy();
    const detached = await waitDetached(key);
    assert.equal(detached.canReveal, false);
    assert.equal(detached.observers, 1);
    assert.equal((await call({ op: "pi_attach", key })).type, "daemon_exit");
    assert.deepEqual(await reveal(key), { status: "unavailable" });
    assert.deepEqual(await reveal(key, true), { status: "queued" });
    assert.equal((await list()).reconnect, undefined);
    assert.equal((await call({ op: "hello", reconnectCwds: [cwd] })).reconnect, undefined);
    assert.equal((await list({ reconnectCwds: [".", `${cwd}-other`, `${cwd}/child`] })).reconnect, undefined);
    const matches = await Promise.all([list({ reconnectCwds: [`${cwd}/./`] }), list({ reconnectCwds: [`${cwd}/child/../`] })]);
    const reconnected = matches.flatMap((m) => m.reconnect ?? []);
    assert.equal(reconnected.length, 1);
    assert.equal(reconnected[0].key, key);
    assert.equal(reconnected[0].attached, false);
    assert.equal((await list({ reconnectCwds: [cwd] })).reconnect, undefined);
    const again = await dial({ op: "acp_attach", key, canReveal: true });
    await again.until((m) => m.type === "permission");
    assert.equal((await session(key)).canReveal, true);
    assert(!observer.messages.some((m) => m.type === "daemon_reveal"));
    assert(!observer.messages.some((m) => m.type === "permission"));
    await delay(1200);
    assert.match(await readFile(`state/journal/${key}.json`, "utf8"), /Partial answer/);
    daemon.kill("SIGKILL");
    await once(daemon, "exit");
    again.sock.destroy();
    observer.sock.destroy();
    await start();
    const recovered = await call({ op: "inspect", key });
    assert.equal(recovered.interrupted, true);
    assert.match(JSON.stringify(recovered.messages), /Partial answer/);
    const reopen = await dial({ op: "acp_attach", key, canPrepareRestart: true });
    const archived = await reopen.until((m) => m.recoverable);
    assert.equal(archived.canRestoreContext, true);
    assert.equal((await reopen.until((m) => m.type === "acp_attached")).acpBackend.name, "First profile");
    reopen.send({ type: "acp_relaunch", ...second, restoreContext: true });
    await reopen.until((m) => m.type === "error" && /does not match/.test(m.message));
    reopen.send({ type: "acp_relaunch", ...launch, restoreContext: true });
    await reopen.until(ready);
    assert(!reopen.messages.some((m) => m.type === "permission"));
    reopen.send({ type: "prompt", text: "Hold for approval" });
    await reopen.until((m) => m.type === "permission");
    reopen.send({ type: "abort" });
    await reopen.until((m) => m.event?.type === "agent_settled");
    assert.equal(reopen.messages.filter((m) => m.type === "permission").length, 1);
    const failedPath = `state/journal/${key}.next`;
    await mkdir(failedPath);
    const blockedCheckpoint = call(restart());
    const { token: blockedToken } = await reopen.until(prepare);
    vote(reopen, blockedToken);
    const refused = await blockedCheckpoint;
    assert.equal(refused.ok, false);
    assert.match(refused.error, /could not save ACP restart checkpoint/);
    await reopen.until((m) => m.type === "daemon_cancel_restart" && m.token === blockedToken);
    await rmdir(failedPath);
    assert.equal((await session(key)).failed, false);

    const checkpointExit = once(daemon, "exit");
    const checkpoint = call(restart());
    const { token } = await reopen.until((m) => prepare(m) && m.token !== blockedToken);
    vote(reopen, token);
    assert.deepEqual(await checkpoint, { ok: true });
    await reopen.until((m) => m.type === "daemon_restarting" && m.token === token);
    assert.deepEqual(await checkpointExit, [0, null]);
    reopen.sock.destroy();
    await start();
    const after = await call({ op: "inspect", key });
    assert.equal(after.interrupted, false);
    assert.equal(after.session.canRestoreContext, true);
    assert.match(JSON.stringify(after.messages), /Partial answer/);
    // Archived rows don't participate in the handshake and survive an idle restart.
    const archivedExit = once(daemon, "exit");
    assert.deepEqual(await call(restart()), { ok: true });
    await archivedExit;
    await start();
    assert.equal((await call({ op: "inspect", key })).session.canRestoreContext, true);
    const stopped = await dial({ op: "acp_attach", key });
    const beforeLoad = await stopped.until((m) => m.recoverable);
    stopped.send({ type: "acp_relaunch", ...launch, restoreContext: true });
    await stopped.until(ready);
    assert.equal((await call({ op: "stop", key })).ok, true);
    await stopped.until((m) => m.recoverable && m !== beforeLoad);
    assert.equal((await call({ op: "kill", key })).ok, true);
    stopped.sock.destroy();
    const exited = once(daemon, "exit");
    assert.equal((await call({ op: "shutdown" })).ok, true);
    await exited;
    console.log("Native navigation, Pi tree replies, idle restart and writer fencing, ACP permissions, crash recovery, idle checkpoint, and shutdown passed");
  } finally {
    if (daemon && daemon.exitCode === null) daemon.kill("SIGTERM");
  }
}
