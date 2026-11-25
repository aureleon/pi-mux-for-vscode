use crate::{
    acp,
    agent::{ChildInput, Launch},
    journal::{valid_key, Journal},
    jsonl::record,
    pi::{self, PiSession, RESTART_RPC_PREFIX},
    PROTOCOL,
};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs, io,
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    sync::{mpsc, oneshot},
};

const MAX_SESSIONS: usize = 64;
const MAX_CONNECTIONS: usize = 128;
const QUEUE: usize = 256;
const CHILD_QUEUE: usize = 8;
const MAX_PI_REQUESTS: usize = 64;
const IDLE_MS: u64 = 15 * 60 * 1000;
const RECONNECT_TTL: Duration = Duration::from_secs(60);
const RESTART_TIMEOUT: Duration = Duration::from_secs(2);
const RESTART_NOTICE_TIMEOUT: Duration = Duration::from_secs(1);
const RESTART_IN_PROGRESS: &str = "daemon restart in progress. Try again shortly.";

enum ClientOutput {
    Record(Value),
    PiReply(String, tokio::sync::OwnedSemaphorePermit),
}
impl From<Value> for ClientOutput {
    fn from(value: Value) -> Self {
        Self::Record(value)
    }
}
impl ClientOutput {
    async fn write(self, writer: &mut (impl AsyncWriteExt + Unpin)) -> io::Result<()> {
        match self {
            Self::Record(value) => writer.write_all(format!("{value}\n").as_bytes()).await,
            Self::PiReply(line, _permit) => writer.write_all(line.as_bytes()).await,
        }
    }
}
struct PendingPiRpc {
    owner: u64,
    id: Value,
    command: String,
}
type Tx = mpsc::Sender<ClientOutput>;
type Shared = Arc<Mutex<Server>>;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn string<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}
fn args(v: &Value) -> Result<Vec<String>> {
    v["args"]
        .as_array()
        .context("expected arguments")?
        .iter()
        .map(|a| Ok(a.as_str().context("expected a string argument")?.to_owned()))
        .collect()
}

// Compare absolute paths without resolving symlinks or requiring the directory to exist.
fn normalize_cwd(cwd: &str) -> Option<PathBuf> {
    let path = Path::new(cwd);
    if !path.is_absolute() {
        return None;
    }
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                normalized.pop();
            }
            Component::CurDir => {}
            _ => normalized.push(component.as_os_str()),
        }
    }
    Some(normalized)
}

// Store only the label and a fingerprint, not launch arguments or the environment.
fn acp_backend(op: &Value) -> Value {
    let command = string(op, "command");
    let fallback = std::path::Path::new(command)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("ACP");
    let name = op["acpBackend"]["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback);
    let spec = json!([command, op["args"]]);
    json!({"name":name.chars().take(80).collect::<String>(),"fingerprint":format!("{:x}", Sha256::digest(spec.to_string()))})
}

struct Child {
    tx: mpsc::Sender<ChildInput>,
    kill: Option<oneshot::Sender<()>>,
    generation: u64,
}
impl Child {
    fn stop(&mut self) {
        if let Some(kill) = self.kill.take() {
            let _ = kill.send(());
        }
    }
}
struct Viewer {
    tx: Tx,
    _disconnect: oneshot::Sender<()>,
    // A slow window must not queue many full transcript snapshots.
    pi_reply_slots: Arc<tokio::sync::Semaphore>,
}
struct Controller {
    id: u64,
    can_reveal: bool,
    can_prepare_restart: bool,
}
struct Session {
    key: String,
    cwd: String,
    started: u64,
    detached: Option<u64>,
    last_activity: u64,
    controller: Option<Controller>,
    reconnect_until: Option<Instant>,
    clients: HashMap<u64, Viewer>,
    child: Option<Child>,
    pi: Option<PiSession>,
    checkpoint: Value,
    acp_backend: Value,
    title: String,
    busy: bool,
    operation: bool,
    permissions: Vec<Value>,
    failed: bool,
    held_work: bool,
    detached_work: bool,
    journal_error: Option<String>,
    acp_ready: bool,
    forgotten: bool,
    spare: bool,
    pi_requests: HashMap<String, PendingPiRpc>,
    pi_response_uncertain: bool,
}
impl Session {
    fn new(key: String, cwd: String, pi: Option<PiSession>) -> Self {
        Self {
            key,
            cwd,
            started: now(),
            detached: None,
            last_activity: now(),
            controller: None,
            reconnect_until: None,
            clients: HashMap::new(),
            child: None,
            pi,
            checkpoint: Value::Null,
            acp_backend: Value::Null,
            title: "New session".into(),
            busy: false,
            operation: false,
            permissions: Vec::new(),
            failed: false,
            held_work: false,
            detached_work: false,
            journal_error: None,
            acp_ready: false,
            forgotten: false,
            spare: false,
            pi_requests: HashMap::new(),
            pi_response_uncertain: false,
        }
    }
    fn active(&self) -> bool {
        self.busy
            || self.operation
            || self.held_work
            || !self.permissions.is_empty()
            || self
                .pi
                .as_ref()
                .is_some_and(|p| p.busy() || p.waiting() > 0)
    }
    fn list(&self) -> Value {
        let p = self.pi.as_ref();
        json!({"key":self.key,"cwd":self.cwd,"name":p.and_then(PiSession::name).unwrap_or(&self.title),
            "file":p.and_then(PiSession::file),"id":p.and_then(PiSession::id),"backend":if p.is_some(){"pi"}else{"acp"},
            "busy":self.active(),"waiting":p.map_or(self.permissions.len(), PiSession::waiting),"failed":self.failed,
            "attached":self.controller.is_some(),"observers":self.clients.len().saturating_sub(usize::from(self.controller.is_some())),
            "canReveal":self.reveal_target().is_some(),"spare":self.spare,
            "detachedAt":self.detached,"startedAt":self.started,"acpBackend":self.acp_backend,
            "canRestoreContext": self.child.is_none() && self.can_restore_context() })
    }
    fn controller_id(&self) -> Option<u64> {
        self.controller.as_ref().map(|c| c.id)
    }
    fn reveal_target(&self) -> Option<&Tx> {
        let controller = self.controller.as_ref().filter(|c| c.can_reveal)?;
        let tx = &self.clients.get(&controller.id)?.tx;
        (!tx.is_closed()).then_some(tx)
    }
    fn reveal(&mut self, reconnect: bool) -> &'static str {
        if !self.forgotten {
            if let Some(tx) = self.reveal_target() {
                if tx.try_send(json!({"type":"daemon_reveal"}).into()).is_ok() {
                    return "revealed";
                }
            } else if reconnect && self.controller.is_none() && self.detached.is_some() {
                self.reconnect_until = Some(Instant::now() + RECONNECT_TTL);
                return "queued";
            }
        }
        "unavailable"
    }
    fn take_reconnect(&mut self, cwds: &HashSet<PathBuf>, now: Instant) -> Option<Value> {
        if self.forgotten
            || self.controller.is_some()
            || self.detached.is_none()
            || !self.reconnect_until.is_some_and(|until| now < until)
            || !normalize_cwd(&self.cwd).is_some_and(|cwd| cwds.contains(&cwd))
        {
            return None;
        }
        self.reconnect_until = None;
        Some(self.list())
    }
    fn can_restore_context(&self) -> bool {
        self.journal_error.is_none()
            && self.checkpoint["agentSessionId"].is_string()
            && self.acp_backend["fingerprint"].is_string()
            && self.checkpoint["acpBackend"]["fingerprint"] == self.acp_backend["fingerprint"]
    }
    fn send(&self, m: Value) -> bool {
        self.send_child(ChildInput::Record(m))
    }
    fn send_child(&self, m: ChildInput) -> bool {
        self.child
            .as_ref()
            .is_some_and(|c| c.tx.try_send(m).is_ok())
    }
    fn restart_owner(&self) -> Result<(&Child, &Controller, &Tx)> {
        let child = self.child.as_ref().context("agent exited")?;
        if self.forgotten || self.failed || self.journal_error.is_some() || child.kill.is_none() {
            bail!("{}: agent is stopping or failed", self.key);
        }
        if self.active() || self.pi_response_uncertain || self.pi.as_ref().is_some_and(PiSession::has_restart_work) {
            bail!(
                "{}: agent has active, waiting, or unconfirmed work",
                self.key
            );
        }
        let owner = self
            .controller
            .as_ref()
            .with_context(|| format!("{}: live agent is detached", self.key))?;
        if !owner.can_prepare_restart {
            bail!("{}: controller does not support idle restart", self.key);
        }
        let viewer = self
            .clients
            .get(&owner.id)
            .filter(|v| !v.tx.is_closed())
            .with_context(|| format!("{}: controller disconnected", self.key))?;
        Ok((child, owner, &viewer.tx))
    }
    fn acp_checkpoint(&self, m: &Value) -> Value {
        json!({"key":self.key,"cwd":self.cwd,"startedAt":self.started,"title":m["title"],"agentSessionId":m["agentSessionId"],
            "messages":m["messages"],"busy":m["busy"],"acpBackend":self.acp_backend})
    }
    fn publish(&mut self, m: Value, controller_only: bool) {
        let controller = self.controller_id();
        self.clients.retain(|&id, viewer| {
            (controller_only && Some(id) != controller) || viewer.tx.try_send(m.clone().into()).is_ok()
        });
        self.detach_missing_owner(controller);
    }
    fn reply_to(&mut self, owner: u64, reply: ClientOutput) {
        if self.controller_id() != Some(owner) {
            return;
        }
        if self.clients.get(&owner).is_some_and(|v| v.tx.try_send(reply).is_err()) {
            self.clients.remove(&owner);
            self.detach_missing_owner(Some(owner));
        }
    }
    fn detach_missing_owner(&mut self, controller: Option<u64>) {
        if controller.is_some_and(|id| !self.clients.contains_key(&id)) {
            self.controller = None;
            self.pi_requests.clear();
            self.detached = Some(now());
            self.detached_work = self.active();
            if let Some(pi) = &mut self.pi {
                for item in pi.detached() {
                    self.send(item);
                }
            }
        }
    }
    fn archived(&self) -> Vec<Value> {
        let mut messages = self.checkpoint["messages"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        if self.checkpoint["busy"] == true {
            messages.push(json!({"role":"assistant","content":[{"type":"text","text":"_The daemon or agent stopped during this turn. The prompt was not resent._"}]}));
        }
        vec![
            json!({"type":"acpTitle","title":self.title,"busy":false}),
            json!({"type":"init","cwd":self.cwd,"messages":messages,"state":{"sessionName":self.title,"isStreaming":false}}),
            json!({"type":"acpStatus","ready":false,"error":if self.journal_error.is_some() {"Could not save this chat. Check the Pi output for details before restarting the daemon."} else {"Reopen the saved chat to continue."},
                "details":self.journal_error,"recoverable":self.journal_error.is_none(),
                "canRestoreContext":self.can_restore_context()}),
        ]
    }
}
enum RestartPhase {
    AwaitVote,
    Probe,
    Ready(Option<PathBuf>),
}
struct RestartPeer {
    owner: u64,
    generation: u64,
    phase: RestartPhase,
    terminal: mpsc::OwnedPermit<ClientOutput>,
}
struct Restart {
    token: u64,
    requester: u64,
    deadline: Instant,
    peers: HashMap<String, RestartPeer>,
    result: oneshot::Sender<Result<()>>,
}
struct RestartCommit {
    token: u64,
    pending_writes: HashSet<u64>,
    deadline: Instant,
}

struct Server {
    sessions: HashMap<String, Session>,
    journal: Journal,
    seq: u64,
    logs: VecDeque<(String, Value)>,
    finished: Vec<Value>,
    shutdown: bool,
    restart: Option<Restart>,
    restart_commit: Option<RestartCommit>,
}
impl Server {
    fn begin_restart(
        &mut self,
        pid: &Value,
        requester: u64,
    ) -> Result<(u64, oneshot::Receiver<Result<()>>)> {
        if pid.as_u64() != Some(u64::from(std::process::id())) {
            bail!("daemon PID changed. Refresh status and try again.");
        }
        if self.shutdown || self.restart.is_some() {
            bail!("{RESTART_IN_PROGRESS}");
        }
        if self.sessions.values().any(|session| session.journal_error.is_some()) {
            bail!("An ACP chat could not be saved. Fix the journal before restarting.");
        }
        // Reserve space for both notices before freezing any owner. An abort must
        // be able to unfreeze every owner, even if the normal output queue fills.
        let mut peers = HashMap::new();
        let mut prepare = Vec::new();
        for session in self.sessions.values().filter(|s| s.child.is_some()) {
            let (child, owner, tx) = session.restart_owner()?;
            let reserve = || {
                tx.clone().try_reserve_owned().map_err(|_| {
                    anyhow::anyhow!("{}: controller output is unavailable", session.key)
                })
            };
            prepare.push(reserve()?);
            peers.insert(
                session.key.clone(),
                RestartPeer {
                    owner: owner.id,
                    generation: child.generation,
                    phase: RestartPhase::AwaitVote,
                    terminal: reserve()?,
                },
            );
        }
        self.seq += 1;
        let token = self.seq;
        let (result, done) = oneshot::channel();
        self.restart = Some(Restart {
            token,
            requester,
            deadline: Instant::now() + RESTART_TIMEOUT,
            peers,
            result,
        });
        for permit in prepare {
            permit.send(json!({"type":"daemon_prepare_restart","token":token}).into());
        }
        self.maybe_commit_restart();
        Ok((token, done))
    }

    fn cancel_restart(&mut self, error: impl std::fmt::Display) {
        if let Some(restart) = self.restart.take() {
            for peer in restart.peers.into_values() {
                peer.terminal
                    .send(json!({"type":"daemon_cancel_restart","token":restart.token}).into());
            }
            let _ = restart.result.send(Err(anyhow::anyhow!("{error}")));
        }
    }

    fn restart_vote(&mut self, key: &str, id: u64, msg: &Value) {
        let Some(restart) = &mut self.restart else {
            return;
        };
        let Some(peer) = restart
            .peers
            .get_mut(key)
            .filter(|peer| peer.owner == id && msg["token"].as_u64() == Some(restart.token))
        else {
            return;
        };
        // The owner can discover local work after voting ready, while another peer is preparing.
        match msg["ready"].as_bool() {
            Some(false) => {
                self.cancel_restart(format_args!("{key}: controller is not ready to restart"));
                return;
            }
            Some(true) if matches!(peer.phase, RestartPhase::AwaitVote) => {}
            _ => return,
        }
        let s = &self.sessions[key];
        let Ok((child, _, _)) = s.restart_owner() else {
            self.cancel_restart(format_args!("{key}: controller or agent is no longer idle"));
            return;
        };
        // Leave space for owner input that races the probe and cancels the attempt.
        if child.tx.capacity() < 2 {
            self.cancel_restart(format_args!(
                "{key}: agent restart probe queue is unavailable"
            ));
            return;
        }
        let probe = if s.pi.is_some() {
            ChildInput::Record(
                json!({"type":"get_state","id":restart_rpc_id(restart.token, child.generation)}),
            )
        } else {
            ChildInput::AcpRestartFence(restart.token)
        };
        if s.send_child(probe) {
            peer.phase = RestartPhase::Probe;
        } else {
            self.cancel_restart(format_args!(
                "{key}: agent restart probe queue is unavailable"
            ));
        }
    }

    fn restart_probe(&self, key: &str, generation: u64) -> Option<u64> {
        let restart = self.restart.as_ref()?;
        let peer = restart.peers.get(key)?;
        (peer.generation == generation && matches!(peer.phase, RestartPhase::Probe))
            .then_some(restart.token)
    }

    fn accept_restart_probe(&mut self, key: &str, file: Option<PathBuf>) {
        self.restart
            .as_mut()
            .unwrap()
            .peers
            .get_mut(key)
            .unwrap()
            .phase = RestartPhase::Ready(file);
        self.maybe_commit_restart();
    }

    fn maybe_commit_restart(&mut self) {
        let Some(restart) = &self.restart else { return };
        if Instant::now() >= restart.deadline {
            self.cancel_restart("idle restart timed out");
            return;
        }
        let check = (|| -> Result<bool> {
            let mut ready = 0;
            for s in self.sessions.values().filter(|s| s.child.is_some()) {
                let (child, owner, _) = s.restart_owner()?;
                let peer = restart
                    .peers
                    .get(&s.key)
                    .with_context(|| format!("{}: live agent changed", s.key))?;
                if peer.generation != child.generation || peer.owner != owner.id {
                    bail!("{}: controller or agent changed", s.key);
                }
                if let RestartPhase::Ready(file) = &peer.phase {
                    if file.as_ref().is_some_and(|path| !path.is_file()) {
                        bail!("{}: Pi session file no longer exists", s.key);
                    }
                    ready += 1;
                }
            }
            Ok(ready == restart.peers.len())
        })();
        match check {
            Ok(false) => return,
            Err(error) => return self.cancel_restart(error),
            Ok(true) => {}
        }
        let restart = self.restart.take().unwrap();
        let pid = std::process::id();
        let mut pending_writes = HashSet::from([restart.requester]);
        for peer in restart.peers.into_values() {
            pending_writes.insert(peer.owner);
            peer.terminal
                .send(json!({"type":"daemon_restarting","token":restart.token,"pid":pid}).into());
        }
        self.shutdown = true;
        self.restart_commit = Some(RestartCommit {
            token: restart.token,
            pending_writes,
            deadline: Instant::now() + RESTART_NOTICE_TIMEOUT,
        });
        let _ = restart.result.send(Ok(()));
    }

    fn restart_notice_written(&mut self, id: u64, token: Option<u64>) {
        if let Some(commit) = self
            .restart_commit
            .as_mut()
            .filter(|c| token.is_none_or(|token| token == c.token))
        {
            commit.pending_writes.remove(&id);
        }
    }

    fn log(&mut self, key: &str, message: &str) {
        self.seq += 1;
        if self.logs.len() == 1024 {
            self.logs.pop_front();
        }
        self.logs
            .push_back((key.to_owned(), json!({"id": self.seq, "message":message})));
    }
    fn remove(&mut self, key: &str) -> Result<()> {
        self.journal.remove(key)?;
        if let Some(s) = self.sessions.get_mut(key).filter(|s| s.child.is_some()) {
            // Keep the Pi file reserved until the process exits. A new writer must not race it.
            s.forgotten = true;
            s.clients.clear();
            s.controller = None;
            s.reconnect_until = None;
            if let Some(c) = &mut s.child {
                c.stop();
            }
        } else {
            self.sessions.remove(key);
        }
        self.log(key, "session stopped");
        Ok(())
    }
}

fn restart_rpc_id(token: u64, generation: u64) -> String {
    format!("{RESTART_RPC_PREFIX}{token}:{generation}")
}

fn pi_restart_file(s: &Session, m: &Value) -> Result<Option<PathBuf>> {
    let data = &m["data"];
    if m["command"] != "get_state"
        || m["success"] != true
        || data["isStreaming"] != false
        || data["isCompacting"] != false
        || data["pendingMessageCount"].as_u64() != Some(0)
    {
        bail!("{}: Pi did not confirm idle state", s.key);
    }
    if data["messageCount"].as_u64() == Some(0) {
        return Ok(None);
    }
    let file = data["sessionFile"]
        .as_str()
        .filter(|file| !file.is_empty())
        .map(|file| Path::new(&s.cwd).join(file))
        .filter(|file| file.is_file());
    if file.is_none() {
        bail!(
            "{}: Pi history is not saved to an existing session file",
            s.key
        );
    }
    Ok(file)
}

fn spawn_child(
    shared: &Shared,
    key: &str,
    generation: u64,
    op: &Value,
    acp: bool,
    recovery: Option<Value>,
) -> Result<Child> {
    let launch_args = args(op)?;
    let cwd = string(op, "cwd");
    let command = string(op, "command");
    if command.is_empty() || cwd.is_empty() {
        bail!("command and cwd are required");
    }
    let env = op["env"].as_object().context("expected environment")?;
    let launch = Launch {
        cwd: cwd.to_owned(),
        command: command.to_owned(),
        args: launch_args,
        env: env
            .iter()
            .filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_owned())))
            .collect(),
    };
    let mut cmd = if acp {
        acp::command(&launch)
    } else {
        pi::command(&launch)
    };
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    use std::os::unix::process::CommandExt;
    cmd.as_std_mut().process_group(0);
    let mut proc = cmd.spawn().context("could not start agent process")?;
    let pid = proc.id();
    let mut stdin = proc.stdin.take().unwrap();
    let mut stdout = BufReader::new(proc.stdout.take().unwrap());
    let mut stderr = BufReader::new(proc.stderr.take().unwrap());
    let (tx, mut rx) = mpsc::channel::<ChildInput>(CHILD_QUEUE);
    let (kill, mut stop) = oneshot::channel();
    let restore = op["restoreContext"] == true;
    let shared = shared.clone();
    let key = key.to_owned();
    let stderr_task = tokio::spawn(async move {
        let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
    });
    tokio::spawn(async move {
        let emit = |m| on_output(&shared, &key, generation, m);
        let failure = if acp {
            acp::run(
                launch,
                recovery,
                restore,
                &mut stdin,
                &mut stdout,
                &mut rx,
                &mut stop,
                emit,
            )
            .await
            .err()
        } else {
            pi::run(stdin, &mut stdout, rx, &mut stop, |m| on_pi_output(&shared, &key, generation, m)).await;
            None
        };
        let restarting = {
            let mut state = shared.lock().unwrap();
            if let Some(c) = state
                .sessions
                .get_mut(&key)
                .and_then(|s| s.child.as_mut())
                .filter(|c| c.generation == generation)
            {
                c.kill.take();
                state.cancel_restart(format_args!("{key}: agent exited during restart prepare"));
            }
            state.restart_commit.is_some()
        };
        if let Some(pid) = pid {
            unsafe {
                libc::kill(-(pid as i32), libc::SIGTERM);
            }
        }
        let code = if restarting {
            // Hold the lock and socket path until Pi exits. No forced fallback on restart.
            match proc.wait().await {
                Ok(status) => status.code(),
                Err(err) => {
                    eprintln!("pimuxd: could not confirm agent exit for {key}: {err}");
                    return;
                }
            }
        } else {
            match tokio::time::timeout(Duration::from_secs(1), proc.wait()).await {
                Ok(Ok(status)) => status.code(),
                _ => {
                    if let Some(pid) = pid {
                        unsafe {
                            libc::kill(-(pid as i32), libc::SIGKILL);
                        }
                    }
                    match proc.wait().await {
                        Ok(_) => None,
                        Err(err) => {
                            eprintln!("pimuxd: could not confirm agent exit for {key}: {err}");
                            return;
                        }
                    }
                }
            }
        };
        stderr_task.abort();
        let mut st = shared.lock().unwrap();
        if let Some(s) = st
            .sessions
            .get_mut(&key)
            .filter(|s| s.child.as_ref().is_some_and(|c| c.generation == generation))
        {
            s.child = None;
            if s.forgotten {
                st.sessions.remove(&key);
            } else if s.pi.is_some() {
                s.publish(
                    json!({"type":"daemon_exit","code":code,"signal":null}),
                    false,
                );
                if let Some(file) =
                    s.pi.as_ref()
                        .and_then(PiSession::file)
                        .filter(|_| s.detached_work && s.detached.is_some())
                {
                    let entry = json!({"file":file,"cwd":s.cwd,"name":s.pi.as_ref().and_then(PiSession::name),"detachedAt":s.detached,
                        "finishedAt":now(),"auto":[],"code":code});
                    if st.finished.len() == 256 {
                        st.finished.remove(0);
                    }
                    st.finished.push(entry);
                }
                st.sessions.remove(&key);
            } else {
                s.failed = true;
                s.busy = false;
                s.operation = false;
                s.held_work = false;
                s.permissions.clear();
                if s.journal_error.is_none() {
                    for mut msg in s.archived() {
                        if msg["type"] == "acpStatus" {
                            if let Some(failure) = &failure {
                                msg["error"] = json!(failure.to_string());
                            } else if !s.acp_ready {
                                msg["error"] = json!("The agent stopped before it was ready.");
                            }
                            msg["startupFailed"] = json!(!s.acp_ready);
                        }
                        s.publish(msg, false);
                    }
                }
            }
            st.log(&key, "agent process exited");
        }
    });
    Ok(Child {
        tx,
        kill: Some(kill),
        generation,
    })
}

fn pi_rpc_error(id: Value, command: &str, error: &str) -> ClientOutput {
    json!({"type":"response","id":id,"command":command,"success":false,"error":error}).into()
}

fn on_pi_output(shared: &Shared, key: &str, generation: u64, output: pi::Output<'_>) {
    if let pi::Output::Record(record) = output {
        on_output(shared, key, generation, record);
        return;
    }
    let mut state = shared.lock().unwrap();
    let Some(s) = state.sessions.get_mut(key).filter(|s| {
        !s.forgotten && s.child.as_ref().is_some_and(|c| c.generation == generation)
    }) else { return };
    s.last_activity = now();
    let owner = s.controller_id();
    match output {
        pi::Output::Reply(reply) => {
            let Some(req) = reply.id.as_deref().and_then(|id| s.pi_requests.remove(id)) else { return };
            if s.controller_id() != Some(req.owner) { return; }
            if req.command != reply.command {
                s.pi_response_uncertain = true;
                s.reply_to(req.owner, pi_rpc_error(req.id, &req.command, "Pi replied to a different request."));
            } else if let Some(permit) = s.clients.get(&req.owner)
                .and_then(|viewer| viewer.pi_reply_slots.clone().try_acquire_owned().ok())
            {
                let mut line = json!({"type":"response","id":req.id,"command":reply.command,"success":true}).to_string();
                if let Some(data) = reply.data {
                    line.pop();
                    line.push_str(",\"data\":");
                    line.push_str(data.get());
                    line.push('}');
                }
                line.push('\n');
                s.reply_to(req.owner, ClientOutput::PiReply(line, permit));
            } else {
                s.reply_to(req.owner, pi_rpc_error(req.id, &req.command, "Too many Pi replies are waiting to be delivered. Try again."));
            }
        }
        pi::Output::Unreadable { id, oversized } => {
            let reason = if oversized { "Pi's reply exceeds the 32 MiB limit." } else { "Could not read Pi's reply." };
            if let Some(req) = id.as_deref().and_then(|id| s.pi_requests.remove(id)) {
                // Leave unconfirmed prompt preflight in place. A transport error isn't a Pi rejection.
                s.reply_to(req.owner, pi_rpc_error(req.id, &req.command, reason));
            } else if id.as_deref().is_some_and(|id| id.starts_with(RESTART_RPC_PREFIX)) {
                state.cancel_restart(reason);
                return;
            } else if id.is_none() {
                // This may have been a state event, not a response. There is no
                // reliable way to identify which pending request lost its reply.
                s.pi_response_uncertain = true;
                let pending = std::mem::take(&mut s.pi_requests);
                for req in pending.into_values() {
                    s.reply_to(req.owner, pi_rpc_error(req.id, &req.command, reason));
                }
                state.log(key, reason);
                state.cancel_restart(reason);
                return;
            }
        }
        pi::Output::Record(_) => unreachable!(),
    }
    if s.controller_id() != owner || s.pi_response_uncertain {
        state.cancel_restart(format_args!("{key}: Pi reply or controller changed during restart prepare"));
    }
}

fn on_output(shared: &Shared, key: &str, generation: u64, mut m: Value) {
    let mut state = shared.lock().unwrap();
    let probe = state.restart_probe(key, generation);
    if m["type"] == "pimuxRestartChanged"
        && state.restart.as_ref().is_some_and(|r| {
            m["token"].as_u64() == Some(r.token)
                && r.peers.get(key).is_some_and(|p| p.generation == generation)
                && state.sessions.get(key).is_some_and(|s| s.pi.is_none())
        })
    {
        state.cancel_restart(format_args!(
            "{key}: ACP session changed after the restart checkpoint"
        ));
        return;
    }
    let Server {
        sessions, journal, ..
    } = &mut *state;
    let Some(s) = sessions
        .get_mut(key)
        .filter(|s| s.child.as_ref().is_some_and(|c| c.generation == generation))
    else {
        return;
    };
    if s.forgotten {
        return;
    }
    s.last_activity = now();
    if let Some(pi) = &mut s.pi {
        if pi.private_output(&m) {
            if probe.is_some_and(|token| m["id"] == restart_rpc_id(token, generation)) {
                pi.output(&m, true);
                match pi_restart_file(s, &m) {
                    Ok(file) => state.accept_restart_probe(key, file),
                    Err(error) => state.cancel_restart(error),
                }
            }
            return;
        }
        // An abandoned state snapshot may predate the current owner's state.
        // Still inspect abandoned prompt acknowledgments to settle preflight.
        if m["type"] == "response" && m["command"] == "get_state"
            && !m["id"].as_str().is_some_and(|id| s.pi_requests.contains_key(id))
        {
            return;
        }
        let out = pi.output(&m, s.controller.is_some());
        for item in out {
            s.send(item);
        }
        let starts_work = matches!(
            string(&m, "type"),
            "agent_start"
                | "compaction_start"
                | "auto_compaction_start"
                | "auto_retry_start"
                | "message_start"
                | "queue_update"
        ) || (m["type"] == "extension_ui_request"
            && matches!(
                string(&m, "method"),
                "select" | "confirm" | "input" | "editor"
            ));
        let owner = s.controller_id();
        if m["type"] == "response" {
            if let Some(req) = m["id"].as_str().and_then(|id| s.pi_requests.remove(id)) {
                let reply = if m["command"] == req.command && m["success"].is_boolean() {
                    m["id"] = req.id;
                    m.into()
                } else {
                    s.pi_response_uncertain = true;
                    pi_rpc_error(req.id, &req.command, "Could not read Pi's reply.")
                };
                s.reply_to(req.owner, reply);
            }
        } else {
            let private_to_controller = m["type"] == "extension_ui_request";
            s.publish(m, private_to_controller);
        }
        if starts_work || s.controller_id() != owner || s.pi_response_uncertain {
            state.cancel_restart(format_args!(
                "{key}: Pi work or controller changed during restart prepare"
            ));
        }
        return;
    }
    match string(&m, "type") {
        "pimuxRestartChanged" => return,
        "pimuxRestartFence" => {
            if probe.is_some_and(|token| m["token"].as_u64() == Some(token)) {
                let checkpoint = &m["checkpoint"];
                if checkpoint["busy"] != false
                    || !checkpoint["agentSessionId"].is_string()
                    || s.restart_owner().is_err()
                {
                    state.cancel_restart(format_args!(
                        "{key}: ACP worker did not confirm idle state"
                    ));
                    return;
                }
                let saved = s.acp_checkpoint(checkpoint);
                match journal.save(key, &saved) {
                    Ok(()) => {
                        s.checkpoint = saved;
                        state.accept_restart_probe(key, None);
                    }
                    Err(err) => state.cancel_restart(format_args!(
                        "{key}: could not save ACP restart checkpoint: {err}"
                    )),
                }
            }
            return;
        }
        "pimuxCheckpoint" => {
            let saved = s.acp_checkpoint(&m);
            if let Err(err) = journal.save(key, &saved) {
                eprintln!("pimuxd: checkpoint failed for {key}: {err}");
                s.journal_error = Some(format!("Could not save ACP checkpoint {key}: {err:#}"));
                if let Some(c) = &mut s.child {
                    c.stop();
                }
                s.failed = true;
                s.busy = false;
                s.operation = false;
                s.permissions.clear();
                for msg in s.archived() {
                    s.publish(msg, false);
                }
                state.cancel_restart(format_args!("{key}: could not save ACP checkpoint"));
            } else {
                s.checkpoint = saved;
            }
            return;
        }
        "acpTitle" => {
            s.title = string(&m, "title").to_owned();
            s.busy = m["busy"] == true;
        }
        "acpStatus" => {
            s.acp_ready |= m["ready"] == true;
            s.failed = m["error"].is_string();
        }
        "acpOperation" => s.operation = !string(&m, "message").is_empty(),
        "permission" => { /* ready can replay the same request */ }
        _ => {}
    }
    if m["type"] == "permission" || m["type"] == "permissionClosed" {
        // The worker may replay permissions on ready. Use their identities rather than counting repeats.
        s.permissions.retain(|id| id != &m["id"]);
        if m["type"] == "permission" {
            s.permissions.push(m["id"].clone());
        }
    }
    let permission = m["type"] == "permission" || m["type"] == "permissionClosed";
    let owner = s.controller_id();
    s.publish(m, permission);
    if s.active() || s.failed || s.controller_id() != owner {
        state.cancel_restart(format_args!(
            "{key}: ACP work or controller changed during restart prepare"
        ));
    }
}

fn attach(
    state: &mut Server,
    id: u64,
    key: &str,
    tx: Tx,
    disconnect: oneshot::Sender<()>,
    observe: bool,
    op: &Value,
) -> Result<()> {
    let s = state.sessions.get_mut(key).context("session not found")?;
    if s.forgotten {
        bail!("the previous agent is still stopping; try again shortly");
    }
    let takeover = !observe && s.controller.is_some();
    if takeover {
        if op["takeover"] != true || s.pi.is_none() {
            bail!("session already has a controller");
        }
        s.pi_requests.clear();
        if let Some(old) = s.controller.take().and_then(|c| s.clients.remove(&c.id)) {
            let _ = old.tx.try_send(
                json!({"type":"daemon_exit","error":"This session moved to another window."}).into(),
            );
        }
    }
    let detached_ms = s.detached.map(|since| now().saturating_sub(since));
    if s.pi.is_none() {
        tx.try_send(
            json!({"type":"acp_attached","key":key,"readOnly":observe,"acpBackend":s.acp_backend}).into(),
        )?;
        if s.child.is_none() {
            for m in s.archived() {
                tx.try_send(m.into())?;
            }
        } else {
            s.send(json!({"type":"ready"}));
        }
    } else if observe {
        tx.try_send(json!({"type":"daemon_observing","session":s.list()}).into())?;
    } else if takeover || detached_ms.is_some() {
        s.spare = false;
        for m in
            s.pi.as_mut()
                .unwrap()
                .attach(op["policy"].as_str(), detached_ms.unwrap_or_default())
        {
            tx.try_send(m.into())?;
        }
    }
    if !observe {
        let can_reveal = op["canReveal"] == true;
        // A restored VS Code tab can attach before the window claims the reconnect request.
        if can_reveal
            && s.reconnect_until
                .is_some_and(|until| Instant::now() < until)
        {
            tx.try_send(json!({"type":"daemon_reveal"}).into())?;
        }
        s.controller = Some(Controller {
            id,
            can_reveal,
            can_prepare_restart: op["canPrepareRestart"] == true,
        });
        s.reconnect_until = None;
        s.detached = None;
        s.held_work = false;
        s.detached_work = false;
    }
    s.clients.insert(
        id,
        Viewer {
            tx,
            _disconnect: disconnect,
            pi_reply_slots: Arc::new(tokio::sync::Semaphore::new(2)),
        },
    );
    state.log(
        key,
        if observe {
            "observer attached"
        } else {
            "controller attached"
        },
    );
    Ok(())
}

fn open(shared: &Shared, state: &mut Server, op: &Value) -> Result<String> {
    let acp = op["op"] == "acp_open";
    let cwd = string(op, "cwd");
    let args = args(op)?;
    if !acp {
        if let Some(s) = state
            .sessions
            .values()
            .find(|s| s.pi.as_ref().is_some_and(|p| p.key_matches(&args, cwd)))
        {
            return Ok(s.key.clone());
        }
    }
    if state.sessions.len() >= MAX_SESSIONS {
        bail!("pimuxd session limit reached");
    }
    state.seq += 1;
    let key = if acp {
        string(op, "key").to_owned()
    } else {
        format!("p-{}-{}", now(), state.seq)
    };
    if !valid_key(&key) || state.sessions.contains_key(&key) {
        bail!("invalid or duplicate session key");
    }
    let pi = (!acp).then(|| PiSession::new(&args, cwd, string(op, "policy")));
    let mut s = Session::new(key.clone(), cwd.into(), pi);
    if acp {
        s.acp_backend = acp_backend(op);
    } else {
        s.spare = op["spare"] == true;
    }
    s.child = Some(spawn_child(shared, &key, state.seq, op, acp, None)?);
    state.sessions.insert(key.clone(), s);
    state.log(&key, "agent process started");
    Ok(key)
}

async fn connection(shared: Shared, sock: UnixStream, id: u64) -> Result<()> {
    let (read, mut write) = sock.into_split();
    let mut reader = BufReader::new(read);
    let mut line = Vec::new();
    if !tokio::time::timeout(Duration::from_secs(10), record(&mut reader, &mut line)).await?? {
        return Ok(());
    }
    let op: Value = serde_json::from_slice(&line)?;
    line.clear();
    let kind = string(&op, "op");
    let key = string(&op, "key");
    if kind == "restart_idle" {
        let attempt = shared.lock().unwrap().begin_restart(&op["pid"], id);
        let result = match attempt {
            Ok((token, mut done)) => match tokio::time::timeout(RESTART_TIMEOUT, &mut done).await {
                Ok(result) => {
                    result.unwrap_or_else(|_| Err(anyhow::anyhow!("idle restart was cancelled")))
                }
                Err(_) => {
                    {
                        let mut state = shared.lock().unwrap();
                        if state.restart.as_ref().is_some_and(|r| r.token == token) {
                            state.cancel_restart("idle restart timed out");
                        }
                    }
                    done.await
                        .unwrap_or_else(|_| Err(anyhow::anyhow!("idle restart was cancelled")))
                }
            },
            Err(error) => Err(error),
        };
        let response = match result {
            Ok(()) => json!({"ok":true}),
            Err(error) => json!({"ok":false,"error":error.to_string()}),
        };
        let written = write.write_all(format!("{response}\n").as_bytes()).await;
        shared.lock().unwrap().restart_notice_written(id, None);
        return Ok(written?);
    }
    let (tx, mut rx) = mpsc::channel::<ClientOutput>(QUEUE);
    let (disconnect, mut stopped) = oneshot::channel();
    let result: Result<String> = (|| {
        let mut state = shared.lock().unwrap();
        if (state.restart.is_some() || state.restart_commit.is_some())
            && matches!(
                kind,
                "open"
                    | "pi_attach"
                    | "acp_open"
                    | "acp_attach"
                    | "acp_observe"
                    | "observe"
                    | "stop"
                    | "kill"
                    | "shutdown"
            )
        {
            bail!("{RESTART_IN_PROGRESS}");
        }
        if state.shutdown
            && matches!(
                kind,
                "open" | "pi_attach" | "acp_open" | "acp_attach" | "acp_observe" | "observe"
            )
        {
            bail!("daemon is stopping");
        }
        match kind {
            "open" | "acp_open" => {
                let key = open(&shared, &mut state, &op)?;
                attach(&mut state, id, &key, tx.clone(), disconnect, false, &op)?;
                Ok(key)
            }
            "pi_attach" => {
                let s = state
                    .sessions
                    .get(key)
                    .filter(|s| s.pi.is_some())
                    .context("Pi session not found")?;
                if s.controller.is_some() {
                    bail!("session already has a controller");
                }
                if s.detached.is_none() {
                    bail!("Pi session is not detached");
                }
                attach(&mut state, id, key, tx.clone(), disconnect, false, &op)?;
                Ok(key.to_owned())
            }
            "acp_attach" | "acp_observe" | "observe" => {
                if kind != "observe" && !state.sessions.get(key).is_some_and(|s| s.pi.is_none()) {
                    bail!("ACP session not found");
                }
                attach(
                    &mut state,
                    id,
                    key,
                    tx.clone(),
                    disconnect,
                    kind != "acp_attach",
                    &op,
                )?;
                Ok(key.to_owned())
            }
            _ => {
                let answer = match kind {
                    "list" | "hello" => {
                        let mut answer = json!({"protocol":PROTOCOL,"minProtocol":PROTOCOL,"version":env!("CARGO_PKG_VERSION"),
                            "pid":std::process::id(),"sessions":state.sessions.values().map(Session::list).collect::<Vec<_>>(),
                            "finished":state.finished,"canNavigate":true,"canRestartIdle":true,"canMarkSpare":true});
                        if let ("list", Some(cwds)) = (kind, op["reconnectCwds"].as_array()) {
                            let cwds = cwds
                                .iter()
                                .filter_map(Value::as_str)
                                .filter_map(normalize_cwd)
                                .collect();
                            let now = Instant::now();
                            let reconnect: Vec<_> = state
                                .sessions
                                .values_mut()
                                .filter_map(|s| s.take_reconnect(&cwds, now))
                                .collect();
                            if !reconnect.is_empty() {
                                answer["reconnect"] = json!(reconnect);
                            }
                        }
                        answer
                    }
                    "reveal" => {
                        let status = state
                            .sessions
                            .get_mut(key)
                            .map_or("unavailable", |s| s.reveal(op["reconnect"] == true));
                        json!({"status":status})
                    }
                    "inspect" => {
                        let s = state.sessions.get(key).context("session not found")?;
                        json!({"session":s.list(),"messages":s.checkpoint["messages"],"interrupted":s.child.is_none()&&s.checkpoint["busy"]==true})
                    }
                    "logs" => {
                        json!({"entries":state.logs.iter().filter(|(k,_)|k==key).map(|(_,m)|m).collect::<Vec<_>>()})
                    }
                    "stop" => {
                        let s = state.sessions.get_mut(key).context("session not found")?;
                        if let Some(c) = &mut s.child {
                            c.stop();
                        }
                        json!({"ok":true})
                    }
                    "kill" => {
                        state.remove(key)?;
                        json!({"ok":true})
                    }
                    "ack" => {
                        if let Some(files) = op["files"].as_array() {
                            state.finished.retain(|m| !files.contains(&m["file"]));
                        }
                        json!({})
                    }
                    "shutdown" => {
                        if op["force"] != true && state.sessions.values().any(|s| s.child.is_some())
                        {
                            bail!("live sessions exist. Stop them or use shutdown --force");
                        }
                        state.shutdown = true;
                        json!({"ok":true})
                    }
                    _ => bail!("unknown operation"),
                };
                tx.try_send(answer.into())?;
                Ok(String::new())
            }
        }
    })();
    let key = match result {
        Ok(key) => key,
        Err(e) => {
            let msg = if matches!(kind, "open" | "pi_attach") {
                json!({"type":"daemon_exit","error":e.to_string()})
            } else if kind.starts_with("acp_") {
                let missing_agent = kind == "acp_open"
                    && e.downcast_ref::<io::Error>().is_some_and(|err| err.kind() == io::ErrorKind::NotFound);
                if missing_agent {
                    json!({"type":"acp_attachError","message":"Install the agent or set the command in its ACP profile to the full path to the executable.","details":format!("{e:#}")})
                } else {
                    json!({"type":"acp_attachError","message":e.to_string()})
                }
            } else {
                json!({"error":e.to_string()})
            };
            write.write_all(format!("{msg}\n").as_bytes()).await?;
            return Ok(());
        }
    };
    drop(tx);
    if key.is_empty() {
        if let Some(msg) = rx.recv().await {
            msg.write(&mut write).await?;
        }
        return Ok(());
    }
    let writer = async {
        while let Some(m) = rx.recv().await {
            let token = match &m {
                ClientOutput::Record(value) if value["type"] == "daemon_restarting" => value["token"].as_u64(),
                _ => None,
            };
            m.write(&mut write).await?;
            if let Some(token) = token {
                shared.lock().unwrap().restart_notice_written(id, Some(token));
            }
        }
        Ok::<(), io::Error>(())
    };
    let receive = async {
        while record(&mut reader, &mut line).await? {
            let m = serde_json::from_slice::<Value>(&line);
            line.clear();
            if let Ok(m) = m {
                if !input(&shared, &key, id, &m) {
                    break;
                }
            } else {
                let mut state = shared.lock().unwrap();
                if state.sessions.get(&key).and_then(Session::controller_id) == Some(id) {
                    state.cancel_restart(format_args!("{key}: owner input during restart prepare"));
                }
            }
        }
        Ok::<(), io::Error>(())
    };
    tokio::select! { _=writer=>{}, _=receive=>{}, _=&mut stopped=>{} }
    let mut state = shared.lock().unwrap();
    state.restart_notice_written(id, None);
    if state.sessions.get(&key).and_then(Session::controller_id) == Some(id) {
        state.cancel_restart(format_args!(
            "{key}: controller disconnected during restart prepare"
        ));
    }
    if let Some(s) = state.sessions.get_mut(&key) {
        s.clients.remove(&id);
        if s.controller_id() == Some(id) {
            s.controller = None;
            s.pi_requests.clear();
            s.detached = Some(now());
            s.detached_work = s.active();
            if let Some(pi) = &mut s.pi {
                for item in pi.detached() {
                    s.send(item);
                }
            }
            state.log(&key, "controller detached");
        }
    }
    Ok(())
}

fn input(shared: &Shared, key: &str, id: u64, m: &Value) -> bool {
    let mut state = shared.lock().unwrap();
    if state.shutdown {
        // Keep the writer alive to flush daemon_restarting.
        return state.restart_commit.is_some();
    }
    let Some(s) = state.sessions.get(key) else {
        return false;
    };
    if s.controller_id() != Some(id) {
        return s.clients.contains_key(&id);
    }
    let kind = string(m, "type");
    if kind == "daemon_restart_vote" {
        state.restart_vote(key, id, m);
        return true;
    }
    let preparing = state.restart.is_some();
    if preparing {
        state.cancel_restart(format_args!("{key}: owner input during restart prepare"));
    }
    let s = state.sessions.get_mut(key).unwrap();
    if preparing && kind == "acp_relaunch" {
        s.publish(json!({"type":"error","message":RESTART_IN_PROGRESS}), true);
        return true;
    }
    if s.pi.is_some()
        && m["id"]
            .as_str()
            .is_some_and(|id| id.starts_with(RESTART_RPC_PREFIX))
    {
        s.publish(
            json!({"type":"error","message":"This RPC id is reserved for the daemon."}),
            true,
        );
        return true;
    }
    match kind {
        "daemon_set_spare" if s.pi.is_some() => {
            if let Some(spare) = m["spare"].as_bool() {
                s.spare = spare;
            }
            return true;
        }
        "daemon_kill" | "acp_close" => {
            let _ = state.remove(key);
            return false;
        }
        "daemon_detach" => {
            s.held_work = m["keep"] == true;
            return false;
        }
        "acp_relaunch" if s.pi.is_none() && s.child.is_none() && s.journal_error.is_none() => {
            let mut op = m.clone();
            op["cwd"] = json!(s.cwd);
            let backend = acp_backend(&op);
            let same_backend = s.acp_backend["fingerprint"] == backend["fingerprint"];
            if op["restoreContext"] == true && (!same_backend || !s.can_restore_context()) {
                s.publish(json!({"type":"error","message":"The saved agent does not match this profile. Start without earlier context."}), true);
                return true;
            }
            let recovery = json!({"title":s.title,"messages":s.checkpoint["messages"].as_array().cloned().unwrap_or_default(),
                "agentSessionId":if op["restoreContext"] == true {s.checkpoint["agentSessionId"].clone()} else {Value::Null},"interrupted":s.checkpoint["busy"]==true});
            state.seq += 1;
            let result = spawn_child(shared, key, state.seq, &op, true, Some(recovery));
            let s = state.sessions.get_mut(key).unwrap();
            match result {
                Ok(c) => {
                    s.child = Some(c);
                    s.failed = false;
                    s.acp_ready = false;
                    s.acp_backend = backend;
                    s.publish(
                        json!({"type":"acpBackend","acpBackend":s.acp_backend}),
                        false,
                    );
                    state.log(key, "agent reopened from journal");
                }
                Err(e) => s.publish(json!({"type":"error","message":e.to_string()}), true),
            };
            return true;
        }
        "ready" if s.pi.is_none() && s.child.is_none() => {
            for m in s.archived() {
                s.publish(m, false);
            }
            return true;
        }
        _ => {}
    }
    if s.pi.is_some() && kind != "extension_ui_response" {
        if s.pi_requests.len() >= MAX_PI_REQUESTS {
            s.reply_to(id, pi_rpc_error(m["id"].clone(), kind, "Too many Pi requests are pending. Try again."));
            return true;
        }
        state.seq += 1;
        let wire_id = format!("{}{}", pi::RPC_PREFIX, state.seq);
        let s = state.sessions.get_mut(key).unwrap();
        let mut record = m.clone();
        record["id"] = json!(wire_id);
        let preflight = json!({"type":kind,"id":wire_id});
        if s.send(record) {
            s.pi.as_mut().unwrap().record_input(&preflight);
            s.pi_requests.insert(wire_id, PendingPiRpc { owner: id, id: m["id"].clone(), command: kind.to_owned() });
        } else {
            s.reply_to(id, pi_rpc_error(m["id"].clone(), kind, "Pi could not accept the request. Try again."));
        }
        return true;
    }
    let records = if let Some(pi) = &mut s.pi {
        pi.client(m)
    } else {
        vec![m.clone()]
    };
    for record in records {
        if !s.send(record) {
            if s.pi.is_none() && kind == "prompt" {
                acp::reject_prompt(m, "The agent could not accept the message. Try again.", &mut |item| s.publish(item, true));
            } else {
                s.publish(json!({"type":"error","message":"The agent could not accept the request. Try again."}), true);
            }
            break;
        }
    }
    true
}

pub async fn serve(dir: PathBuf) -> Result<()> {
    fs::create_dir_all(&dir)?;
    let stat = fs::symlink_metadata(&dir)?;
    if !stat.is_dir() || stat.uid() != unsafe { libc::geteuid() } {
        bail!("daemon directory must belong to this user");
    }
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dir.join("pimuxd.lock"))?;
    use std::os::fd::AsRawFd;
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        bail!("another pimuxd is starting or running");
    }
    let path = dir.join("daemon.sock");
    if path.symlink_metadata().is_ok() {
        match UnixStream::connect(&path).await {
            Ok(_) => bail!("another daemon already owns the socket"),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::ConnectionRefused | io::ErrorKind::NotFound
                ) => {}
            Err(e) => return Err(e).context("could not check the existing daemon socket"),
        }
        use std::os::unix::fs::FileTypeExt;
        if !fs::symlink_metadata(&path)?.file_type().is_socket() {
            bail!("not a socket: {}", path.display());
        }
        fs::remove_file(&path)?;
    }
    let journal = Journal::new(&dir)?;
    let mut sessions = HashMap::new();
    for v in journal.load()? {
        let key = string(&v, "key").to_owned();
        let mut s = Session::new(key.clone(), string(&v, "cwd").into(), None);
        s.acp_backend = v["acpBackend"].clone();
        s.started = v["startedAt"].as_u64().unwrap_or_else(now);
        s.detached = Some(now());
        s.failed = true;
        s.title = string(&v, "title").into();
        s.checkpoint = v;
        sessions.insert(key, s);
    }
    let socket = UnixListener::bind(&path)?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    let shared = Arc::new(Mutex::new(Server {
        sessions,
        journal,
        seq: 0,
        logs: VecDeque::new(),
        finished: Vec::new(),
        shutdown: false,
        restart: None,
        restart_commit: None,
    }));
    let gate = Arc::new(tokio::sync::Semaphore::new(MAX_CONNECTIONS));
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let mut id = 0;
    loop {
        tokio::select! {
            result=socket.accept()=>{
                let (sock,_)=result?;let Ok(permit)=gate.clone().try_acquire_owned() else {continue;};
                let shared=shared.clone();id+=1;
                tokio::spawn(async move{let _permit=permit;let _=connection(shared,sock,id).await;});
            }
            _=term.recv()=>break,
            _=tokio::signal::ctrl_c()=>break,
            _=tick.tick()=>{
                let mut s=shared.lock().unwrap();
                if s.shutdown {
                    if s.restart_commit.as_ref().is_none_or(|c| c.pending_writes.is_empty() || Instant::now() >= c.deadline) { break; }
                    continue;
                }
                s.finished.retain(|f|now().saturating_sub(f["finishedAt"].as_u64().unwrap_or(0))<259_200_000);
                let instant = Instant::now();
                for session in s.sessions.values_mut() {
                    if session.reconnect_until.is_some_and(|until| instant >= until) {
                        session.reconnect_until = None;
                    }
                    if session.controller.is_none() && !session.busy && !session.operation && session.permissions.is_empty()
                        && !session.pi.as_ref().is_some_and(|p| p.busy() || p.waiting() > 0) && session.child.is_some() &&
                        session.detached.is_some_and(|t|now().saturating_sub(t.max(session.last_activity))>=if session.pi.is_some(){60_000}else{IDLE_MS}) {
                        if let Some(child)=&mut session.child { child.stop(); }
                    }
                }
            }
        }
    }
    drop(socket);
    {
        let mut state = shared.lock().unwrap();
        state.cancel_restart("daemon is stopping");
        state.shutdown = true;
        for s in state.sessions.values_mut() {
            if let Some(c) = &mut s.child {
                c.stop();
            }
        }
    }
    while shared
        .lock()
        .unwrap()
        .sessions
        .values()
        .any(|s| s.child.is_some())
    {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    fs::remove_file(&path)?;
    Ok(())
}
