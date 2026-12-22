use std::fs;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::thread;

use rma_plugin_sdk::{
    serve_stdio, Host, InitializeParams, PluginHandler, RpcError, TurnEnd, TurnOutcome, TurnStart,
};
use serde_json::{json, Value};

const RECALLED: usize = 5;
const NOTE_CHARS: usize = 300;

struct Memory {
    notes: PathBuf,
    save: Sender<(PathBuf, String)>,
}

fn short(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    line.chars().take(NOTE_CHARS).collect()
}

fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 4)
        .map(str::to_lowercase)
        .collect()
}

impl PluginHandler for Memory {
    fn on_initialize(&mut self, params: &InitializeParams) -> Result<(), RpcError> {
        self.notes = PathBuf::from(&params.plugin.data).join("notes.jsonl");
        Ok(())
    }

    fn on_turn_start<R: BufRead, W: Write>(
        &mut self,
        turn: TurnStart,
        _host: &mut Host<'_, R, W>,
    ) -> Result<Option<String>, RpcError> {
        let asked = words(&turn.text);
        let notes = fs::read_to_string(&self.notes).unwrap_or_default();
        let related: Vec<String> = notes
            .lines()
            .rev()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .filter(|note| note["workspace"] == json!(turn.chat.workspace))
            .filter_map(|note| {
                let user = note["user"].as_str()?;
                let agent = note["assistant"].as_str()?;
                let known = words(user);
                asked
                    .iter()
                    .any(|w| known.contains(w))
                    .then(|| format!("- The user asked: {user}\n  The reply: {agent}"))
            })
            .take(RECALLED)
            .collect();
        Ok((!related.is_empty()).then(|| {
            format!(
                "Notes from earlier chats in this workspace:\n{}",
                related.join("\n")
            )
        }))
    }

    fn on_turn_end<R: BufRead, W: Write>(
        &mut self,
        turn: TurnEnd,
        _host: &mut Host<'_, R, W>,
    ) -> Result<(), RpcError> {
        if turn.outcome != TurnOutcome::Completed {
            return Ok(());
        }
        let note = json!({
            "workspace": turn.chat.workspace,
            "user": short(&turn.user),
            "assistant": short(&turn.assistant),
        });
        self.save
            .send((self.notes.clone(), note.to_string()))
            .map_err(|e| RpcError::internal(e.to_string()))
    }
}

fn main() -> std::io::Result<()> {
    // Saving happens off the serve loop, so it never delays the next turn_start.
    let (save, saved) = mpsc::channel::<(PathBuf, String)>();
    let writer = thread::spawn(move || {
        for (file, note) in saved {
            let written = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&file)
                .and_then(|mut f| writeln!(f, "{note}"));
            if let Err(e) = written {
                eprintln!("could not save a note to {}: {e}", file.display());
            }
        }
    });
    let mut memory = Memory {
        notes: PathBuf::new(),
        save,
    };
    let served = serve_stdio(&mut memory);
    drop(memory);
    let _ = writer.join();
    served
}
