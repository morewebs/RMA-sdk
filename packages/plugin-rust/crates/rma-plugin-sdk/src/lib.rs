//! Zero-async, lightweight JSON-RPC 2.0 stdio SDK for RMA process plugins.
//!
//! Speaks protocol version 1 over newline-delimited JSON on stdin/stdout:
//! - Handles `initialize`, `settings/changed`, `tools/call`, `ui/request`, and
//!   the hooks `chat/turn_start`, `chat/turn_end`, `chat/session_start`,
//!   `chat/tool_start` and `chat/tool_end`.
//! - Supports `log` notifications and bidirectional `chats/*` host callbacks
//!   (`chats/list`, `chats/read`, `chats/start`, `chats/prompt`, `chats/stop`).
//! - Exits cleanly when stdin closes (RMA's daemon shutdown signal).
//!
//! The serve loop is single threaded: one request is handled at a time, and the
//! next line is not read until the handler returns. A slow
//! [`PluginHandler::on_turn_end`] therefore delays the next message's
//! [`PluginHandler::on_turn_start`] (RMA waits 8 seconds for it) as well as any
//! tool call. Hand slow work to a thread of your own and return. The tool hooks
//! are the most sensitive to this: the agent waits for each, 6 seconds at most.
//!
//! For the same reason `call/cancelled` cannot stop a call that is running: the
//! handler is not told, and RMA drops the late answer, so keep a tool's work
//! inside its `timeout_secs`. A call that waits while a handler is in
//! [`Host::call`] is dropped if its cancel arrives in that time: it is not run
//! and not answered. Otherwise a waiting call still runs, because its cancel is
//! read after it.

use std::collections::VecDeque;
use std::io::{self, BufRead, Write};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Map, Value};

pub const PROTOCOL_VERSION: u64 = 1;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct PluginMeta {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub version: Option<String>,
    pub root: String,
    pub data: String,
    pub scope: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct InitializeParams {
    pub protocol: u64,
    pub openremote: String,
    pub plugin: PluginMeta,
    #[serde(default)]
    pub powers: Vec<String>,
    #[serde(default)]
    pub settings: Map<String, Value>,
    pub platform: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ChatContext {
    pub id: String,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub harness: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ToolCall {
    pub name: String,
    #[serde(default)]
    pub arguments: Value,
    pub chat: ChatContext,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct UiRequest {
    pub name: String,
    #[serde(default)]
    pub params: Value,
}

/// The agent that sent a message, when the user did not.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Origin {
    pub kind: String,
    pub chat: String,
    pub title: String,
    #[serde(default)]
    pub report: bool,
    #[serde(default)]
    pub note: bool,
}

/// `chat/turn_start`: a message about to go to the chat's App.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TurnStart {
    pub chat: ChatContext,
    pub turn: u64,
    pub text: String,
    #[serde(default)]
    pub origin: Option<Origin>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnOutcome {
    Completed,
    Interrupted,
    Failed,
}

/// `chat/turn_end`: what was said in a turn that closed.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TurnEnd {
    pub chat: ChatContext,
    pub turn: u64,
    pub outcome: TurnOutcome,
    /// Set when another agent sent what `user` holds.
    #[serde(default)]
    pub origin: Option<Origin>,
    pub user: String,
    pub assistant: String,
}

/// `chat/session_start`: a conversation the plugin has not been told of.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct SessionStart {
    pub chat: ChatContext,
    /// `startup`, `resume`, `clear` or `compact`.
    pub source: String,
}

/// The tool an App's agent calls.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct AppTool {
    /// The App's own name for it.
    pub name: String,
    /// `shell`, `read`, `search`, `fetch`, `edit`, `mcp` or `other`.
    pub kind: String,
    /// The App's own arguments, with `command`, `path`, `url` or `pattern`
    /// under those names when the call has one.
    #[serde(default)]
    pub input: Value,
    /// Set for a subagent's call in every App that says so: its `id` and `type`.
    #[serde(default)]
    pub agent: Option<Value>,
}

/// `chat/tool_start`: a tool call the agent is about to make.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ToolStart {
    pub chat: ChatContext,
    pub turn: u64,
    /// The App's id for the call, the same at both ends.
    pub call: String,
    pub tool: AppTool,
}

/// `chat/tool_end`: what a tool call gave.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ToolEnd {
    pub chat: ChatContext,
    pub turn: u64,
    pub call: String,
    pub tool: AppTool,
    /// The result's text, empty when the App gave none.
    #[serde(deserialize_with = "null_as_empty")]
    pub output: String,
    pub is_error: bool,
    /// Whether the App takes other words in the output's place. False for a
    /// result with more than text, such as a picture, and for the calls listed
    /// under "What differs per App" in `docs/process-plugins.md`. A `context`
    /// still works. Grok takes the pictures off some MCP results first: this is
    /// then true, and a replacement drops them.
    pub can_replace: bool,
}

fn null_as_empty<'de, D: Deserializer<'de>>(value: D) -> Result<String, D::Error> {
    Ok(Option::deserialize(value)?.unwrap_or_default())
}

/// What the agent reads of a finished tool call.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct ToolEndReply {
    /// In the output's place.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// Beside the output.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentItem {
    Text {
        text: String,
    },
    Image {
        data: String,
        #[serde(rename = "mimeType")]
        mime_type: String,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ToolResult {
    pub content: Vec<ContentItem>,
    #[serde(rename = "isError", default)]
    pub is_error: bool,
}

impl ToolResult {
    pub fn text(text: impl Into<String>) -> Self {
        Self {
            content: vec![ContentItem::Text { text: text.into() }],
            is_error: false,
        }
    }

    pub fn json(value: &impl Serialize) -> Self {
        match serde_json::to_string_pretty(value) {
            Ok(s) => Self::text(s),
            Err(err) => Self::error(format!("failed to serialize tool result: {err}")),
        }
    }

    pub fn error(message: impl Into<String>) -> Self {
        Self {
            content: vec![ContentItem::Text {
                text: message.into(),
            }],
            is_error: true,
        }
    }
}

#[derive(Clone, Debug)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

impl RpcError {
    pub fn method_not_found(msg: impl Into<String>) -> Self {
        Self {
            code: -32601,
            message: msg.into(),
        }
    }

    pub fn invalid_params(msg: impl Into<String>) -> Self {
        Self {
            code: -32602,
            message: msg.into(),
        }
    }

    pub fn internal(msg: impl Into<String>) -> Self {
        Self {
            code: -32000,
            message: msg.into(),
        }
    }
}

/// Bridge for writing logs and calling RMA's `chats/*` methods back over stdio.
pub struct Host<'a, R: BufRead, W: Write> {
    reader: &'a mut R,
    writer: &'a mut W,
    pending_inbound: &'a mut VecDeque<Value>,
    next_id: &'a mut u64,
}

impl<'a, R: BufRead, W: Write> Host<'a, R, W> {
    pub fn log(&mut self, level: &str, message: &str) -> io::Result<()> {
        write_json_line(
            self.writer,
            &json!({
                "jsonrpc": "2.0",
                "method": "log",
                "params": { "level": level, "message": message }
            }),
        )
    }

    /// Invoke a host method on the RMA daemon (e.g. `chats/list`, `chats/start`).
    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, RpcError> {
        let req_id = format!("plugin-{}", *self.next_id);
        *self.next_id += 1;
        write_json_line(
            self.writer,
            &json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "method": method,
                "params": params
            }),
        )
        .map_err(|e| RpcError::internal(format!("failed to send {method}: {e}")))?;

        let mut line = String::new();
        loop {
            line.clear();
            let n = self.reader.read_line(&mut line).map_err(|e| {
                RpcError::internal(format!("failed reading reply for {method}: {e}"))
            })?;
            if n == 0 {
                return Err(RpcError::internal(
                    "RMA closed stdin while waiting for reply",
                ));
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            let is_reply = msg.get("method").is_none()
                && msg.get("id").and_then(Value::as_str) == Some(req_id.as_str());
            if is_reply {
                if let Some(err) = msg.get("error") {
                    let code = err.get("code").and_then(Value::as_i64).unwrap_or(-32000);
                    let message = err
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("host call failed")
                        .to_string();
                    return Err(RpcError { code, message });
                }
                return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
            }
            if msg.get("method").and_then(Value::as_str) == Some("call/cancelled") {
                let cancelled = msg.pointer("/params/id");
                self.pending_inbound.retain(|m| {
                    m.get("method").and_then(Value::as_str) != Some("tools/call")
                        || m.get("id") != cancelled
                });
                continue;
            }
            self.pending_inbound.push_back(msg);
        }
    }

    pub fn chats_list(&mut self) -> Result<Value, RpcError> {
        self.call("chats/list", json!({}))
    }

    pub fn chats_read(&mut self, chat_id: &str) -> Result<Value, RpcError> {
        self.call("chats/read", json!({ "chat": chat_id }))
    }

    pub fn chats_start(
        &mut self,
        harness: &str,
        workspace: Option<&str>,
        model: Option<&str>,
        prompt: Option<&str>,
    ) -> Result<Value, RpcError> {
        let mut params = Map::new();
        params.insert("harness".into(), Value::String(harness.into()));
        if let Some(ws) = workspace {
            params.insert("workspace".into(), Value::String(ws.into()));
        }
        if let Some(m) = model {
            params.insert("model".into(), Value::String(m.into()));
        }
        if let Some(p) = prompt {
            params.insert("prompt".into(), Value::String(p.into()));
        }
        self.call("chats/start", Value::Object(params))
    }

    pub fn chats_prompt(&mut self, chat_id: &str, text: &str) -> Result<Value, RpcError> {
        self.call("chats/prompt", json!({ "chat": chat_id, "text": text }))
    }

    pub fn chats_stop(&mut self, chat_id: &str) -> Result<Value, RpcError> {
        self.call("chats/stop", json!({ "chat": chat_id }))
    }
}

pub trait PluginHandler {
    fn on_initialize(&mut self, _params: &InitializeParams) -> Result<(), RpcError> {
        Ok(())
    }

    fn on_settings_changed(&mut self, _settings: &Map<String, Value>) {}

    fn on_tool_call<R: BufRead, W: Write>(
        &mut self,
        call: ToolCall,
        _host: &mut Host<'_, R, W>,
    ) -> Result<ToolResult, RpcError> {
        Err(RpcError::method_not_found(format!(
            "unknown tool '{}'",
            call.name
        )))
    }

    fn on_ui_request<R: BufRead, W: Write>(
        &mut self,
        req: UiRequest,
        _host: &mut Host<'_, R, W>,
    ) -> Result<Value, RpcError> {
        Err(RpcError::method_not_found(format!(
            "unknown ui/request '{}'",
            req.name
        )))
    }

    /// Needs `"turn_start"` in `contributes.hooks`. The returned text is added
    /// to the message the App gets; it is not shown or stored in the chat.
    fn on_turn_start<R: BufRead, W: Write>(
        &mut self,
        _turn: TurnStart,
        _host: &mut Host<'_, R, W>,
    ) -> Result<Option<String>, RpcError> {
        Ok(None)
    }

    /// Needs `"turn_end"` in `contributes.hooks`. RMA ignores the reply. See
    /// the crate docs before doing anything slow here.
    fn on_turn_end<R: BufRead, W: Write>(
        &mut self,
        _turn: TurnEnd,
        _host: &mut Host<'_, R, W>,
    ) -> Result<(), RpcError> {
        Ok(())
    }

    /// Needs `"session_start"` in `contributes.hooks`. The returned text goes
    /// with the chat's next message.
    fn on_session_start<R: BufRead, W: Write>(
        &mut self,
        _session: SessionStart,
        _host: &mut Host<'_, R, W>,
    ) -> Result<Option<String>, RpcError> {
        Ok(None)
    }

    /// Needs `"tool_start"` in `contributes.hooks`. A returned reason stops
    /// the call, and the agent reads it.
    fn on_tool_start<R: BufRead, W: Write>(
        &mut self,
        _call: ToolStart,
        _host: &mut Host<'_, R, W>,
    ) -> Result<Option<String>, RpcError> {
        Ok(None)
    }

    /// Needs `"tool_end"` in `contributes.hooks`.
    fn on_tool_end<R: BufRead, W: Write>(
        &mut self,
        _call: ToolEnd,
        _host: &mut Host<'_, R, W>,
    ) -> Result<ToolEndReply, RpcError> {
        Ok(ToolEndReply::default())
    }
}

fn write_json_line<W: Write>(writer: &mut W, value: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *writer, value)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    writer.write_all(b"\n")?;
    writer.flush()
}

/// Serve a [`PluginHandler`] over stdin/stdout until stdin closes.
pub fn serve_stdio<H: PluginHandler>(handler: &mut H) -> io::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = io::BufReader::new(stdin.lock());
    let mut writer = stdout.lock();
    serve_io(handler, &mut reader, &mut writer)
}

/// Serve a [`PluginHandler`] over arbitrary `BufRead`/`Write` streams (great for tests).
pub fn serve_io<H: PluginHandler, R: BufRead, W: Write>(
    handler: &mut H,
    reader: &mut R,
    writer: &mut W,
) -> io::Result<()> {
    let mut pending_inbound: VecDeque<Value> = VecDeque::new();
    let mut next_id: u64 = 1;
    let mut line = String::new();

    loop {
        let msg = if let Some(queued) = pending_inbound.pop_front() {
            queued
        } else {
            line.clear();
            let n = reader.read_line(&mut line)?;
            if n == 0 {
                break;
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            match serde_json::from_str::<Value>(trimmed) {
                Ok(v) => v,
                Err(_) => continue,
            }
        };

        let Some(method) = msg.get("method").and_then(Value::as_str) else {
            continue;
        };
        let id = msg.get("id").cloned();
        let params = msg.get("params").cloned().unwrap_or(Value::Null);

        if method == "settings/changed" {
            if let Some(settings) = params.get("settings").and_then(Value::as_object) {
                handler.on_settings_changed(settings);
            }
            continue;
        }

        let Some(id) = id else {
            continue;
        };

        let response = match method {
            "initialize" => match serde_json::from_value::<InitializeParams>(params) {
                Ok(init) => match handler.on_initialize(&init) {
                    Ok(()) => {
                        json!({ "jsonrpc": "2.0", "id": id, "result": { "protocol": PROTOCOL_VERSION } })
                    }
                    Err(e) => error_reply(&id, e),
                },
                Err(e) => error_reply(&id, RpcError::invalid_params(e.to_string())),
            },
            "tools/call" => match serde_json::from_value::<ToolCall>(params) {
                Ok(call) => {
                    let mut host = Host {
                        reader,
                        writer,
                        pending_inbound: &mut pending_inbound,
                        next_id: &mut next_id,
                    };
                    match handler.on_tool_call(call, &mut host) {
                        Ok(res) => json!({ "jsonrpc": "2.0", "id": id, "result": res }),
                        Err(e) => error_reply(&id, e),
                    }
                }
                Err(e) => error_reply(&id, RpcError::invalid_params(e.to_string())),
            },
            "ui/request" => match serde_json::from_value::<UiRequest>(params) {
                Ok(req) => {
                    let mut host = Host {
                        reader,
                        writer,
                        pending_inbound: &mut pending_inbound,
                        next_id: &mut next_id,
                    };
                    match handler.on_ui_request(req, &mut host) {
                        Ok(val) => json!({ "jsonrpc": "2.0", "id": id, "result": val }),
                        Err(e) => error_reply(&id, e),
                    }
                }
                Err(e) => error_reply(&id, RpcError::invalid_params(e.to_string())),
            },
            "chat/turn_start" => match serde_json::from_value::<TurnStart>(params) {
                Ok(turn) => {
                    let mut host = Host {
                        reader,
                        writer,
                        pending_inbound: &mut pending_inbound,
                        next_id: &mut next_id,
                    };
                    match handler.on_turn_start(turn, &mut host) {
                        Ok(Some(context)) => {
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "context": context } })
                        }
                        Ok(None) => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                        Err(e) => error_reply(&id, e),
                    }
                }
                Err(e) => error_reply(&id, RpcError::invalid_params(e.to_string())),
            },
            "chat/turn_end" => match serde_json::from_value::<TurnEnd>(params) {
                Ok(turn) => {
                    let mut host = Host {
                        reader,
                        writer,
                        pending_inbound: &mut pending_inbound,
                        next_id: &mut next_id,
                    };
                    match handler.on_turn_end(turn, &mut host) {
                        Ok(()) => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                        Err(e) => error_reply(&id, e),
                    }
                }
                Err(e) => error_reply(&id, RpcError::invalid_params(e.to_string())),
            },
            "chat/session_start" => match serde_json::from_value::<SessionStart>(params) {
                Ok(said) => {
                    let mut host = Host {
                        reader,
                        writer,
                        pending_inbound: &mut pending_inbound,
                        next_id: &mut next_id,
                    };
                    match handler.on_session_start(said, &mut host) {
                        Ok(Some(context)) => {
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "context": context } })
                        }
                        Ok(None) => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                        Err(e) => error_reply(&id, e),
                    }
                }
                Err(e) => error_reply(&id, RpcError::invalid_params(e.to_string())),
            },
            "chat/tool_start" => match serde_json::from_value::<ToolStart>(params) {
                Ok(said) => {
                    let mut host = Host {
                        reader,
                        writer,
                        pending_inbound: &mut pending_inbound,
                        next_id: &mut next_id,
                    };
                    match handler.on_tool_start(said, &mut host) {
                        Ok(Some(why)) => {
                            json!({ "jsonrpc": "2.0", "id": id, "result": { "deny": why } })
                        }
                        Ok(None) => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                        Err(e) => error_reply(&id, e),
                    }
                }
                Err(e) => error_reply(&id, RpcError::invalid_params(e.to_string())),
            },
            "chat/tool_end" => match serde_json::from_value::<ToolEnd>(params) {
                Ok(said) => {
                    let mut host = Host {
                        reader,
                        writer,
                        pending_inbound: &mut pending_inbound,
                        next_id: &mut next_id,
                    };
                    match handler.on_tool_end(said, &mut host) {
                        Ok(reply) => json!({ "jsonrpc": "2.0", "id": id, "result": reply }),
                        Err(e) => error_reply(&id, e),
                    }
                }
                Err(e) => error_reply(&id, RpcError::invalid_params(e.to_string())),
            },
            other => error_reply(
                &id,
                RpcError::method_not_found(format!("unknown method '{other}'")),
            ),
        };

        write_json_line(writer, &response)?;
    }

    Ok(())
}

fn error_reply(id: &Value, err: RpcError) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": err.code, "message": err.message }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    struct EchoPlugin {
        greeting: String,
    }

    impl PluginHandler for EchoPlugin {
        fn on_initialize(&mut self, params: &InitializeParams) -> Result<(), RpcError> {
            if let Some(g) = params.settings.get("greeting").and_then(Value::as_str) {
                self.greeting = g.to_string();
            }
            Ok(())
        }

        fn on_settings_changed(&mut self, settings: &Map<String, Value>) {
            if let Some(g) = settings.get("greeting").and_then(Value::as_str) {
                self.greeting = g.to_string();
            }
        }

        fn on_tool_call<R: BufRead, W: Write>(
            &mut self,
            call: ToolCall,
            _host: &mut Host<'_, R, W>,
        ) -> Result<ToolResult, RpcError> {
            match call.name.as_str() {
                "greet" => {
                    let who = call
                        .arguments
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("world");
                    Ok(ToolResult::text(format!("{}, {who}!", self.greeting)))
                }
                _ => Err(RpcError::method_not_found(call.name)),
            }
        }

        fn on_ui_request<R: BufRead, W: Write>(
            &mut self,
            req: UiRequest,
            _host: &mut Host<'_, R, W>,
        ) -> Result<Value, RpcError> {
            Ok(json!({ "name": req.name, "greeting": self.greeting }))
        }
    }

    #[test]
    fn handles_initialize_settings_tools_and_ui_requests() {
        let script = [
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocol": 1,
                    "openremote": "0.6.13",
                    "plugin": {
                        "id": "echo@local",
                        "name": "echo",
                        "version": "0.1.0",
                        "root": "/tmp/echo",
                        "data": "/tmp/data",
                        "scope": "machine"
                    },
                    "powers": ["agent_tools", "run_programs"],
                    "settings": { "greeting": "Hi" },
                    "platform": "linux"
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "greet",
                    "arguments": { "name": "RMA" },
                    "chat": { "id": "c1", "workspace": "/repo", "harness": "claude", "model": null }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "method": "settings/changed",
                "params": { "settings": { "greeting": "Hey" } }
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "ui/request",
                "params": { "name": "state", "params": {} }
            }),
        ]
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n")
            + "\n";

        let mut reader = Cursor::new(script.into_bytes());
        let mut out = Vec::new();
        let mut plugin = EchoPlugin {
            greeting: "Hello".into(),
        };
        serve_io(&mut plugin, &mut reader, &mut out).unwrap();

        let replies: Vec<Value> = String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(replies.len(), 3);
        assert_eq!(replies[0]["result"]["protocol"], 1);
        assert_eq!(replies[1]["result"]["content"][0]["text"], "Hi, RMA!");
        assert_eq!(replies[2]["result"]["greeting"], "Hey");
    }

    fn run<H: PluginHandler>(plugin: &mut H, requests: &[Value]) -> Vec<Value> {
        let script: String = requests.iter().map(|r| format!("{r}\n")).collect();
        let mut out = Vec::new();
        serve_io(plugin, &mut Cursor::new(script.into_bytes()), &mut out).unwrap();
        String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    fn hook(id: u64, method: &str, params: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
    }

    fn start_params(text: &str) -> Value {
        json!({
            "chat": { "id": "c1", "workspace": null, "harness": "claude", "model": null },
            "turn": 3,
            "text": text,
            "origin": null
        })
    }

    fn end_params() -> Value {
        json!({
            "chat": { "id": "c1", "workspace": "/repo", "harness": "claude", "model": null },
            "turn": 3,
            "outcome": "interrupted",
            "origin": null,
            "user": "asked",
            "assistant": "answered"
        })
    }

    #[derive(Default)]
    struct Recorder {
        ended: Vec<TurnEnd>,
        origin: Option<Origin>,
    }

    impl PluginHandler for Recorder {
        fn on_turn_start<R: BufRead, W: Write>(
            &mut self,
            turn: TurnStart,
            _host: &mut Host<'_, R, W>,
        ) -> Result<Option<String>, RpcError> {
            self.origin = turn.origin;
            match turn.text.as_str() {
                "quiet" => Ok(None),
                "broken" => Err(RpcError::internal("no memory")),
                text => Ok(Some(format!("about {text}"))),
            }
        }

        fn on_turn_end<R: BufRead, W: Write>(
            &mut self,
            turn: TurnEnd,
            _host: &mut Host<'_, R, W>,
        ) -> Result<(), RpcError> {
            self.ended.push(turn);
            Ok(())
        }
    }

    #[test]
    fn turn_hooks_reach_the_handler_and_answer_in_the_hosts_shape() {
        let mut from_agent = start_params("kettles");
        from_agent["origin"] = json!({ "kind": "agent", "chat": "c2", "title": "Lead" });
        let mut ended = end_params();
        ended["origin"] = from_agent["origin"].clone();
        let mut plugin = Recorder::default();
        let replies = run(
            &mut plugin,
            &[
                hook(1, "chat/turn_start", from_agent),
                hook(2, "chat/turn_end", ended),
                hook(3, "chat/turn_start", start_params("quiet")),
                hook(4, "chat/turn_start", start_params("broken")),
                hook(5, "chat/turn_start", json!({})),
            ],
        );
        assert_eq!(replies[0]["result"], json!({ "context": "about kettles" }));
        assert_eq!(replies[1]["result"], json!({}));
        assert_eq!(replies[2]["result"], json!({}));
        assert_eq!(replies[3]["error"]["message"], "no memory");
        assert_eq!(replies[4]["error"]["code"], -32602);
        assert_eq!(plugin.ended[0].outcome, TurnOutcome::Interrupted);
        assert_eq!(plugin.ended[0].assistant, "answered");
        assert_eq!(plugin.ended[0].origin.as_ref().unwrap().title, "Lead");
        assert!(plugin.origin.is_none());
    }

    #[test]
    fn a_handler_without_hooks_answers_them_empty() {
        struct Plain;
        impl PluginHandler for Plain {}
        let replies = run(
            &mut Plain,
            &[
                hook(1, "chat/turn_start", start_params("hi")),
                hook(2, "chat/turn_end", end_params()),
                hook(3, "chat/tool_end", tool_params()),
            ],
        );
        assert_eq!(replies.len(), 3);
        assert!(replies.iter().all(|r| r["result"] == json!({})));
    }

    fn tool_params() -> Value {
        json!({
            "chat": { "id": "c1", "workspace": "/repo", "harness": "codex", "model": null },
            "turn": 3,
            "call": "call_1",
            "tool": { "name": "exec_command", "kind": "shell", "input": { "command": "npm test" } },
            "output": "a long log",
            "is_error": false,
            "can_replace": true
        })
    }

    #[test]
    fn a_tool_output_of_null_reads_as_empty() {
        let mut params = tool_params();
        params["output"] = Value::Null;
        let call: ToolEnd = serde_json::from_value(params).unwrap();
        assert_eq!(call.output, "");
    }

    #[derive(Default)]
    struct Lister {
        runs: usize,
    }

    impl PluginHandler for Lister {
        fn on_tool_call<R: BufRead, W: Write>(
            &mut self,
            _call: ToolCall,
            host: &mut Host<'_, R, W>,
        ) -> Result<ToolResult, RpcError> {
            self.runs += 1;
            Ok(ToolResult::text(host.chats_list()?.to_string()))
        }
    }

    #[test]
    fn a_call_cancelled_while_it_waits_is_neither_run_nor_answered() {
        let call = json!({ "name": "list", "chat": { "id": "c1" } });
        let mut plugin = Lister::default();
        let replies = run(
            &mut plugin,
            &[
                hook(1, "tools/call", call.clone()),
                hook(2, "tools/call", call.clone()),
                hook(3, "tools/call", call),
                json!({ "jsonrpc": "2.0", "method": "call/cancelled", "params": { "id": 2 } }),
                json!({ "jsonrpc": "2.0", "id": "plugin-1", "result": [] }),
                json!({ "jsonrpc": "2.0", "id": "plugin-2", "result": [] }),
            ],
        );
        let answered: Vec<&Value> = replies
            .iter()
            .filter(|r| r.get("method").is_none())
            .map(|r| &r["id"])
            .collect();
        assert_eq!(answered, [&json!(1), &json!(3)]);
        assert_eq!(plugin.runs, 2);
    }

    #[test]
    fn a_running_call_still_answers_when_it_is_cancelled() {
        let call = json!({ "name": "list", "chat": { "id": "c1" } });
        let cancelled =
            json!({ "jsonrpc": "2.0", "method": "call/cancelled", "params": { "id": 1 } });
        let answer = |id: &str| json!({ "jsonrpc": "2.0", "id": id, "result": id });
        let replies = run(
            &mut Lister::default(),
            &[
                hook(1, "tools/call", call.clone()),
                cancelled.clone(),
                answer("plugin-1"),
                cancelled,
                hook(2, "tools/call", call),
                answer("plugin-2"),
            ],
        );
        assert_eq!(replies.len(), 4);
        assert_eq!(replies[1]["id"], 1);
        assert_eq!(replies[3]["id"], 2);
        assert_eq!(replies[3]["result"]["content"][0]["text"], "\"plugin-2\"");
    }

    #[test]
    fn tool_hooks_reach_the_handler_and_answer_in_the_hosts_shape() {
        struct Short;
        impl PluginHandler for Short {
            fn on_session_start<R: BufRead, W: Write>(
                &mut self,
                session: SessionStart,
                _host: &mut Host<'_, R, W>,
            ) -> Result<Option<String>, RpcError> {
                Ok(Some(format!("hello, {}", session.source)))
            }

            fn on_tool_start<R: BufRead, W: Write>(
                &mut self,
                call: ToolStart,
                _host: &mut Host<'_, R, W>,
            ) -> Result<Option<String>, RpcError> {
                Ok((call.tool.kind == "shell").then(|| "not here".into()))
            }

            fn on_tool_end<R: BufRead, W: Write>(
                &mut self,
                call: ToolEnd,
                _host: &mut Host<'_, R, W>,
            ) -> Result<ToolEndReply, RpcError> {
                Ok(ToolEndReply {
                    output: Some(call.output[..6].to_string()),
                    context: None,
                })
            }
        }
        let mut session = start_params("");
        session["source"] = json!("startup");
        let replies = run(
            &mut Short,
            &[
                hook(1, "chat/session_start", session),
                hook(2, "chat/tool_start", tool_params()),
                hook(3, "chat/tool_end", tool_params()),
            ],
        );
        assert_eq!(replies[0]["result"], json!({ "context": "hello, startup" }));
        assert_eq!(replies[1]["result"], json!({ "deny": "not here" }));
        assert_eq!(replies[2]["result"], json!({ "output": "a long" }));
    }
}
