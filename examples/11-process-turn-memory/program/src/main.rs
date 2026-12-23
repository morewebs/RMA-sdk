use std::fs;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

use rma_plugin_sdk::{
    serve_stdio, ChatDeleted, ChatRewound, Host, InitializeParams, PluginHandler, RpcError,
    TurnEnd, TurnOutcome, TurnStart,
};
use serde_json::{json, Value};

const RECALLED: usize = 5;
const NOTE_CHARS: usize = 300;

struct Memory {
    notes: PathBuf,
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

fn failed(e: io::Error) -> RpcError {
    RpcError::internal(format!("could not keep the notes: {e}"))
}

impl Memory {
    fn read(&self) -> io::Result<Vec<Value>> {
        let text = match fs::read_to_string(&self.notes) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
            read => read?,
        };
        Ok(text
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect())
    }

    fn forget(&self, gone: impl Fn(&Value) -> bool) -> io::Result<()> {
        let notes = self.read()?;
        if !notes.iter().any(&gone) {
            return Ok(());
        }
        let kept: String = notes
            .iter()
            .filter(|note| !gone(note))
            .map(|note| format!("{note}\n"))
            .collect();
        // A stop halfway leaves the old file whole, and RMA asks again.
        let fresh = self.notes.with_extension("tmp");
        fs::write(&fresh, kept)?;
        fs::rename(&fresh, &self.notes)
    }
}

impl PluginHandler for Memory {
    fn on_initialize(&mut self, params: &InitializeParams) -> Result<(), RpcError> {
        self.notes = PathBuf::from(&params.plugin.data).join("notes.jsonl");
        Ok(())
    }

    // A note carries its event's id, so a turn that comes twice is saved once.
    fn accepts_redelivery(&self) -> bool {
        true
    }

    fn on_turn_start<R: BufRead, W: Write>(
        &mut self,
        turn: TurnStart,
        _host: &mut Host<'_, R, W>,
    ) -> Result<Option<String>, RpcError> {
        if !turn.can_add_context {
            return Ok(None);
        }
        let asked = words(&turn.text);
        let notes = self.read().map_err(failed)?;
        let related: Vec<String> = notes
            .iter()
            .rev()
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

    // The answer tells RMA not to send the turn again, so the note is written
    // first. Saving somewhere slow would write it here too, and send it from a
    // thread.
    fn on_turn_end<R: BufRead, W: Write>(
        &mut self,
        turn: TurnEnd,
        _host: &mut Host<'_, R, W>,
    ) -> Result<(), RpcError> {
        let Some(event) = turn.event else {
            return Ok(());
        };
        if turn.outcome != TurnOutcome::Completed {
            return Ok(());
        }
        let known = self.read().map_err(failed)?;
        if known.iter().any(|note| note["event"] == json!(event.id)) {
            return Ok(());
        }
        let note = json!({
            "event": event.id,
            "at": event.at,
            "chat": turn.chat.id,
            "turn": turn.turn,
            "workspace": turn.chat.workspace,
            "user": short(&turn.user),
            "assistant": short(&turn.assistant),
        });
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.notes)
            .and_then(|mut f| f.write_all(format!("{note}\n").as_bytes()))
            .map_err(failed)
    }

    fn on_chat_deleted<R: BufRead, W: Write>(
        &mut self,
        deleted: ChatDeleted,
        _host: &mut Host<'_, R, W>,
    ) -> Result<(), RpcError> {
        self.forget(|note| note["chat"] == json!(deleted.chat.id))
            .map_err(failed)
    }

    // The chat uses the undone numbers again, so a note's time tells an undone
    // turn from the one that took its number.
    fn on_chat_rewound<R: BufRead, W: Write>(
        &mut self,
        rewound: ChatRewound,
        _host: &mut Host<'_, R, W>,
    ) -> Result<(), RpcError> {
        self.forget(|note| {
            note["chat"] == json!(rewound.chat.id)
                && note["turn"].as_u64() >= Some(rewound.from_turn)
                && note["at"].as_u64() < Some(rewound.event.at)
        })
        .map_err(failed)
    }
}

fn main() -> io::Result<()> {
    serve_stdio(&mut Memory {
        notes: PathBuf::new(),
    })
}
