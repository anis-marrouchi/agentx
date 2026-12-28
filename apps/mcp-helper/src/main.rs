//! The light helper (#3811): started with each agent run in place of
//! `agentx serve --stdio`. It holds no tools. Each MCP message on stdin goes
//! to the daemon's POST /mcp/rpc and every line of the answer to stdout.
//!
//!   agentx-mcp-helper --daemon <host:port> --cwd <install> -- <node helper command...>
//!
//! When the daemon does not take its calls at the start (an older daemon, the
//! setting off, another install), it becomes the Node helper instead.

use std::env;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::os::unix::process::CommandExt;
use std::process::{exit, Command};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

/// Keep in step with CALLER_ENV_KEYS in src/mcp/caller.ts (a test compares them).
const CALLER_ENV_KEYS: [&str; 9] = [
    "AGENTX_AGENT_ID",
    "AGENTX_TASK_ID",
    "AGENTX_CHANNEL",
    "AGENTX_CHAT_ID",
    "CLAUDE_CODE_SESSION_ID",
    "AGENTX_MCP_TOOLS",
    "AGENTX_MCP_START_TOOLS",
    "AGENTX_SITUATION_TOOL",
    "AGENTX_SOURCES_TOOL",
];

const PING: &str = r#"{"jsonrpc":"2.0","id":0,"method":"ping"}"#;
/// How long a call waits for a daemon that is restarting.
const RESTART_WAIT: Duration = Duration::from_secs(30);

fn json_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The raw `id` of a request: the top-level "id" value, when the message also
/// has a top-level "method". None for a notification or an answer.
fn request_id(msg: &str) -> Option<&str> {
    let b = msg.as_bytes();
    let (mut depth, mut i) = (0, 0);
    let (mut id, mut method) = (None, false);
    while i < b.len() {
        match b[i] {
            b'{' | b'[' => depth += 1,
            b'}' | b']' => depth -= 1,
            b'"' => {
                let end = string_end(b, i)?;
                let mut v = end;
                while v < b.len() && b[v].is_ascii_whitespace() {
                    v += 1;
                }
                if depth == 1 && b.get(v) == Some(&b':') {
                    v += 1;
                    while v < b.len() && b[v].is_ascii_whitespace() {
                        v += 1;
                    }
                    match &msg[i + 1..end - 1] {
                        "method" => method = true,
                        "id" => {
                            let stop = if b.get(v) == Some(&b'"') {
                                string_end(b, v)?
                            } else {
                                v + b[v..].iter().position(|c| matches!(c, b',' | b'}') || c.is_ascii_whitespace())?
                            };
                            id = Some(&msg[v..stop]);
                        }
                        _ => {}
                    }
                    // On to the value, which may itself be a string.
                    i = if b.get(v) == Some(&b'"') { string_end(b, v)? } else { v };
                    continue;
                }
                i = end;
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    if method { id } else { None }
}

/// The index just past the string that opens at `start`.
fn string_end(b: &[u8], start: usize) -> Option<usize> {
    let mut i = start + 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'"' => return Some(i + 1),
            _ => i += 1,
        }
    }
    None
}

struct Daemon {
    addr: String,
    /// The body up to the message: the same for every call of this run.
    head: String,
}

enum Fail {
    /// Nothing reached the daemon.
    Unreached(String),
    /// The call was sent, so it may have been carried out.
    Lost(String),
    Refused(String),
}

impl Daemon {
    fn new(addr: String, cwd: &str) -> Self {
        let vars: Vec<String> = CALLER_ENV_KEYS
            .iter()
            .filter_map(|k| env::var(k).ok().map(|v| format!("{}:{}", json_string(k), json_string(&v))))
            .collect();
        let head = format!("{{\"cwd\":{},\"env\":{{{}}},\"message\":", json_string(cwd), vars.join(","));
        Daemon { addr, head }
    }

    fn connect(&self) -> io::Result<TcpStream> {
        let mut last = io::Error::new(io::ErrorKind::NotFound, "no address");
        for a in self.addr.to_socket_addrs()? {
            match TcpStream::connect_timeout(&a, Duration::from_secs(5)) {
                Ok(s) => return Ok(s),
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    /// One call; `line` gets each line of the answer as it comes.
    fn call(&self, msg: &str, probe: bool, mut line: impl FnMut(&str)) -> Result<(), Fail> {
        let mut s = self.connect().map_err(|e| Fail::Unreached(e.to_string()))?;
        if probe {
            let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
        }
        let body = format!("{}{}}}", self.head, json_string(msg));
        // HTTP/1.0: the answer is not cut in chunks and ends when it closes.
        let head = format!(
            "POST /mcp/rpc HTTP/1.0\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
            self.addr,
            body.len()
        );
        let lost = |e: io::Error| Fail::Lost(e.to_string());
        s.write_all(head.as_bytes()).map_err(lost)?;
        s.write_all(body.as_bytes()).map_err(lost)?;
        let mut r = BufReader::new(s);
        let mut status = String::new();
        r.read_line(&mut status).map_err(lost)?;
        if status.is_empty() {
            return Err(Fail::Lost("the daemon closed the call".into()));
        }
        loop {
            let mut h = String::new();
            if r.read_line(&mut h).map_err(lost)? == 0 || h.trim().is_empty() {
                break;
            }
        }
        if status.split_whitespace().nth(1) != Some("200") {
            return Err(Fail::Refused(status.trim().to_string()));
        }
        loop {
            let mut l = String::new();
            if r.read_line(&mut l).map_err(lost)? == 0 {
                return Ok(());
            }
            if !l.trim().is_empty() {
                line(l.trim_end());
            }
        }
    }

    fn pass_on(&self, msg: &str) {
        let id = request_id(msg);
        let started = Instant::now();
        let mut answered = false;
        let result = loop {
            let r = self.call(msg, false, |l| {
                // A tool's question to its user is not the answer.
                answered = request_id(l).is_none();
                print_line(l);
            });
            match r {
                Err(Fail::Unreached(_)) if started.elapsed() < RESTART_WAIT => thread::sleep(Duration::from_millis(500)),
                r => break r,
            }
        };
        let Some(id) = id else { return };
        if answered {
            return;
        }
        let why = match result {
            Err(Fail::Unreached(e)) => format!("the AgentX daemon could not be reached ({e}); nothing was done."),
            Err(Fail::Refused(e)) => format!("the AgentX daemon refused the call ({e}); nothing was done."),
            Err(Fail::Lost(e)) => format!("the AgentX daemon stopped before it answered ({e}). The call may have been carried out: check before you repeat it."),
            Ok(()) => "the AgentX daemon gave no answer. The call may have been carried out: check before you repeat it.".into(),
        };
        print_line(&format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"error\":{{\"code\":-32000,\"message\":{}}}}}", json_string(&why)));
    }
}

fn print_line(l: &str) {
    let mut out = io::stdout().lock();
    // The client is gone: nobody is left to answer.
    if writeln!(out, "{l}").and_then(|_| out.flush()).is_err() {
        exit(0);
    }
}

/// The next message: a line, or a body behind a Content-Length header.
fn next_message(input: &mut impl BufRead) -> io::Result<Option<String>> {
    loop {
        let mut l = String::new();
        if input.read_line(&mut l)? == 0 {
            return Ok(None);
        }
        if let Some(n) = l.strip_prefix("Content-Length:").and_then(|n| n.trim().parse::<usize>().ok()) {
            loop {
                let mut h = String::new();
                if input.read_line(&mut h)? == 0 || h.trim().is_empty() {
                    break;
                }
            }
            let mut body = vec![0; n];
            input.read_exact(&mut body)?;
            return Ok(Some(String::from_utf8_lossy(&body).into_owned()));
        }
        if !l.trim().is_empty() {
            return Ok(Some(l.trim().to_string()));
        }
    }
}

fn main() {
    let (mut addr, mut cwd, mut node) = (String::new(), String::new(), Vec::new());
    let mut args = env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--daemon" => addr = args.next().unwrap_or_default(),
            "--cwd" => cwd = args.next().unwrap_or_default(),
            "--" => node = args.by_ref().collect(),
            _ => {
                eprintln!("[agentx-mcp-helper] unknown option {a}");
                exit(2);
            }
        }
    }

    let daemon = Daemon::new(addr, &cwd);
    // A run pointed at another daemon keeps the Node helper, which knows how
    // to reach it. The probe is a ping, so it changes nothing.
    let ready = env::var_os("AGENTX_DAEMON_URL").is_none() && {
        let mut pong = false;
        daemon.call(PING, true, |_| pong = true).is_ok() && pong
    };
    if !ready {
        let Some((program, rest)) = node.split_first() else {
            eprintln!("[agentx-mcp-helper] the daemon does not take calls and no Node helper was given");
            exit(1);
        };
        eprintln!("[agentx-mcp-helper] the daemon does not take calls here; using the Node helper");
        let e = Command::new(program).args(rest).exec();
        eprintln!("[agentx-mcp-helper] {program}: {e}");
        exit(1);
    }

    let daemon = Arc::new(daemon);
    let mut input = io::stdin().lock();
    // Calls run side by side, as in the Node helper: one can take minutes.
    while let Ok(Some(msg)) = next_message(&mut input) {
        let d = Arc::clone(&daemon);
        let run = move || d.pass_on(&msg);
        if thread::Builder::new().stack_size(128 * 1024).spawn(run).is_err() {
            eprintln!("[agentx-mcp-helper] could not start a call");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_id_of_a_request_only() {
        assert_eq!(request_id(r#"{"jsonrpc":"2.0","id":7,"method":"ping"}"#), Some("7"));
        assert_eq!(request_id(r#"{"method":"x","params":{"id":1},"id" : "a\"b"}"#), Some(r#""a\"b""#));
        assert_eq!(request_id(r#"{"method":"x","params":{"id":1}}"#), None);
        assert_eq!(request_id(r#"{"id":"elicit-1","result":{"method":"x"}}"#), None);
        assert_eq!(request_id(r#"{"a":"id","method":"id","id":3}"#), Some("3"));
        assert_eq!(request_id("not json"), None);
    }

    #[test]
    fn escapes_what_json_needs() {
        assert_eq!(json_string("a\"b\\c\nd é"), r#""a\"b\\c\u000ad é""#);
    }

    #[test]
    fn reads_both_framings() {
        let mut i = io::Cursor::new("{\"a\":1}\n\nContent-Length: 4\r\n\r\n{\"b\"{\"c\":2}\n");
        assert_eq!(next_message(&mut i).unwrap().unwrap(), "{\"a\":1}");
        assert_eq!(next_message(&mut i).unwrap().unwrap(), "{\"b\"");
        assert_eq!(next_message(&mut i).unwrap().unwrap(), "{\"c\":2}");
        assert!(next_message(&mut i).unwrap().is_none());
    }
}
