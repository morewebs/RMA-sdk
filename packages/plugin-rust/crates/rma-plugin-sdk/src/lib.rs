//! Zero-async, lightweight JSON-RPC 2.0 stdio SDK for RMA process plugins.
//!
//! Speaks protocol version 1 over newline-delimited JSON on stdin/stdout:
//! - Handles `initialize`, `settings/changed`, `tools/call`, `ui/request`,
//!   `action/run`, `plugin/shutdown`, and the hooks `chat/turn_start`,
//!   `chat/turn_end`, `chat/session_start`, `chat/tool_start`, `chat/tool_end`,
//!   `chat/deleted` and `chat/rewound`.
//! - Supports `log` and `status` notifications and bidirectional `chats/*` host
//!   callbacks (`chats/list`, `chats/read`, `chats/start`, `chats/prompt`,
//!   `chats/stop`).
//! - Exits cleanly when stdin closes (RMA's daemon shutdown signal).
//!
//! The serve loop is single threaded: one request is handled at a time, and the
//! next line is not read until the handler returns. A slow
//! [`PluginHandler::on_turn_end`] therefore delays the next message's
//! [`PluginHandler::on_turn_start`] (RMA waits 8 seconds for it) as well as any
//! tool call. Hand slow work to a thread of your own and return. The tool hooks
//! are the most sensitive to this: the agent waits for each, 6 seconds at most.
//! A thread tells how it is going with [`send_status`].
//!
//! The answer to `chat/turn_end`, `chat/deleted` or `chat/rewound` tells RMA not
//! to send it again. Before handing one to a thread, note it on disk.
//!
//! For the same reason `call/cancelled` cannot stop a call that is running: the
//! handler is not told, and RMA drops the late answer, so keep a tool's work
//! inside its `timeout_secs`. A call that waits while a handler is in
//! [`Host::call`] is dropped if its cancel arrives in that time: it is not run
//! and not answered. Otherwise a waiting call still runs, because its cancel is
//! read after it.

use std::collections::VecDeque;
use std::io::{self, BufRead, Write};

use serde::de::DeserializeOwned;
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
    /// This install's own folder.
    pub data: String,
    /// One folder for every install of the plugin on this computer. Several
    /// programs may use it at once. None from an RMA without `plugin_setup`.
    #[serde(default)]
    pub shared_data: Option<String>,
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
    /// Plain text, not always a UUID: a terminal chat's begins with `native-`.
    pub id: String,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub harness: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    /// A chat in an App's own terminal (`"terminal_chats": true`).
    #[serde(default)]
    pub terminal: bool,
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

/// What a piece of input is. All but `Message` come only to a plugin whose
/// `contributes.hooks` names `turn_command`, `turn_steer` or `turn_answer`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnKind {
    #[default]
    Message,
    /// A slash command that carries words for the agent.
    Command,
    /// A message sent into a turn that is running.
    Steer,
    /// An answer to a question the agent asked.
    Answer,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct SlashCommand {
    /// Without its slash.
    pub name: String,
    #[serde(default)]
    pub args: String,
}

/// The question an answer belongs to.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Question {
    pub tool: String,
    #[serde(default)]
    pub items: Vec<QuestionItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct QuestionItem {
    pub question: String,
    /// Empty for a secret answer.
    #[serde(default)]
    pub answers: Vec<String>,
    #[serde(default)]
    pub secret: bool,
}

/// `chat/turn_start`: a message about to go to the chat's App.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TurnStart {
    pub chat: ChatContext,
    pub turn: u64,
    pub text: String,
    #[serde(default)]
    pub origin: Option<Origin>,
    #[serde(default)]
    pub kind: TurnKind,
    /// False when this App cannot take context with this input: what you
    /// return is dropped, so skip the work of finding it.
    #[serde(default = "yes")]
    pub can_add_context: bool,
    /// Set for `TurnKind::Command`.
    #[serde(default)]
    pub command: Option<SlashCommand>,
    /// Set for `TurnKind::Answer`.
    #[serde(default)]
    pub question: Option<Question>,
}

fn yes() -> bool {
    true
}

/// Names one `chat/turn_end`, `chat/deleted` or `chat/rewound`.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct EventRef {
    /// The same each time the event is sent.
    pub id: String,
    /// When it happened, in milliseconds since 1970. It can arrive much later.
    pub at: u64,
    /// Counts from 1.
    pub attempt: u32,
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
    /// Not unique: a chat that is rewound uses its numbers again.
    pub turn: u64,
    pub outcome: TurnOutcome,
    /// Set when another agent sent what `user` holds.
    #[serde(default)]
    pub origin: Option<Origin>,
    /// Empty for a turn the App began by itself.
    pub user: String,
    pub assistant: String,
    /// None from an RMA that sends each turn end once.
    #[serde(default)]
    pub event: Option<EventRef>,
    /// What opened the turn: `Message` or `Command`.
    #[serde(default)]
    pub kind: TurnKind,
    /// What went to the agent, in order. Empty unless the plugin declares
    /// `turn_command`, `turn_steer` or `turn_answer`.
    #[serde(default)]
    pub parts: Vec<TurnPart>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TurnPart {
    pub kind: TurnKind,
    /// Empty for a secret answer.
    #[serde(default)]
    pub text: String,
    /// What an answer replies to.
    #[serde(default)]
    pub question: Option<String>,
    #[serde(default)]
    pub origin: Option<Origin>,
    #[serde(default)]
    pub secret: bool,
}

/// `chat/deleted`: the user deleted a chat.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ChatDeleted {
    /// Its `workspace` may be gone by now.
    pub chat: ChatContext,
    pub deleted_at: u64,
    pub event: EventRef,
}

/// `chat/rewound`: the user took a chat back to before one of its turns.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ChatRewound {
    pub chat: ChatContext,
    /// The first turn undone. The next turn takes its number, so drop what you
    /// kept for turns from it on whose `event.at` is before this event's.
    pub from_turn: u64,
    pub event: EventRef,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ShutdownReason {
    /// RMA is exiting.
    Exit,
    /// The user turned the plugin off.
    Disabled,
    /// Another version, or a restart, replaces this program.
    Updated,
    /// The user removed the plugin.
    Removed,
}

/// `plugin/shutdown`: the program is about to be stopped.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Shutdown {
    pub reason: ShutdownReason,
    /// How long the program has in all, its exit included.
    pub grace_ms: u64,
    /// The user chose to delete what the plugin kept. RMA deletes the `data`
    /// folder itself, and `shared_data` with the last install.
    #[serde(default)]
    pub delete_data: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StatusState {
    NeedsSetup,
    Working,
    Ready,
    Error,
    Off,
}

/// What the plugin's settings page and its row under Plugins show. Each one
/// replaces the last.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Status {
    pub state: StatusState,
    /// Cut at 80 characters.
    pub title: String,
    /// Cut at 300 characters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// 0 to 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<StatusLink>,
    /// Ids from `contributes.actions` that belong to this moment.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub actions: Vec<String>,
}

impl Status {
    pub fn new(state: StatusState, title: impl Into<String>) -> Self {
        Self {
            state,
            title: title.into(),
            detail: None,
            progress: None,
            link: None,
            actions: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct StatusLink {
    /// Must be https.
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// A code to type there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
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

    /// Show how the plugin is doing. From a thread of your own, or a handler
    /// with no `Host`, use [`send_status`].
    pub fn status(&mut self, status: &Status) -> io::Result<()> {
        write_status(self.writer, status)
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

    /// Return true if you tell a repeated [`TurnEnd`] by its `event.id`. RMA
    /// then sends a turn end again when your program stopped before answering.
    fn accepts_redelivery(&self) -> bool {
        false
    }

    /// The program is about to be stopped. RMA closes stdin once this returns.
    /// A crash or a power cut calls nothing, so keep what matters on disk.
    fn on_shutdown(&mut self, _shutdown: Shutdown) -> Result<(), RpcError> {
        Ok(())
    }

    /// The user pressed one of `contributes.actions`. The returned line is shown
    /// to them, and so is an error. Return at once and do long work on a thread.
    fn on_action<R: BufRead, W: Write>(
        &mut self,
        id: &str,
        _host: &mut Host<'_, R, W>,
    ) -> Result<Option<String>, RpcError> {
        Err(RpcError::method_not_found(format!("unknown action '{id}'")))
    }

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

    /// Needs `"turn_end"` in `contributes.hooks`. Return once you have stored
    /// what you need: RMA then does not send it again. See the crate docs before
    /// doing anything slow here.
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

    /// Needs `"chat_deleted"` in `contributes.hooks`. An error, or no answer in
    /// 60 seconds, has it sent again, so doing it twice must do no harm.
    fn on_chat_deleted<R: BufRead, W: Write>(
        &mut self,
        _deleted: ChatDeleted,
        _host: &mut Host<'_, R, W>,
    ) -> Result<(), RpcError> {
        Ok(())
    }

    /// Needs `"chat_rewound"` in `contributes.hooks`. Repeated like
    /// [`PluginHandler::on_chat_deleted`].
    fn on_chat_rewound<R: BufRead, W: Write>(
        &mut self,
        _rewound: ChatRewound,
        _host: &mut Host<'_, R, W>,
    ) -> Result<(), RpcError> {
        Ok(())
    }
}

/// One write for the whole line, so lines from several threads never mix.
fn write_json_line<W: Write>(writer: &mut W, value: &Value) -> io::Result<()> {
    writer.write_all(format!("{value}\n").as_bytes())?;
    writer.flush()
}

fn write_status<W: Write>(writer: &mut W, status: &Status) -> io::Result<()> {
    write_json_line(
        writer,
        &json!({ "jsonrpc": "2.0", "method": "status", "params": status }),
    )
}

/// Show how the plugin is doing, from any thread of a program that runs
/// [`serve_stdio`]. RMA takes at most 4 a second and keeps the newest.
pub fn send_status(status: &Status) -> io::Result<()> {
    write_status(&mut io::stdout(), status)
}

/// Serve a [`PluginHandler`] over stdin/stdout until stdin closes.
pub fn serve_stdio<H: PluginHandler>(handler: &mut H) -> io::Result<()> {
    let mut reader = io::BufReader::new(io::stdin().lock());
    // Not locked here: `send_status` writes from other threads.
    serve_io(handler, &mut reader, &mut io::stdout())
}

#[derive(Deserialize)]
struct ActionRun {
    id: String,
}

/// Read a request's params and answer it.
fn answer<T: DeserializeOwned>(
    params: Value,
    handle: impl FnOnce(T) -> Result<Value, RpcError>,
) -> Result<Value, RpcError> {
    let params =
        serde_json::from_value(params).map_err(|e| RpcError::invalid_params(e.to_string()))?;
    handle(params)
}

/// `{key: text}`, or `{}` for nothing to say.
fn said(key: &str, text: Option<String>) -> Value {
    text.map_or_else(|| json!({}), |text| json!({ key: text }))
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

        let mut host = Host {
            reader: &mut *reader,
            writer: &mut *writer,
            pending_inbound: &mut pending_inbound,
            next_id: &mut next_id,
        };
        let host = &mut host;
        let result = match method {
            "initialize" => answer(params, |init: InitializeParams| {
                handler.on_initialize(&init)?;
                let mut accepts = vec!["shutdown"];
                if handler.accepts_redelivery() {
                    accepts.push("redelivery");
                }
                Ok(json!({ "protocol": PROTOCOL_VERSION, "accepts": accepts }))
            }),
            "plugin/shutdown" => answer(params, |shutdown| {
                handler.on_shutdown(shutdown).map(|()| json!({}))
            }),
            "action/run" => answer(params, |action: ActionRun| {
                Ok(said("message", handler.on_action(&action.id, host)?))
            }),
            "tools/call" => answer(params, |call| Ok(json!(handler.on_tool_call(call, host)?))),
            "ui/request" => answer(params, |req| handler.on_ui_request(req, host)),
            "chat/turn_start" => answer(params, |turn| {
                Ok(said("context", handler.on_turn_start(turn, host)?))
            }),
            "chat/turn_end" => answer(params, |turn| {
                handler.on_turn_end(turn, host).map(|()| json!({}))
            }),
            "chat/session_start" => answer(params, |session| {
                Ok(said("context", handler.on_session_start(session, host)?))
            }),
            "chat/tool_start" => answer(params, |call| {
                Ok(said("deny", handler.on_tool_start(call, host)?))
            }),
            "chat/tool_end" => answer(params, |call| Ok(json!(handler.on_tool_end(call, host)?))),
            "chat/deleted" => answer(params, |deleted| {
                handler.on_chat_deleted(deleted, host).map(|()| json!({}))
            }),
            "chat/rewound" => answer(params, |rewound| {
                handler.on_chat_rewound(rewound, host).map(|()| json!({}))
            }),
            other => Err(RpcError::method_not_found(format!(
                "unknown method '{other}'"
            ))),
        };

        let response = match result {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err(e) => error_reply(&id, e),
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
        assert_eq!(
            replies[0]["result"],
            json!({ "protocol": 1, "accepts": ["shutdown"] })
        );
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
                hook(4, "chat/deleted", deleted_params()),
                hook(5, "chat/rewound", rewound_params()),
                hook(6, "plugin/shutdown", shutdown_params()),
                hook(7, "action/run", json!({ "id": "install" })),
            ],
        );
        assert_eq!(replies.len(), 7);
        assert!(replies[..6].iter().all(|r| r["result"] == json!({})));
        assert_eq!(replies[6]["error"]["code"], -32601);
    }

    fn event(attempt: u32) -> Value {
        json!({ "id": "e1", "at": 1766500000000u64, "attempt": attempt })
    }

    fn deleted_params() -> Value {
        json!({ "chat": { "id": "c1" }, "deleted_at": 1766500000000u64, "event": event(1) })
    }

    fn rewound_params() -> Value {
        json!({ "chat": { "id": "c1" }, "from_turn": 3, "event": event(2) })
    }

    fn shutdown_params() -> Value {
        json!({ "reason": "removed", "grace_ms": 60000, "delete_data": true })
    }

    #[test]
    fn chat_events_actions_and_shutdown_reach_the_handler() {
        #[derive(Default)]
        struct Keeper {
            told: Vec<String>,
        }
        impl PluginHandler for Keeper {
            fn accepts_redelivery(&self) -> bool {
                true
            }

            fn on_shutdown(&mut self, shutdown: Shutdown) -> Result<(), RpcError> {
                assert_eq!(shutdown.reason, ShutdownReason::Removed);
                assert!(shutdown.delete_data);
                self.told.push(format!("stop in {}", shutdown.grace_ms));
                Ok(())
            }

            fn on_action<R: BufRead, W: Write>(
                &mut self,
                id: &str,
                host: &mut Host<'_, R, W>,
            ) -> Result<Option<String>, RpcError> {
                let mut status = Status::new(StatusState::Working, "Installing");
                status.progress = Some(0.5);
                status.actions = vec!["cancel".into()];
                host.status(&status).unwrap();
                Ok((id == "install").then(|| "Started.".into()))
            }

            fn on_chat_deleted<R: BufRead, W: Write>(
                &mut self,
                deleted: ChatDeleted,
                _host: &mut Host<'_, R, W>,
            ) -> Result<(), RpcError> {
                self.told.push(format!("deleted {}", deleted.chat.id));
                Err(RpcError::internal("not yet"))
            }

            fn on_chat_rewound<R: BufRead, W: Write>(
                &mut self,
                rewound: ChatRewound,
                _host: &mut Host<'_, R, W>,
            ) -> Result<(), RpcError> {
                self.told.push(format!(
                    "rewound to {}, try {}",
                    rewound.from_turn, rewound.event.attempt
                ));
                Ok(())
            }
        }
        let init = json!({
            "protocol": 1,
            "openremote": "0.7.0",
            "plugin": { "id": "k@local", "name": "k", "root": "/k", "data": "/d",
                        "shared_data": "/s", "scope": "machine" },
            "platform": "linux"
        });
        let mut plugin = Keeper::default();
        let replies = run(
            &mut plugin,
            &[
                hook(1, "initialize", init),
                hook(2, "action/run", json!({ "id": "install" })),
                hook(3, "action/run", json!({ "id": "cancel" })),
                hook(4, "chat/deleted", deleted_params()),
                hook(5, "chat/rewound", rewound_params()),
                hook(6, "plugin/shutdown", shutdown_params()),
            ],
        );
        assert_eq!(
            replies[0]["result"]["accepts"],
            json!(["shutdown", "redelivery"])
        );
        assert_eq!(replies[1]["method"], "status");
        assert_eq!(
            replies[1]["params"],
            json!({ "state": "working", "title": "Installing", "progress": 0.5, "actions": ["cancel"] })
        );
        assert_eq!(replies[2]["result"], json!({ "message": "Started." }));
        assert_eq!(replies[4]["result"], json!({}));
        assert_eq!(replies[5]["error"]["message"], "not yet");
        assert_eq!(replies[6]["result"], json!({}));
        assert_eq!(replies[7]["result"], json!({}));
        assert_eq!(
            plugin.told,
            ["deleted c1", "rewound to 3, try 2", "stop in 60000"]
        );
    }

    #[test]
    fn turn_kinds_and_parts_are_read_and_an_older_rma_is_a_plain_message() {
        let old: TurnStart = serde_json::from_value(start_params("hi")).unwrap();
        assert_eq!(old.kind, TurnKind::Message);
        assert!(old.can_add_context && old.command.is_none() && !old.chat.terminal);
        let old: TurnEnd = serde_json::from_value(end_params()).unwrap();
        assert!(old.event.is_none() && old.parts.is_empty());

        let mut command = start_params("/review the diff");
        command["kind"] = json!("command");
        command["can_add_context"] = json!(false);
        command["command"] = json!({ "name": "review", "args": "the diff" });
        command["chat"]["terminal"] = json!(true);
        let command: TurnStart = serde_json::from_value(command).unwrap();
        assert_eq!(command.command.unwrap().args, "the diff");
        assert!(!command.can_add_context && command.chat.terminal);

        let mut answered = start_params("");
        answered["kind"] = json!("answer");
        answered["question"] = json!({ "tool": "AskUserQuestion", "items": [
            { "question": "Which db?", "answers": ["Postgres"] },
            { "question": "Password?", "answers": [], "secret": true }
        ] });
        let answered: TurnStart = serde_json::from_value(answered).unwrap();
        let items = answered.question.unwrap().items;
        assert!(!items[0].secret && items[1].secret);

        let mut ended = end_params();
        ended["event"] = event(1);
        ended["kind"] = json!("message");
        ended["parts"] = json!([
            { "kind": "message", "text": "set it up", "origin": null },
            { "kind": "answer", "question": "Which db?", "text": "Postgres", "origin": null },
            { "kind": "steer", "text": "use port 5433", "origin": null }
        ]);
        let ended: TurnEnd = serde_json::from_value(ended).unwrap();
        assert_eq!(ended.event.unwrap().id, "e1");
        assert_eq!(ended.parts[1].question.as_deref(), Some("Which db?"));
        assert_eq!(ended.parts[2].kind, TurnKind::Steer);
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
