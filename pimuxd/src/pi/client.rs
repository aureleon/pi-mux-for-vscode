use crate::{
    agent::{ChildInput, Launch},
    jsonl::MAX_LINE,
};
use serde::{de::{IgnoredAny, MapAccess, Visitor}, Deserialize};
use serde_json::{value::RawValue, Value};
use std::io;
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt},
    process::{ChildStdin, Command},
    sync::{mpsc, oneshot},
};

pub(crate) const RPC_PREFIX: &str = "pimuxd-rpc:";

#[derive(Deserialize)]
pub(crate) struct Reply<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    pub id: Option<String>,
    pub command: &'a str,
    pub success: bool,
    #[serde(borrow)]
    pub data: Option<&'a RawValue>,
}

pub(crate) enum Output<'a> {
    Record(Value),
    Reply(Reply<'a>),
    Unreadable { id: Option<String>, oversized: bool },
}

pub(crate) fn command(launch: &Launch) -> Command {
    launch.command(&["--mode", "rpc"])
}

fn output(line: &[u8]) -> Output<'_> {
    // Try the normal path only after checking for the two opaque replies.
    // RawValue scans JSON iteratively without building a recursive Value.
    if let Ok(reply) = serde_json::from_slice::<Reply>(line) {
        if reply.kind == "response" && reply.success
            && matches!(reply.command, "get_tree" | "get_messages")
        {
            return Output::Reply(reply);
        }
    }
    serde_json::from_slice(line).map_or_else(|_| unreadable(line, false), Output::Record)
}

fn unreadable(line: &[u8], oversized: bool) -> Output<'_> {
    // Pi writes response metadata before data. Recover the wire id without
    // parsing a truncated or over-nested payload.
    struct Header<'a>(&'a mut Option<String>);
    impl<'de> Visitor<'de> for Header<'_> {
        type Value = ();
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("Pi response metadata")
        }
        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<(), M::Error> {
            let mut response = false;
            let mut id = None;
            while let Some(key) = map.next_key::<String>()? {
                match key.as_str() {
                    "id" => id = map.next_value::<Option<String>>()?,
                    "type" => response = map.next_value::<&str>()? == "response",
                    "data" => break,
                    _ => { map.next_value::<IgnoredAny>()?; }
                }
                if response && id.is_some() {
                    *self.0 = id;
                    break;
                }
            }
            Ok(())
        }
    }
    let mut id = None;
    let _ = serde::Deserializer::deserialize_map(&mut serde_json::Deserializer::from_slice(line), Header(&mut id));
    Output::Unreadable { id, oversized }
}

// Drain oversized records to the newline so the next RPC still works. Keep the
// guard until the whole record is read, including across shutdown selection.
async fn read_output(
    reader: &mut (impl AsyncBufRead + Unpin),
    line: &mut Vec<u8>,
    limit: usize,
) -> io::Result<Option<bool>> {
    let mut oversized = false;
    loop {
        let part = reader.fill_buf().await?;
        if part.is_empty() {
            return Ok((oversized || !line.is_empty()).then_some(oversized));
        }
        let end = part.iter().position(|&b| b == b'\n');
        let len = end.map_or(part.len(), |i| i + 1);
        if !oversized {
            if line.len() + len > limit {
                oversized = true;
                line.truncate(4096);
            } else {
                line.extend_from_slice(&part[..len]);
            }
        }
        reader.consume(len);
        if end.is_some() {
            return Ok(Some(oversized));
        }
    }
}

pub(crate) async fn run(
    mut stdin: ChildStdin,
    stdout: &mut (impl AsyncBufRead + Unpin),
    mut input: mpsc::Receiver<ChildInput>,
    stop: &mut oneshot::Receiver<()>,
    mut emit: impl FnMut(Output<'_>),
) {
    let writer = tokio::spawn(async move {
        while let Some(ChildInput::Record(rec)) = input.recv().await {
            if stdin.write_all(format!("{rec}\n").as_bytes()).await.is_err() {
                break;
            }
        }
    });
    let mut line = Vec::new();
    loop {
        tokio::select! {
            _ = &mut *stop => break,
            next = read_output(stdout, &mut line, MAX_LINE) => {
                match next {
                    Ok(Some(true)) => emit(unreadable(&line, true)),
                    Ok(Some(false)) => emit(output(&line)),
                    _ => break,
                }
                line.clear();
            }
        }
    }
    writer.abort();
}
