//! Lightweight NDJSON stdio SDK for RMA harness plugin drivers.
//!
//! Handles `--probe`, `--catalog`, `--commands <folder>`, the account commands
//! `--login`, `--status` and `--logout`, and the per-chat newline-delimited JSON command/event session protocol.

use std::io::{self, BufRead, Write};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProbeResult {
    pub available: bool,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub signed_in: Option<bool>,
    #[serde(default)]
    pub reason: Option<String>,
}

/// Who is signed in to the account the driver was started on.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct AccountStatus {
    pub signed_in: bool,
    /// Always the same word for the same account.
    #[serde(default)]
    pub identity: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ModelDescriptor {
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasoning_efforts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_default: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CatalogOutput {
    pub captured_at: u64,
    #[serde(default)]
    pub default: Option<String>,
    pub models: Vec<ModelDescriptor>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CommandEntry {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub argument_hint: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AgentEntry {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct CommandsOutput {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub commands: Vec<CommandEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<AgentEntry>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct McpServerSpec {
    pub id: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DaemonCommand {
    Spawn {
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        permission_mode: Option<String>,
        #[serde(default)]
        effort: Option<String>,
        #[serde(default)]
        resume: Option<String>,
        #[serde(default)]
        fast: bool,
        #[serde(default)]
        mcp_servers: Vec<McpServerSpec>,
        #[serde(default)]
        allowed_tools: Vec<String>,
    },
    Prompt {
        text: String,
    },
    Interrupt,
    Answer {
        harness_ref: String,
        choice: String,
    },
    Settings {
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        effort: Option<String>,
        #[serde(default)]
        fast: Option<bool>,
    },
    Shutdown,
}

#[derive(Clone, Debug, Serialize)]
pub struct ApprovalOption {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DriverEvent {
    Initialized {
        session_ref: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        permission_mode: Option<String>,
    },
    ModelReported {
        model: String,
    },
    SettingsRefused {
        message: String,
    },
    CommandsListed {
        names: Vec<String>,
    },
    Text {
        text: String,
    },
    TextDelta {
        text: String,
    },
    Reasoning {
        text: String,
    },
    ReasoningDelta {
        text: String,
    },
    ToolStarted {
        tool_use_id: String,
        name: String,
        input: Value,
    },
    ToolResult {
        tool_use_id: String,
        name: String,
        text: String,
        is_error: bool,
    },
    ApprovalRequested {
        harness_ref: String,
        request: Value,
        kind: String,
        options: Vec<ApprovalOption>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tool_name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        interrupts_turn: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        session_grant: Vec<String>,
    },
    TurnCompleted {
        subtype: String,
        coarse: String,
        is_error: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error_message: Option<String>,
    },
    ContextUsed {
        used: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        window: Option<u64>,
    },
    TurnCost {
        cost_usd: f64,
    },
    Compacted,
    Stderr {
        line: String,
    },
    Closed,
}

pub struct Emitter<'a, W: Write> {
    writer: &'a mut W,
}

impl<'a, W: Write> Emitter<'a, W> {
    pub fn emit(&mut self, event: &DriverEvent) -> io::Result<()> {
        serde_json::to_writer(&mut *self.writer, event)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        self.writer.write_all(b"\n")?;
        self.writer.flush()
    }
}

pub trait HarnessDriver {
    fn probe(&self) -> ProbeResult;

    fn catalog(&self) -> Option<CatalogOutput> {
        None
    }

    fn commands(&self, _workspace: &str) -> CommandsOutput {
        CommandsOutput::default()
    }

    /// Signs in to the account that the manifest's `accounts.home_env` names.
    /// Write the address of the sign-in page to `out`, never a token. A code
    /// the person pastes is a line of `input`.
    fn login(&mut self, _input: &mut dyn BufRead, _out: &mut dyn Write) -> io::Result<()> {
        Err(no_accounts())
    }

    /// Who is signed in there. An error means "no answer", not "signed out".
    fn status(&self) -> io::Result<AccountStatus> {
        Err(no_accounts())
    }

    /// Removes the login wherever it is kept, and leaves the chats.
    fn logout(&mut self) -> io::Result<()> {
        Err(no_accounts())
    }

    fn on_command<W: Write>(
        &mut self,
        cmd: DaemonCommand,
        emit: &mut Emitter<'_, W>,
    ) -> io::Result<bool>;
}

fn no_accounts() -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, "this harness has no accounts")
}

/// Dispatch CLI flags (`--probe`, `--catalog`, `--commands <dir>`, `--login`, `--status`,
/// `--logout`) or run the NDJSON session loop. Exit with another code than 0 on an error.
pub fn run_stdio<D: HarnessDriver>(driver: &mut D) -> io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = io::BufReader::new(stdin.lock());
    let mut writer = stdout.lock();
    run_io(driver, &args, &mut reader, &mut writer)
}

pub fn run_io<D: HarnessDriver, R: BufRead, W: Write>(
    driver: &mut D,
    args: &[String],
    reader: &mut R,
    writer: &mut W,
) -> io::Result<()> {
    if args.iter().any(|a| a == "--probe") {
        let out = driver.probe();
        serde_json::to_writer(&mut *writer, &out)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        writer.write_all(b"\n")?;
        return writer.flush();
    }
    if args.iter().any(|a| a == "--catalog") {
        let out = driver.catalog().unwrap_or(CatalogOutput {
            captured_at: 0,
            default: None,
            models: Vec::new(),
        });
        serde_json::to_writer(&mut *writer, &out)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        writer.write_all(b"\n")?;
        return writer.flush();
    }
    if let Some(idx) = args.iter().position(|a| a == "--commands") {
        let workspace = args.get(idx + 1).map(String::as_str).unwrap_or(".");
        let out = driver.commands(workspace);
        serde_json::to_writer(&mut *writer, &out)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        writer.write_all(b"\n")?;
        return writer.flush();
    }
    if args.iter().any(|a| a == "--login") {
        driver.login(reader, writer)?;
        return writer.flush();
    }
    if args.iter().any(|a| a == "--status") {
        let out = driver.status()?;
        serde_json::to_writer(&mut *writer, &out)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        writer.write_all(b"\n")?;
        return writer.flush();
    }
    if args.iter().any(|a| a == "--logout") {
        return driver.logout();
    }

    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(cmd) = serde_json::from_str::<DaemonCommand>(trimmed) else {
            continue;
        };
        let is_shutdown = matches!(cmd, DaemonCommand::Shutdown);
        let mut emitter = Emitter { writer };
        let keep_going = driver.on_command(cmd, &mut emitter)?;
        if is_shutdown || !keep_going {
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    struct Dummy;
    impl HarnessDriver for Dummy {
        fn probe(&self) -> ProbeResult {
            ProbeResult {
                available: true,
                version: Some("0.1.0".into()),
                signed_in: Some(true),
                reason: None,
            }
        }

        fn on_command<W: Write>(
            &mut self,
            cmd: DaemonCommand,
            emit: &mut Emitter<'_, W>,
        ) -> io::Result<bool> {
            match cmd {
                DaemonCommand::Spawn { model, .. } => {
                    emit.emit(&DriverEvent::Initialized {
                        session_ref: "s-1".into(),
                        model,
                        permission_mode: None,
                    })?;
                    Ok(true)
                }
                DaemonCommand::Prompt { text } => {
                    emit.emit(&DriverEvent::Text {
                        text: format!("echo: {text}"),
                    })?;
                    emit.emit(&DriverEvent::TurnCompleted {
                        subtype: "success".into(),
                        coarse: "completed".into(),
                        is_error: false,
                        error_message: None,
                    })?;
                    Ok(true)
                }
                DaemonCommand::Shutdown => {
                    emit.emit(&DriverEvent::Closed)?;
                    Ok(false)
                }
                _ => Ok(true),
            }
        }
    }

    #[derive(Default)]
    struct WithAccounts(Option<String>);
    impl HarnessDriver for WithAccounts {
        fn probe(&self) -> ProbeResult {
            Dummy.probe()
        }

        fn login(&mut self, input: &mut dyn BufRead, out: &mut dyn Write) -> io::Result<()> {
            writeln!(out, "Open https://example.com/sign-in")?;
            let mut code = String::new();
            input.read_line(&mut code)?;
            self.0 = Some(code.trim().into());
            Ok(())
        }

        fn status(&self) -> io::Result<AccountStatus> {
            Ok(AccountStatus {
                signed_in: self.0.is_some(),
                identity: self.0.clone(),
            })
        }

        fn logout(&mut self) -> io::Result<()> {
            self.0 = None;
            Ok(())
        }

        fn on_command<W: Write>(
            &mut self,
            _cmd: DaemonCommand,
            _emit: &mut Emitter<'_, W>,
        ) -> io::Result<bool> {
            Ok(true)
        }
    }

    #[test]
    fn account_commands_run_once_and_a_driver_without_them_fails() {
        fn run<D: HarnessDriver>(driver: &mut D, flag: &str, input: &str) -> io::Result<String> {
            let mut out = Vec::new();
            let mut input = Cursor::new(input.as_bytes());
            run_io(driver, &[flag.into()], &mut input, &mut out)?;
            Ok(String::from_utf8(out).unwrap())
        }
        let mut d = WithAccounts::default();
        let signed_out = run(&mut d, "--status", "").unwrap();
        assert_eq!(signed_out, "{\"signed_in\":false,\"identity\":null}\n");
        let said = run(&mut d, "--login", "user-1\n").unwrap();
        assert_eq!(said, "Open https://example.com/sign-in\n");
        let status = run(&mut d, "--status", "").unwrap();
        assert_eq!(status, "{\"signed_in\":true,\"identity\":\"user-1\"}\n");
        assert_eq!(run(&mut d, "--logout", "").unwrap(), "");
        assert_eq!(run(&mut d, "--status", "").unwrap(), signed_out);
        for flag in ["--login", "--status", "--logout"] {
            assert!(run(&mut Dummy, flag, "").is_err(), "{flag}");
        }
    }

    #[test]
    fn runs_probe_and_session_round_trip() {
        let mut d = Dummy;
        let mut out = Vec::new();
        run_io(
            &mut d,
            &["--probe".into()],
            &mut Cursor::new(Vec::new()),
            &mut out,
        )
        .unwrap();
        let probe: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(probe["available"], true);

        let input = "{\"type\":\"spawn\",\"cwd\":\".\"}\n{\"type\":\"prompt\",\"text\":\"hi\"}\n{\"type\":\"shutdown\"}\n";
        out.clear();
        run_io(&mut d, &[], &mut Cursor::new(input.as_bytes()), &mut out).unwrap();
        let events: Vec<Value> = String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(events.len(), 4);
        assert_eq!(events[0]["type"], "initialized");
        assert_eq!(events[1]["text"], "echo: hi");
        assert_eq!(events[2]["coarse"], "completed");
        assert_eq!(events[3]["type"], "closed");
    }
}
