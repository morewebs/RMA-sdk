use std::env;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rma_plugin_sdk::{
    send_status, serve_stdio, Host, InitializeParams, PluginHandler, RpcError, Shutdown, Status,
    StatusState, ToolCall, ToolResult,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

const FOUND: usize = 50;
/// RMA takes at most 4 a second.
const STATUS_EVERY: Duration = Duration::from_millis(250);

#[derive(Default, Deserialize, Serialize)]
struct Index {
    folder: PathBuf,
    files: Vec<String>,
}

struct Job {
    stop: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}

#[derive(Default)]
struct FileIndex {
    /// Where the index is kept.
    file: PathBuf,
    /// The folder the settings name.
    folder: PathBuf,
    job: Option<Job>,
}

fn picked_folder(settings: &Map<String, Value>) -> PathBuf {
    let text = |key| settings.get(key).and_then(Value::as_str);
    if text("where") == Some("other") {
        return text("folder").unwrap_or_default().trim().into();
    }
    let home = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME"));
    PathBuf::from(home.unwrap_or_default()).join("Documents")
}

fn show(status: Status) {
    if let Err(e) = send_status(&status) {
        eprintln!("could not send the status: {e}");
    }
}

fn read_index(file: &Path) -> Option<Index> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

/// Every file under `folder`, or None once `stop` is set.
fn walk(folder: &Path, stop: &AtomicBool) -> io::Result<Option<Vec<String>>> {
    let tops = fs::read_dir(folder)?.collect::<io::Result<Vec<_>>>()?;
    let mut files = Vec::new();
    let mut shown: Option<Instant> = None;
    for (done, top) in tops.iter().enumerate() {
        let mut waiting = vec![(top.path(), top.file_type())];
        while let Some((path, kind)) = waiting.pop() {
            if stop.load(Ordering::Relaxed) {
                return Ok(None);
            }
            if shown.is_none_or(|at| at.elapsed() >= STATUS_EVERY) {
                shown = Some(Instant::now());
                let mut status = Status::new(StatusState::Working, "Building the index");
                status.detail = Some(format!("{} files so far", files.len()));
                status.progress = Some(done as f64 / tops.len() as f64);
                status.actions = vec!["cancel".into()];
                show(status);
            }
            // A link is a file here, so a loop of links is never followed.
            if !kind.is_ok_and(|kind| kind.is_dir()) {
                files.push(path.to_string_lossy().into_owned());
            } else if let Ok(entries) = fs::read_dir(&path) {
                waiting.extend(entries.flatten().map(|e| (e.path(), e.file_type())));
            }
        }
    }
    Ok(Some(files))
}

fn build(file: &Path, folder: &Path, stop: &AtomicBool) -> io::Result<()> {
    let Some(files) = walk(folder, stop)? else {
        return Ok(());
    };
    let index = Index {
        folder: folder.into(),
        files,
    };
    // A stop halfway leaves the old index whole.
    let fresh = file.with_extension("tmp");
    fs::write(&fresh, serde_json::to_vec(&index)?)?;
    fs::rename(&fresh, file)?;
    show(ready(&index));
    Ok(())
}

fn ready(index: &Index) -> Status {
    let mut status = Status::new(StatusState::Ready, "Index ready");
    status.detail = Some(format!(
        "{} files in {}",
        index.files.len(),
        index.folder.display()
    ));
    status
}

impl FileIndex {
    /// Say how things are while no job runs. A job tells about itself.
    fn report(&self) {
        show(match read_index(&self.file) {
            Some(index) if index.folder == self.folder => ready(&index),
            old => {
                let mut status = Status::new(StatusState::NeedsSetup, "No index yet");
                status.detail = Some(match old {
                    Some(_) => "The folder has changed. Build the index again.".into(),
                    None => format!(
                        "Build it to let agents find files in {}.",
                        self.folder.display()
                    ),
                });
                status.actions = vec!["build".into()];
                status
            }
        });
    }

    fn running(&self) -> bool {
        self.job
            .as_ref()
            .is_some_and(|job| !job.thread.is_finished())
    }

    /// The job says nothing once it is told to stop, so what comes next is
    /// the caller's to show.
    fn stop(&mut self) {
        if let Some(job) = self.job.take() {
            job.stop.store(true, Ordering::Relaxed);
            let _ = job.thread.join();
        }
    }

    fn start(&mut self) {
        let stop = Arc::new(AtomicBool::new(false));
        let (file, folder, stopped) = (self.file.clone(), self.folder.clone(), stop.clone());
        let thread = thread::spawn(move || {
            if let Err(e) = build(&file, &folder, &stopped) {
                let mut status = Status::new(StatusState::Error, "Could not build the index");
                status.detail = Some(e.to_string());
                status.actions = vec!["build".into()];
                show(status);
            }
        });
        self.job = Some(Job { stop, thread });
    }
}

impl PluginHandler for FileIndex {
    fn on_initialize(&mut self, params: &InitializeParams) -> Result<(), RpcError> {
        self.file = Path::new(&params.plugin.data).join("index.json");
        self.folder = picked_folder(&params.settings);
        self.report();
        Ok(())
    }

    fn on_settings_changed(&mut self, settings: &Map<String, Value>) {
        let folder = picked_folder(settings);
        if folder != self.folder {
            self.stop();
            self.folder = folder;
            self.report();
        }
    }

    // Each action answers at once. Building goes on in its thread, and the
    // status tells the rest.
    fn on_action<R: BufRead, W: Write>(
        &mut self,
        id: &str,
        _host: &mut Host<'_, R, W>,
    ) -> Result<Option<String>, RpcError> {
        let said = match id {
            "build" if self.running() => "The index is being built already.",
            "build" if !self.folder.is_dir() => {
                return Err(RpcError::internal(format!(
                    "There is no folder at {}.",
                    self.folder.display()
                )));
            }
            "build" => {
                self.start();
                return Ok(None);
            }
            "cancel" if !self.running() => "Nothing is running.",
            "cancel" => {
                self.stop();
                self.report();
                "Stopped."
            }
            "delete_index" => {
                self.stop();
                match fs::remove_file(&self.file) {
                    Err(e) if e.kind() != io::ErrorKind::NotFound => {
                        return Err(RpcError::internal(e.to_string()));
                    }
                    _ => {}
                }
                self.report();
                "The index is deleted."
            }
            other => {
                return Err(RpcError::method_not_found(format!(
                    "unknown action '{other}'"
                )))
            }
        };
        Ok(Some(said.into()))
    }

    fn on_tool_call<R: BufRead, W: Write>(
        &mut self,
        call: ToolCall,
        _host: &mut Host<'_, R, W>,
    ) -> Result<ToolResult, RpcError> {
        if call.name != "find_file" {
            return Err(RpcError::method_not_found(format!(
                "unknown tool '{}'",
                call.name
            )));
        }
        let Some(index) = read_index(&self.file).filter(|index| index.folder == self.folder) else {
            return Ok(ToolResult::error(
                "There is no index yet. The user builds it under Settings > Plugins.",
            ));
        };
        let text = call.arguments["text"]
            .as_str()
            .unwrap_or_default()
            .to_lowercase();
        let found: Vec<&str> = index
            .files
            .iter()
            .map(String::as_str)
            .filter(|path| path.to_lowercase().contains(&text))
            .take(FOUND)
            .collect();
        Ok(ToolResult::text(if found.is_empty() {
            "No file matches.".to_string()
        } else {
            found.join("\n")
        }))
    }

    // RMA deletes the data folder itself when the user asks for that. What this
    // program has to do is let go of the files in it.
    fn on_shutdown(&mut self, _shutdown: Shutdown) -> Result<(), RpcError> {
        self.stop();
        Ok(())
    }
}

fn main() -> io::Result<()> {
    serve_stdio(&mut FileIndex::default())
}
