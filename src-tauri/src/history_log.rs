use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const LIMIT: u64 = 200_000_000;
#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Options {
    pub enabled: bool,
    pub directory: PathBuf,
    #[serde(default)]
    directories: Vec<PathBuf>,
    #[serde(skip_deserializing, default)]
    error: String,
}
struct Frame {
    at: u64,
    id: String,
    peer: String,
    bytes: Vec<u8>,
}
enum Work {
    Frame(PathBuf, Frame),
    Flush(mpsc::Sender<()>),
}
pub struct Recorder {
    options: Arc<Mutex<Options>>,
    tx: mpsc::SyncSender<Work>,
    prefs: PathBuf,
}
struct Volume {
    path: PathBuf,
    day: String,
    file: File,
    size: u64,
}
type Result<T> = std::result::Result<T, String>;
fn err(e: impl ToString) -> String {
    e.to_string()
}

fn volume(dir: &Path, day: &str) -> io::Result<Volume> {
    fs::create_dir_all(dir)?;
    for i in 1..=u32::MAX {
        let path = dir.join(format!("sendp-{day}-{i:06}.jsonl"));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => {
                return Ok(Volume {
                    path,
                    day: day.into(),
                    file,
                    size: 0,
                })
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("日志分卷已满"))
}
fn append(
    current: &mut Option<Volume>,
    dir: &Path,
    day: &str,
    line: &[u8],
    limit: u64,
) -> io::Result<()> {
    if current.as_ref().is_none_or(|v| {
        v.day != day || v.path.parent() != Some(dir) || v.size + line.len() as u64 > limit
    }) {
        *current = Some(volume(dir, day)?);
    }
    let v = current.as_mut().unwrap();
    v.file.write_all(line)?;
    v.size += line.len() as u64;
    Ok(())
}
fn archive(dir: &Path, today: &str) -> Result<()> {
    let mut groups = BTreeMap::<String, Vec<PathBuf>>::new();
    if !dir.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(dir).map_err(err)? {
        let entry = entry.map_err(err)?;
        if !entry.file_type().map_err(err)?.is_file() {
            continue;
        }
        let name = entry.file_name();
        let Some(stem) = name
            .to_str()
            .and_then(|n| n.strip_prefix("sendp-"))
            .and_then(|n| n.strip_suffix(".jsonl"))
        else {
            continue;
        };
        let Some((day, part)) = stem.rsplit_once('-') else {
            continue;
        };
        if part.len() < 6
            || !part.bytes().all(|b| b.is_ascii_digit())
            || chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_err()
            || day >= today
        {
            continue;
        }
        groups.entry(day.into()).or_default().push(entry.path());
    }
    for (day, mut paths) in groups {
        paths.sort();
        let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
        let mut zip = ZipWriter::new(temp.as_file_mut());
        for path in &paths {
            zip.start_file(
                path.file_name().unwrap().to_string_lossy(),
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )
            .map_err(err)?;
            io::copy(&mut File::open(path).map_err(err)?, &mut zip).map_err(err)?;
        }
        zip.finish().map_err(err)?.sync_all().map_err(err)?;
        let mut suffix = 0;
        loop {
            let name = if suffix == 0 {
                format!("sendp-{day}.zip")
            } else {
                format!("sendp-{day}-{suffix}.zip")
            };
            match temp.persist_noclobber(dir.join(name)) {
                Ok(_) => break,
                Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
                    temp = e.file;
                    suffix += 1;
                }
                Err(e) => return Err(err(e)),
            }
        }
        for path in paths {
            fs::remove_file(path).map_err(err)?;
        }
    }
    Ok(())
}
impl Recorder {
    pub fn new(prefs: PathBuf) -> Self {
        let settings = match fs::read(&prefs) {
            Ok(data) => serde_json::from_slice(&data).unwrap_or_else(|e| Options {
                error: format!("读取日志设置失败：{e}"),
                ..Default::default()
            }),
            Err(_) => Options::default(),
        };
        let options = Arc::new(Mutex::new(settings));
        let shared = options.clone();
        let (tx, rx) = mpsc::sync_channel(32);
        std::thread::spawn(move || {
            let mut current: Option<Volume> = None;
            let mut last = None;
            // Archive closed days on a separate worker so compression does not delay sends.
            let (archive_tx, archive_rx) = mpsc::channel::<(Vec<PathBuf>, String)>();
            let (result_tx, result_rx) = mpsc::channel();
            std::thread::spawn(move || {
                for (dirs, day) in archive_rx {
                    let result = dirs.iter().try_for_each(|d| archive(d, &day));
                    if result_tx.send(result).is_err() {
                        break;
                    }
                }
            });
            let mut scheduled = None;
            let mut archiving = false;
            loop {
                let day = Local::now().format("%Y-%m-%d").to_string();
                if current.as_ref().is_some_and(|v| v.day != day) {
                    current = None;
                }
                if let Ok(result) = result_rx.try_recv() {
                    archiving = false;
                    if let Err(e) = result {
                        shared.lock().unwrap().error = format!("归档失败：{e}");
                        scheduled = None;
                    }
                }
                if !archiving
                    && last.is_none_or(|t: Instant| t.elapsed() >= Duration::from_secs(60))
                {
                    last = Some(Instant::now());
                    let dirs = shared.lock().unwrap().directories.clone();
                    let key = (dirs, day.clone());
                    if scheduled.as_ref() != Some(&key) && archive_tx.send(key.clone()).is_ok() {
                        archiving = true;
                        scheduled = Some(key);
                    }
                }
                match rx.recv_timeout(Duration::from_secs(10)) {
                    Ok(Work::Frame(dir, frame)) => {
                        let mut line=serde_json::to_vec(&serde_json::json!({"timestamp":frame.at,"connectionId":frame.id,"peer":frame.peer,"bytesBase64":STANDARD.encode(frame.bytes)})).unwrap();
                        line.push(b'\n');
                        // Select the file date when writing, including after midnight or resume.
                        let date = Local::now().format("%Y-%m-%d").to_string();
                        if let Err(e) = append(&mut current, &dir, &date, &line, LIMIT) {
                            current = None;
                            let mut state = shared.lock().unwrap();
                            state.enabled = false;
                            state.error = format!("日志写入失败：{e}");
                        }
                    }
                    Ok(Work::Flush(done)) => {
                        current = None;
                        let _ = done.send(());
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(_) => break,
                }
            }
        });
        Self { options, tx, prefs }
    }
    pub fn record(&self, at: u64, id: &str, peer: &str, bytes: &[u8]) {
        let dir = {
            let o = self.options.lock().unwrap();
            if !o.enabled {
                return;
            }
            o.directory.clone()
        };
        let _ = self.tx.send(Work::Frame(
            dir,
            Frame {
                at,
                id: id.into(),
                peer: peer.into(),
                bytes: bytes.into(),
            },
        ));
    }
    pub fn flush(&self) {
        let (tx, rx) = mpsc::channel();
        if self.tx.send(Work::Flush(tx)).is_ok() {
            let _ = rx.recv();
        }
    }
}
#[tauri::command]
pub fn history_log_options(state: State<'_, Recorder>) -> Options {
    state.options.lock().unwrap().clone()
}
#[tauri::command]
pub async fn configure_history_log(app: AppHandle, enabled: bool, choose: bool) -> Result<Options> {
    tauri::async_runtime::spawn_blocking(move || {
        let rec = app.state::<Recorder>();
        let selected = if choose {
            let Some(path) = app.dialog().file().blocking_pick_folder() else {
                return Ok(rec.options.lock().unwrap().clone());
            };
            Some(path.into_path().map_err(err)?.join("SendP-logs"))
        } else {
            None
        };
        let mut guard = rec.options.lock().unwrap();
        let mut next = guard.clone();
        if let Some(dir) = selected {
            next.directory = dir;
        }
        if enabled {
            if next.directory.as_os_str().is_empty() {
                return Err("请选择日志目录".into());
            }
            fs::create_dir_all(&next.directory).map_err(err)?;
            tempfile::NamedTempFile::new_in(&next.directory).map_err(err)?;
            if !next.directories.contains(&next.directory) {
                next.directories.push(next.directory.clone());
            }
        }
        next.enabled = enabled;
        next.error.clear();
        let parent = rec.prefs.parent().unwrap();
        fs::create_dir_all(parent).map_err(err)?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
        serde_json::to_writer(&mut tmp, &next).map_err(err)?;
        tmp.as_file().sync_all().map_err(err)?;
        tmp.persist(&rec.prefs).map_err(err)?;
        *guard = next.clone();
        Ok(next)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    #[test]
    fn rotates_on_whole_records_and_recovers_yesterdays_volumes() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let mut current = None;
        for line in [b"1234\n", b"5678\n", b"9012\n"] {
            append(&mut current, dir, "2026-12-30", line, 10).unwrap();
        }
        append(&mut current, dir, "2026-12-31", b"current\n", 10).unwrap();
        drop(current);
        fs::write(dir.join("unrelated.jsonl"), "keep").unwrap();
        archive(dir, "2026-12-31").unwrap();
        let mut zip =
            zip::ZipArchive::new(File::open(dir.join("sendp-2026-12-30.zip")).unwrap()).unwrap();
        assert_eq!(zip.len(), 2);
        for (name, expected) in [
            ("sendp-2026-12-30-000001.jsonl", "1234\n5678\n"),
            ("sendp-2026-12-30-000002.jsonl", "9012\n"),
        ] {
            let mut text = String::new();
            zip.by_name(name)
                .unwrap()
                .read_to_string(&mut text)
                .unwrap();
            assert_eq!(text, expected);
            assert!(!dir.join(name).exists());
        }
        archive(dir, "2026-12-31").unwrap();
        assert!(dir.join("sendp-2026-12-31-000001.jsonl").exists());
        assert!(dir.join("unrelated.jsonl").exists());
        assert!(!dir.join("sendp-2026-12-30-1.zip").exists());
    }
}
