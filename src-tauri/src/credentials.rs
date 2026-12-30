use keyring::{Entry, Error};

fn entry(id: &str) -> Result<Entry, String> {
    if id.is_empty() || id.len() > 200 {
        return Err("无效的连接标识".into());
    }
    Entry::new("SendP.Kafka", id).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn read_kafka_credential(id: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || match entry(&id)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn store_kafka_credential(id: String, value: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = entry(&id)?;
        match value {
            Some(v) => entry.set_password(&v).map_err(|e| e.to_string()),
            None => match entry.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => Ok(()),
                Err(e) => Err(e.to_string()),
            },
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
