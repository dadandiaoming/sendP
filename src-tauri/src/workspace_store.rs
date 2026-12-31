use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const WORKSPACE_FILE: &str = "workspace.json";
const MAX_WORKSPACE_BYTES: usize = 256 * 1024 * 1024;

#[derive(Clone, Debug, Serialize)]
pub struct WorkspaceFile {
    pub content: String,
    pub stamp: String,
}

#[derive(Clone, Debug)]
pub struct WorkspaceStore {
    path: PathBuf,
}

impl WorkspaceStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    pub fn from_config_dir() -> Result<Self, String> {
        Ok(Self::new(config_dir()?.join(WORKSPACE_FILE)))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn stamp(&self) -> Result<Option<String>, String> {
        match fs::metadata(&self.path) {
            Ok(meta) => Ok(Some(stamp_for(&meta))),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("读取工作区文件信息失败：{error}")),
        }
    }

    pub fn read(&self) -> Result<Option<WorkspaceFile>, String> {
        match fs::read_to_string(&self.path) {
            Ok(content) => {
                let meta = fs::metadata(&self.path).map_err(|e| format!("读取工作区文件信息失败：{e}"))?;
                Ok(Some(WorkspaceFile {
                    content,
                    stamp: stamp_for(&meta),
                }))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("读取工作区文件失败：{error}")),
        }
    }

    pub fn write(&self, content: &str, expected_stamp: Option<&str>) -> Result<String, String> {
        if content.len() > MAX_WORKSPACE_BYTES {
            return Err("工作区文件超过 256 MiB 上限。".into());
        }
        if let Some(expected) = expected_stamp {
            if let Some(current) = self.stamp()? {
                if current != expected {
                    return Err("WORKSPACE_CONFLICT".into());
                }
            }
        }
        let parent = self
            .path
            .parent()
            .ok_or_else(|| "工作区文件路径无效。".to_string())?;
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent)
            .map_err(|e| format!("创建工作区临时文件失败：{e}"))?;
        tmp.write_all(content.as_bytes())
            .map_err(|e| format!("写入工作区文件失败：{e}"))?;
        tmp.as_file()
            .sync_all()
            .map_err(|e| format!("同步工作区文件失败：{e}"))?;
        tmp.persist(&self.path)
            .map_err(|e| format!("保存工作区文件失败：{}", e.error))?;
        self.stamp()?
            .ok_or_else(|| "保存工作区文件后无法读取文件信息。".to_string())
    }

    pub fn modify<T>(
        &self,
        mut edit: impl FnMut(&mut serde_json::Value) -> Result<T, String>,
    ) -> Result<T, String> {
        for attempt in 0..5 {
            let Some(file) = self.read()? else {
                return Err(
                    "未找到 SendP 工作区文件。请先启动一次 SendP 桌面应用以创建本地工作区。".into(),
                );
            };
            let mut value: serde_json::Value = serde_json::from_str(&file.content)
                .map_err(|e| format!("工作区文件格式错误：{e}"))?;
            if !value.is_object() {
                return Err("工作区文件格式错误。".into());
            }
            let result = edit(&mut value)?;
            let content =
                serde_json::to_string(&value).map_err(|e| format!("序列化工作区失败：{e}"))?;
            match self.write(&content, Some(&file.stamp)) {
                Ok(_) => return Ok(result),
                Err(error) if error == "WORKSPACE_CONFLICT" && attempt < 4 => continue,
                Err(error) if error == "WORKSPACE_CONFLICT" => {
                    return Err("工作区刚被其他操作更新，请重试。".into());
                }
                Err(error) => return Err(error),
            }
        }
        Err("工作区刚被其他操作更新，请重试。".into())
    }
}

fn stamp_for(meta: &fs::Metadata) -> String {
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("{modified}-{}", meta.len())
}

pub fn config_dir() -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("SENDP_CONFIG_DIR") {
        if !dir.is_empty() {
            return Ok(PathBuf::from(dir));
        }
    }
    #[cfg(target_os = "macos")]
    {
        return std::env::var_os("HOME")
            .map(PathBuf::from)
            .map(|home| home.join("Library/Application Support/dev.sendp.desktop"))
            .ok_or_else(|| "无法确定应用配置目录。".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        return std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .map(|dir| dir.join("dev.sendp.desktop"))
            .ok_or_else(|| "无法确定应用配置目录。".to_string());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(dir) = std::env::var_os("XDG_CONFIG_HOME") {
            if !dir.is_empty() {
                return Ok(PathBuf::from(dir).join("dev.sendp.desktop"));
            }
        }
        return std::env::var_os("HOME")
            .map(PathBuf::from)
            .map(|home| home.join(".config").join("dev.sendp.desktop"))
            .ok_or_else(|| "无法确定应用配置目录。".to_string());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", unix)))]
    {
        return Err("当前平台不支持默认工作区目录。".into());
    }
}

#[tauri::command]
pub fn workspace_read(app: tauri::AppHandle) -> Result<Option<WorkspaceFile>, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法确定应用配置目录：{e}"))?;
    WorkspaceStore::new(dir.join(WORKSPACE_FILE)).read()
}

#[tauri::command]
pub fn workspace_write(
    app: tauri::AppHandle,
    content: String,
    expected_stamp: Option<String>,
) -> Result<String, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法确定应用配置目录：{e}"))?;
    WorkspaceStore::new(dir.join(WORKSPACE_FILE)).write(&content, expected_stamp.as_deref())
}

#[tauri::command]
pub fn workspace_stamp(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法确定应用配置目录：{e}"))?;
    let store = WorkspaceStore::new(dir.join(WORKSPACE_FILE));
    store.stamp()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_writes_atomically_and_detects_stale_writes() {
        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path().join("workspace.json"));
        assert!(store.read().unwrap().is_none());
        let first = store
            .write(r#"{"version":1}"#, None)
            .expect("initial write");
        let stale = store
            .write(r#"{"version":1,"a":1}"#, Some("wrong-stamp"))
            .unwrap_err();
        assert_eq!(stale, "WORKSPACE_CONFLICT");
        let second = store
            .write(r#"{"version":1,"a":1}"#, Some(&first))
            .expect("conditional write");
        assert_ne!(first, second);
        assert_eq!(store.read().unwrap().unwrap().content, r#"{"version":1,"a":1}"#);
        assert_eq!(store.stamp().unwrap(), Some(second));
    }

    #[test]
    fn modify_retries_when_file_changes_between_read_and_write() {
        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path().join("workspace.json"));
        store.write(r#"{"version":1}"#, None).unwrap();
        let mut attempts = 0;
        let result = store.modify(|value| {
            attempts += 1;
            value["attempt"] = json!(attempts);
            if attempts == 1 {
                // Simulate another writer updating the file before persist.
                std::thread::sleep(std::time::Duration::from_millis(2));
                let current = store.read().unwrap().unwrap();
                store
                    .write(r#"{"version":1,"other":true}"#, Some(&current.stamp))
                    .unwrap();
            }
            Ok(attempts)
        });
        assert_eq!(result.unwrap(), 2);
        let written: serde_json::Value =
            serde_json::from_str(&store.read().unwrap().unwrap().content).unwrap();
        assert_eq!(written["other"], true);
        assert_eq!(written["attempt"], 2);
    }
}
