use crate::mcp_case;
use crate::workspace_store::{config_dir, WorkspaceStore, WORKSPACE_FILE};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::io::{self, BufRead, Write};

const DEFAULT_PROTOCOL_VERSION: &str = "2025-06-18";
const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2024-11-05", "2025-03-26", "2025-06-18"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInfo {
    pub enabled: bool,
    pub command: String,
    pub args: Vec<String>,
    pub workspace_file: String,
    pub tools: Vec<String>,
    pub config_example: Value,
}

pub fn tool_names() -> Vec<&'static str> {
    vec![
        "create_project",
        "configure_connection",
        "configure_packet",
        "get_packet",
        "list_projects",
        "list_cases",
        "get_case",
        "list_case_signals",
        "create_case",
        "update_case",
        "set_case_signals",
        "delete_case",
    ]
}

const ENABLED_FILE: &str = "mcp.enabled";

fn enabled_in(dir: &std::path::Path) -> bool {
    dir.join(ENABLED_FILE).is_file()
}

fn save_enabled(dir: &std::path::Path, enabled: bool) -> Result<(), String> {
    let path = dir.join(ENABLED_FILE);
    if enabled {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        std::fs::File::create_new(path)
            .map(|_| ())
            .or_else(|e| {
                if e.kind() == io::ErrorKind::AlreadyExists && enabled_in(dir) {
                    return Ok(());
                }
                Err(e)
            })
            .map_err(|e| e.to_string())?;
    } else if let Err(e) = std::fs::remove_file(path) {
        if e.kind() != io::ErrorKind::NotFound {
            return Err(e.to_string());
        }
    }
    Ok(())
}

#[tauri::command]
pub fn set_mcp_enabled(app: tauri::AppHandle, enabled: bool) -> Result<McpServerInfo, String> {
    use tauri::Manager;
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    save_enabled(&dir, enabled)?;
    mcp_server_info(app)
}

#[tauri::command]
pub fn mcp_server_info(app: tauri::AppHandle) -> Result<McpServerInfo, String> {
    use tauri::Manager;
    // The executable inside an AppImage mount disappears when SendP exits.
    #[cfg(target_os = "linux")]
    let image = app.env().appimage.map(std::path::PathBuf::from);
    #[cfg(not(target_os = "linux"))]
    let image: Option<std::path::PathBuf> = None;
    let command = image
        .filter(|path| path.is_absolute() && path.is_file())
        .map_or_else(std::env::current_exe, Ok)
        .map_err(|e| format!("无法确定当前可执行文件路径：{e}"))?
        .into_os_string()
        .into_string()
        .map_err(|_| "MCP 路径包含无法用 UTF-8 表示的字符".to_string())?;
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法确定应用配置目录：{e}"))?;
    let workspace_file = dir.join(WORKSPACE_FILE).to_string_lossy().into_owned();
    let config_example = json!({
        "mcpServers": {
            "sendp": {
                "command": command,
                "args": ["--mcp"]
            }
        }
    });
    Ok(McpServerInfo {
        enabled: enabled_in(&dir),
        command,
        args: vec!["--mcp".into()],
        workspace_file,
        tools: tool_names().into_iter().map(str::to_string).collect(),
        config_example,
    })
}

fn project_prop() -> Value {
    json!({ "type": "string", "description": "项目 ID 或项目名称" })
}
fn case_prop() -> Value {
    json!({ "type": "string", "description": "用例 ID 或用例名称" })
}
fn signals_prop(allow_null: bool, description: &str) -> Value {
    if allow_null {
        json!({
            "type": "object",
            "description": description,
            "additionalProperties": {
                "anyOf": [
                    { "type": "string" },
                    { "type": "number" },
                    { "type": "boolean" },
                    { "type": "null" }
                ]
            }
        })
    } else {
        json!({
            "type": "object",
            "description": description,
            "additionalProperties": {
                "anyOf": [
                    { "type": "string" },
                    { "type": "number" },
                    { "type": "boolean" }
                ]
            }
        })
    }
}

fn common_case_properties(target: &mut Map<String, Value>, for_update: bool) {
    target.insert(
        "name".into(),
        json!({ "type": "string", "description": "用例名称，如「正常发送」" }),
    );
    target.insert(
        "connectionId".into(),
        json!({ "type": "string", "description": "主发送地址 ID，必须在项目 connectionIds 中；仅传 connectionId 时会自动设置 connectionIds" }),
    );
    target.insert(
        "connectionIds".into(),
        json!({ "type": "array", "items": { "type": "string" }, "minItems": 1, "maxItems": 100, "description": "发送地址 ID 列表，第一个作为 connectionId" }),
    );
    target.insert(
        "kafkaPartition".into(),
        json!({
            "type": if for_update { json!(["integer", "null"]) } else { json!("integer") },
            "minimum": 0,
            "maximum": i32::MAX,
            "description": "Kafka 发送分区。省略时自动分配，更新时可用 null 清除。"
        }),
    );
    target.insert(
        "intervalMs".into(),
        json!({ "type": "integer", "minimum": 10, "maximum": 86400000, "description": "发送间隔（毫秒）" }),
    );
    target.insert(
        "count".into(),
        json!({ "type": "integer", "minimum": 0, "description": "发送次数，0 表示持续发送" }),
    );
    target.insert(
        "signals".into(),
        signals_prop(for_update, if for_update {
            "要设置的信号值（key → 值），与现有信号合并；null 表示移除该信号。配合 replaceSignals:true 可整体替换"
        } else {
            "初始信号值映射（key → 值），key 可用 list_case_signals 查询，如 pma:2、point:xxx、field:xxx"
        }),
    );
    if for_update {
        target.insert(
            "replaceSignals".into(),
            json!({ "type": "boolean", "description": "为 true 时 signals 会替换全部已选信号；默认 false 合并/更新" }),
        );
    }
    target.insert(
        "trainNumber".into(),
        json!({ "type": "string", "description": "列车编号（1–4 位数字）；null 可移除" }),
    );
    target.insert(
        "variables".into(),
        json!({ "type": "object", "additionalProperties": { "type": "string" }, "description": "用例变量覆盖值；null 可移除" }),
    );
    target.insert(
        "generators".into(),
        json!({ "type": "object", "description": "动态信号规则：{ 信号key: { mode: 'random', min: '0', max: '100' } | { mode: 'function', code: 'return index % 10;' } }；null 可移除" }),
    );
    target.insert(
        "generatorOffsetMinutes".into(),
        json!({ "type": "integer", "minimum": -1439, "maximum": 1439, "description": "函数生成时区偏移（分钟）；null 可移除" }),
    );
    target.insert(
        "jsonText".into(),
        json!({ "type": ["string", "null"], "description": "JSON 消息文本模式；设置后忽略信号，不能与 fleet/scenario 同时使用；null 可移除并恢复信号模式" }),
    );
    target.insert(
        "fleet".into(),
        json!({ "type": ["object", "null"], "description": "多列车配置 { numbers: '0001-0030', staggerMs: 1000, fieldId?: '...', kafkaPartitions?: { '0001': 0, '0002': 1 } }；null 可移除" }),
    );
    target.insert(
        "schedule".into(),
        json!({ "type": ["object", "null"], "description": "定时配置 { start: '2026-12-31T08:30', end?: '...', repeat: 'once' | 'daily' }；null 可移除" }),
    );
    target.insert(
        "scenario".into(),
        json!({ "type": ["object", "null"], "description": "故障场景 { repeat: boolean, stages: [{ name, durationMs, transition: 'step' | 'linear' }], tracks: { 信号key: [每阶段值] } }；null 可移除" }),
    );
}

pub fn tool_definitions() -> Vec<Value> {
    let mut create_props = Map::new();
    create_props.insert("project".into(), project_prop());
    create_props.insert(
        "id".into(),
        json!({ "type": "string", "description": "可选用例 ID；不填自动生成 UUID" }),
    );
    common_case_properties(&mut create_props, false);

    let mut update_props = Map::new();
    update_props.insert("project".into(), project_prop());
    update_props.insert("case".into(), case_prop());
    common_case_properties(&mut update_props, true);
    update_props.insert(
        "patch".into(),
        json!({ "type": "object", "description": "可选：与顶层字段相同结构的补丁对象；顶层参数优先" }),
    );

    let mut definitions = crate::mcp_project::definitions();
    definitions.extend(vec![
        json!({
            "name": "list_projects",
            "description": "列出 SendP 工作区中的项目、发送用例摘要、报文模板和通信地址。先调用此工具获取 project ID。",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "list_cases",
            "description": "列出指定项目下的发送用例（含当前信号值、间隔、次数、连接等摘要）。",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project_prop() },
                "required": ["project"]
            }
        }),
        json!({
            "name": "get_case",
            "description": "获取指定用例的完整配置，包括信号、变量、动态规则、列车、定时、故障场景和 JSON 消息。",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project_prop(), "case": case_prop() },
                "required": ["project", "case"]
            }
        }),
        json!({
            "name": "list_case_signals",
            "description": "查询指定项目当前模板可用的信号目录（内置 PMA8T 信号、项目点表信号或手工报文字段），返回信号 key 与类型、默认值等。内置 PMA8T 约 2.4 万条，建议使用 query/system/kind 筛选并分页。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project_prop(),
                    "vids": {"type":"array","minItems":1,"items":{"type":"string","minLength":1},"description":"多个 VID 精确匹配，返回 missingVids 列出项目中不存在的 VID，可与其他条件组合"},
                    "query": { "type": "string", "description": "关键字，匹配 key、ID、名称、描述、系统、类型等" },
                    "system": { "type": "string", "description": "按系统筛选，如 EDCU" },
                    "kind": { "type": "string", "description": "按类型筛选，如 UNSIGNED16、BOOLEAN1、point/field" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 1000, "description": "返回条数，默认 100，最大 1000" },
                    "offset": { "type": "integer", "minimum": 0, "description": "分页偏移，默认 0" }
                },
                "required": ["project"]
            }
        }),
        json!({
            "name": "create_case",
            "description": "在指定项目中新建发送用例，可一次设置信号值、名称、发送地址、间隔、次数、变量、列车编号、动态规则、多列车、定时、故障场景或 JSON 消息。会按 SendP 规则校验信号 key 与取值。",
            "inputSchema": {
                "type": "object",
                "properties": create_props,
                "required": ["project"]
            }
        }),
        json!({
            "name": "update_case",
            "description": "更新指定用例的信息或配置。只传需要修改的字段；signals 默认合并，值设为 null 可移除信号，replaceSignals:true 可整体替换；jsonText/trainNumber/variables/generators/fleet/schedule/scenario 等传 null 可移除。",
            "inputSchema": {
                "type": "object",
                "properties": update_props,
                "required": ["project", "case"]
            }
        }),
        json!({
            "name": "set_case_signals",
            "description": "便捷地设置或移除用例中信号的取值。signals 为 { 信号key: 值 }；默认合并，replace:true 时整体替换。仅适用于非 JSON 消息模式的用例。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project_prop(),
                    "case": case_prop(),
                    "signals": signals_prop(true, "信号 key → 值；null 表示移除该信号"),
                    "replace": { "type": "boolean", "description": "为 true 时替换全部已选信号；默认 false" }
                },
                "required": ["project", "case", "signals"]
            }
        }),
        json!({
            "name": "delete_case",
            "description": "删除指定项目中的一个发送用例。",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project_prop(), "case": case_prop() },
                "required": ["project", "case"]
            }
        }),
    ]);
    definitions
}

fn tool_result(value: Value) -> Value {
    json!({
        "content": [{ "type": "text", "text": serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string()) }],
        "isError": false
    })
}

fn tool_error(message: impl AsRef<str>) -> Value {
    json!({
        "content": [{ "type": "text", "text": message.as_ref() }],
        "isError": true
    })
}

fn read_workspace(store: &WorkspaceStore) -> Result<Value, String> {
    let file = store.read()?.ok_or_else(|| {
        "未找到 SendP 工作区文件。请先启动一次 SendP 桌面应用以创建本地工作区。".to_string()
    })?;
    let value: Value =
        serde_json::from_str(&file.content).map_err(|e| format!("工作区文件格式错误：{e}"))?;
    if !value.is_object() {
        return Err("工作区文件格式错误：根节点必须是对象。".into());
    }
    Ok(value)
}

fn call_tool(name: &str, args: &Map<String, Value>) -> Result<Value, String> {
    let store = WorkspaceStore::from_config_dir()?;
    let query = |workspace: &Value| -> Result<Value, String> {
        match name {
            "get_packet" => crate::mcp_project::get_packet(workspace, args),
            "list_projects" => mcp_case::list_projects(workspace),
            "list_cases" => mcp_case::list_cases(workspace, args),
            "get_case" => mcp_case::get_case(workspace, args),
            "list_case_signals" => mcp_case::list_case_signals(workspace, args),
            _ => Err("未知工具。".into()),
        }
    };
    match name {
        "get_packet" | "list_projects" | "list_cases" | "get_case" | "list_case_signals" => {
            let workspace = read_workspace(&store)?;
            query(&workspace)
        }
        "create_project" | "configure_connection" | "configure_packet" => {
            store.modify(|ws| crate::mcp_project::apply(ws, name, args))
        }
        "create_case" => store.modify(|workspace| mcp_case::create_case(workspace, args)),
        "update_case" => store.modify(|workspace| mcp_case::update_case(workspace, args)),
        "set_case_signals" => store.modify(|workspace| mcp_case::set_case_signals(workspace, args)),
        "delete_case" => store.modify(|workspace| mcp_case::delete_case(workspace, args)),
        _ => Err(format!("未知工具：{name}")),
    }
}

fn handle_tool_call(params: &Value) -> Result<Value, (i64, String)> {
    let params = params
        .as_object()
        .ok_or((-32602, "tools/call 参数必须是对象。".to_string()))?;
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or((-32602, "tools/call 缺少工具名 name。".to_string()))?;
    if !tool_names().contains(&name) {
        return Err((-32602, format!("未知工具：{name}")));
    }
    let args = match params.get("arguments") {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(map)) => map.clone(),
        Some(_) => return Err((-32602, "tools/call 的 arguments 必须是对象。".to_string())),
    };
    match call_tool(name, &args) {
        Ok(value) => Ok(tool_result(value)),
        Err(error) => Ok(tool_error(error)),
    }
}

fn response(id: Value, result: Result<Value, (i64, String)>) -> Value {
    match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => {
            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
        }
    }
}

fn handle_request(method: &str, params: &Value) -> Result<Value, (i64, String)> {
    let dir = config_dir().map_err(|e| (-32603, e))?;
    dispatch_in(&dir, method, params)
}

fn dispatch_in(
    dir: &std::path::Path,
    method: &str,
    params: &Value,
) -> Result<Value, (i64, String)> {
    if !enabled_in(dir) {
        return Err((
            -32000,
            "MCP is disabled. Enable it in SendP / 使用说明 → MCP 服务。".into(),
        ));
    }
    match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_PROTOCOL_VERSION);
            let version = if SUPPORTED_PROTOCOL_VERSIONS.contains(&requested) {
                requested
            } else {
                DEFAULT_PROTOCOL_VERSION
            };
            Ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "sendp", "version": env!("CARGO_PKG_VERSION") },
                "instructions": "SendP MCP 服务用于读取和修改本地 SendP 桌面应用的工作区（项目与发送用例）。可使用 create_project 新建项目、configure_connection 添加或修改地址、get_packet 查看报文、configure_packet 配置动态字段和变量。调用 list_projects 获取项目，再调用 list_case_signals 查询可选信号 key，使用 create_case / update_case / set_case_signals 设置用例信息与信号值。修改会写入共享工作区文件，SendP 桌面应用打开时会自动同步；请保持桌面应用已启动并完成一次保存。"
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tool_definitions() })),
        "tools/call" => handle_tool_call(params),
        other => Err((-32601, format!("不支持的方法：{other}"))),
    }
}

/// Handle one newline-delimited JSON-RPC message. Returns None for notifications.
pub fn handle_line(line: &str) -> Option<Value> {
    let message: Value = match serde_json::from_str(line) {
        Ok(value) => value,
        Err(error) => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": format!("JSON 解析失败：{error}") }
            }))
        }
    };
    let object = match message.as_object() {
        Some(object) => object,
        None => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32600, "message": "请求必须是 JSON 对象。" }
            }))
        }
    };
    let id = object.get("id").cloned();
    let method = object.get("method").and_then(Value::as_str);
    let Some(method) = method else {
        // Ignore responses from the client; only requests and notifications are expected.
        return id.map(|id| {
            response(
                id,
                Err((-32600, "缺少 JSON-RPC 方法名 method。".to_string())),
            )
        });
    };
    // Notifications (including notifications/initialized) never receive a response.
    if id.is_none() {
        return None;
    }
    let id = id.unwrap_or(Value::Null);
    let params = object.get("params").cloned().unwrap_or(Value::Null);
    Some(response(id, handle_request(method, &params)))
}

pub fn run_stdio() -> i32 {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut output = io::BufWriter::new(stdout.lock());
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(error) => {
                eprintln!("SendP MCP 读取标准输入失败：{error}");
                return 1;
            }
        };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(answer) = handle_line(&line) {
            if writeln!(output, "{}", answer).is_err() || output.flush().is_err() {
                return 1;
            }
        }
    }
    0
}

pub fn workspace_path_debug() -> Result<String, String> {
    Ok(config_dir()?
        .join(WORKSPACE_FILE)
        .to_string_lossy()
        .into_owned())
}

#[cfg(test)]
mod switch_tests {
    use super::*;
    #[test]
    fn checks_permission_on_every_request() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let request = |method| dispatch_in(dir, method, &json!({}));
        assert!(request("initialize").is_err());
        save_enabled(dir, true).unwrap();
        assert!(request("initialize").is_ok());
        assert!(request("tools/list").is_ok());
        save_enabled(dir, false).unwrap();
        for method in ["tools/list", "tools/call", "initialize"] {
            assert_eq!(request(method).unwrap_err().0, -32000);
        }
    }
}
