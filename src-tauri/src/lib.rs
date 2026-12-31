mod credentials;
mod framing;
mod history_log;
use tauri::Manager;
mod generator;
mod kafka_sender;
mod network;
mod nifi_import;
mod packet;
mod point_import;
pub mod mcp;
pub mod mcp_case;
mod mcp_catalog;
mod mcp_validate;
mod mcp_project;
pub mod workspace_store;
use std::sync::Arc;
use tauri_plugin_dialog::DialogExt;
#[tauri::command]
async fn export_document(
    app: tauri::AppHandle,
    name: String,
    content: String,
) -> Result<Option<String>, String> {
    if content.len() > 128 * 1024 * 1024 {
        return Err("导出文件超过 128 MiB".into());
    }
    save_file(app, name, "JSON", "json", content.into_bytes()).await
}

#[tauri::command]
async fn export_xlsx(
    app: tauri::AppHandle,
    name: String,
    bytes: Vec<u8>,
) -> Result<Option<String>, String> {
    save_file(app, name, "Excel 工作簿", "xlsx", bytes).await
}

#[tauri::command]
async fn export_packet(app: tauri::AppHandle, bytes: Vec<u8>) -> Result<Option<String>, String> {
    if bytes.is_empty() || bytes.len() > packet::MAX_PACKET {
        return Err("导出报文须为 1 字节至 1 MiB".into());
    }
    save_file(app, "sendp-packet.bin".into(), "二进制", "bin", bytes).await
}

async fn save_file(
    app: tauri::AppHandle,
    name: String,
    filter: &'static str,
    extension: &'static str,
    content: Vec<u8>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = app
            .dialog()
            .file()
            .set_file_name(&name)
            .add_filter(filter, &[extension])
            .blocking_save_file();
        match path {
            Some(path) => {
                let p = path.into_path().map_err(|e| e.to_string())?;
                std::fs::write(&p, content).map_err(|e| e.to_string())?;
                Ok(Some(p.to_string_lossy().into_owned()))
            }
            None => Ok(None),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn build_packet(
    request: packet::BuildRequest,
    suffix: Option<String>,
) -> Result<packet::Packet, String> {
    packet::build_with_suffix(&request, suffix.as_deref().unwrap_or_default())
}
#[tauri::command]
fn preview_field_lengths(request: packet::BuildRequest) -> Vec<packet::FieldLength> {
    packet::field_lengths(&request)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            app.manage(history_log::Recorder::new(
                app.path().app_config_dir()?.join("history-log.json"),
            ));
            Ok(())
        })
        .manage(Arc::new(network::Network::default()))
        .invoke_handler(tauri::generate_handler![
            point_import::inspect_signal_workbook,
            point_import::import_decode_catalog,
            nifi_import::import_nifi_zip,
            point_import::import_signal_workbook,
            credentials::read_kafka_credential,
            credentials::store_kafka_credential,
            history_log::configure_history_log,
            history_log::history_log_options,
            export_document,
            export_packet,
            export_xlsx,
            build_packet,
            preview_field_lengths,
            network::next_sequence,
            network::set_schedule_alarm,
            network::preview_payload,
            network::open_connection,
            network::test_connection,
            network::close_connection,
            network::send_once,
            network::start_job,
            network::stop_job,
            workspace_store::workspace_read,
            workspace_store::workspace_write,
            workspace_store::workspace_stamp,
            mcp::set_mcp_enabled,
            mcp::mcp_server_info
        ])
        .build(tauri::generate_context!())
        .expect("SendP failed to start")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<history_log::Recorder>().flush();
            }
        });
}
