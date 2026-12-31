use crate::mcp_catalog::{validate_signal_value, SignalDef};
use crate::mcp_validate::{
    case_index, catalog_for_project, coerce_signal_value, object, optional_string, project_index,
    signal_map_input, validate_case,
};
use rand::RngCore;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

pub fn new_id() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let mut text = String::with_capacity(36);
    for (index, byte) in bytes.iter().enumerate() {
        if matches!(index, 4 | 6 | 8 | 10) {
            text.push('-');
        }
        text.push_str(&format!("{byte:02x}"));
    }
    text
}

fn projects_mut(workspace: &mut Value) -> Result<&mut Vec<Value>, String> {
    workspace
        .get_mut("projects")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "工作区还没有项目，请先在 SendP 中创建项目。".to_string())
}

fn validate_project_case(
    workspace: &Value,
    project_index: usize,
    case: &Value,
) -> Result<(), String> {
    let project = &workspace["projects"][project_index];
    let context = catalog_for_project(workspace, project)?;
    // Check duplicate case ids against the current project state.
    validate_case(workspace, project, case, &context)
}

fn find_case_index(project: &Value, ident: &str) -> Result<usize, String> {
    case_index(project, ident)
}

fn resolve_project_identifier(args: &Map<String, Value>) -> Result<String, String> {
    for key in ["project", "projectId", "projectName"] {
        if let Some(value) = args.get(key) {
            if let Some(text) = value.as_str() {
                if !text.trim().is_empty() {
                    return Ok(text.to_string());
                }
            }
            return Err(format!("参数 {key} 必须是非空字符串。"));
        }
    }
    Err("缺少项目参数 project（项目 ID 或名称）。".into())
}

fn resolve_case_identifier(args: &Map<String, Value>) -> Result<String, String> {
    for key in ["case", "caseId", "caseName"] {
        if let Some(value) = args.get(key) {
            if let Some(text) = value.as_str() {
                if !text.trim().is_empty() {
                    return Ok(text.to_string());
                }
            }
            return Err(format!("参数 {key} 必须是非空字符串。"));
        }
    }
    Err("缺少用例参数 case（用例 ID 或名称）。".into())
}

pub fn list_projects(workspace: &Value) -> Result<Value, String> {
    let projects = workspace
        .get("projects")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut output = Vec::new();
    for project in &projects {
        output.push(json!({
            "id": project.get("id"),
            "name": project.get("name"),
            "description": project.get("description"),
            "templateId": project.get("templateId"),
            "connectionIds": project.get("connectionIds"),
            "trainNumbers": project.get("trainNumbers"),
            "configured": project.get("configured"),
            "caseCount": project.get("cases").and_then(Value::as_array).map(Vec::len).unwrap_or(0),
            "cases": project.get("cases").and_then(Value::as_array).map(|cases| {
                cases.iter().map(|c| json!({
                    "id": c.get("id"),
                    "name": c.get("name"),
                    "intervalMs": c.get("intervalMs"),
                    "kafkaPartition": c.get("kafkaPartition"),
                    "count": c.get("count"),
                    "signalCount": c.get("signals").and_then(Value::as_object).map(Map::len).unwrap_or(0),
                    "jsonMode": c.get("jsonText").is_some_and(|v| !v.is_null()),
                })).collect::<Vec<_>>()
            }).unwrap_or_default(),
        }));
    }
    let templates: Vec<Value> = workspace
        .get("templates")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .map(|t| {
                    json!({
                        "id": t.get("id"),
                        "name": t.get("name"),
                        "description": t.get("description"),
                        "profile": t.get("profile"),
                        "mode": t.get("mode"),
                        "hasPointTable": t.get("signalTable").is_some(),
                        "pointTable": t.get("signalTable").and_then(|s| s.get("id")),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let connections: Vec<Value> = workspace
        .get("connections")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .map(|c| {
                    json!({
                        "id": c.get("id"),
                        "name": c.get("name"),
                        "protocol": c.get("protocol"),
                        "host": c.get("host"),
                        "port": c.get("port"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({
        "projects": output,
        "templates": templates,
        "connections": connections,
        "activeProjectHint": "使用 project 参数传入项目 ID 或名称调用其他工具。",
    }))
}

pub fn list_cases(workspace: &Value, args: &Map<String, Value>) -> Result<Value, String> {
    let ident = resolve_project_identifier(args)?;
    let index = project_index(workspace, &ident)?;
    let project = &workspace["projects"][index];
    let cases: Vec<Value> = project
        .get("cases")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .map(|c| {
                    json!({
                        "id": c.get("id"),
                        "name": c.get("name"),
                        "connectionId": c.get("connectionId"),
                        "connectionIds": c.get("connectionIds"),
                        "intervalMs": c.get("intervalMs"),
                        "kafkaPartition": c.get("kafkaPartition"),
                        "count": c.get("count"),
                        "trainNumber": c.get("trainNumber"),
                        "signalCount": c.get("signals").and_then(Value::as_object).map(Map::len).unwrap_or(0),
                        "signals": c.get("signals"),
                        "jsonMode": c.get("jsonText").is_some_and(|v| !v.is_null()),
                        "hasFleet": c.get("fleet").is_some_and(|v| !v.is_null()),
                        "hasSchedule": c.get("schedule").is_some_and(|v| !v.is_null()),
                        "hasScenario": c.get("scenario").is_some_and(|v| !v.is_null()),
                        "hasGenerators": c.get("generators").is_some_and(|v| !v.is_null()),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({
        "project": {
            "id": project.get("id"),
            "name": project.get("name"),
        },
        "cases": cases,
    }))
}

pub fn get_case(workspace: &Value, args: &Map<String, Value>) -> Result<Value, String> {
    let project_ident = resolve_project_identifier(args)?;
    let case_ident = resolve_case_identifier(args)?;
    let project_index = project_index(workspace, &project_ident)?;
    let project = &workspace["projects"][project_index];
    let index = find_case_index(project, &case_ident)?;
    let case = &project["cases"][index];
    Ok(json!({
        "project": {
            "id": project.get("id"),
            "name": project.get("name"),
            "templateId": project.get("templateId"),
        },
        "case": case,
    }))
}

pub fn list_case_signals(workspace: &Value, args: &Map<String, Value>) -> Result<Value, String> {
    let project_ident = resolve_project_identifier(args)?;
    let project_index = project_index(workspace, &project_ident)?;
    let project = &workspace["projects"][project_index];
    let context = catalog_for_project(workspace, project)?;
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let system = args
        .get("system")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let kind = args
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(100)
        .clamp(1, 1000) as usize;
    let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let mut requested = BTreeSet::new();
    if let Some(input) = args.get("vids") {
        let list = input
            .as_array()
            .filter(|v| !v.is_empty())
            .ok_or("vids 必须是非空数组")?;
        for vid in list {
            requested.insert(
                vid.as_str()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .ok_or("VID 必须为非空字符串")?,
            );
        }
    }
    let mut missing = requested.clone();
    let filtered: Vec<&SignalDef> = context
        .catalog
        .signals
        .iter()
        .filter(|signal| {
            if !requested.is_empty() {
                if !requested.contains(signal.id.as_str()) {
                    return false;
                }
                missing.remove(signal.id.as_str());
            }
            if !system.is_empty() && !signal.system.to_lowercase().contains(&system) {
                return false;
            }
            if !kind.is_empty() && !signal.kind.to_lowercase().contains(&kind) {
                return false;
            }
            if query.is_empty() {
                return true;
            }
            [
                signal.key.as_str(),
                signal.id.as_str(),
                signal.name.as_str(),
                signal.description.as_str(),
                signal.system.as_str(),
                signal.kind.as_str(),
                signal.car.as_deref().unwrap_or(""),
                signal.port.as_deref().unwrap_or(""),
            ]
            .iter()
            .any(|text| text.to_lowercase().contains(&query))
        })
        .collect();
    let total = filtered.len();
    let page: Vec<Value> = filtered
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(SignalDef::to_json)
        .collect();
    Ok(json!({
        "project": {
            "id": project.get("id"),
            "name": project.get("name"),
            "templateId": project.get("templateId"),
        },
        "missingVids": missing,
        "catalogMode": context.catalog.mode,
        "total": total,
        "offset": offset,
        "limit": limit,
        "returned": page.len(),
        "signals": page,
        "hint": if total == 0 { json!("没有匹配信号。可减少 query/system/kind 筛选条件；内置 PMA8T 信号量较大，建议先按 system、车号或信号 ID 搜索。") } else { Value::Null },
    }))
}

fn default_connection_ids(project: &Value) -> Vec<String> {
    project
        .get("connectionIds")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn apply_signal_entries(
    signals: &mut Map<String, Value>,
    entries: Vec<(String, Option<String>)>,
    replace: bool,
) {
    if replace {
        signals.clear();
    }
    for (key, value) in entries {
        match value {
            Some(value) => {
                signals.insert(key, Value::String(value));
            }
            None => {
                signals.remove(&key);
            }
        }
    }
}

fn prune_dynamic_rules(case: &mut Value) {
    let signal_keys: BTreeSet<String> = case
        .get("signals")
        .and_then(Value::as_object)
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default();
    if let Some(generators) = case.get_mut("generators").and_then(Value::as_object_mut) {
        generators.retain(|key, _| signal_keys.contains(key));
        if generators.is_empty() {
            if let Some(map) = case.as_object_mut() {
                map.remove("generators");
            }
        }
    }
    if let Some(tracks) = case
        .get_mut("scenario")
        .and_then(|s| s.get_mut("tracks"))
        .and_then(Value::as_object_mut)
    {
        tracks.retain(|key, _| signal_keys.contains(key));
    }
    let empty_scenario = case
        .get("scenario")
        .and_then(|s| s.get("tracks"))
        .and_then(Value::as_object)
        .map(|tracks| tracks.is_empty())
        .unwrap_or(false);
    if empty_scenario {
        if let Some(map) = case.as_object_mut() {
            map.remove("scenario");
        }
    }
}

fn case_from_args(
    workspace: &Value,
    project: &Value,
    args: &Map<String, Value>,
) -> Result<Value, String> {
    let normalized = if let Some(nested) = args.get("case") {
        match nested {
            Value::Object(nested) => {
                let mut merged = nested.clone();
                for (key, value) in args {
                    if key != "project"
                        && key != "projectId"
                        && key != "projectName"
                        && key != "case"
                    {
                        merged.insert(key.clone(), value.clone());
                    }
                }
                merged
            }
            _ => args.clone(),
        }
    } else {
        args.clone()
    };
    let args = &normalized;
    let id = match args.get("id") {
        Some(Value::String(value)) if !value.trim().is_empty() => value.clone(),
        Some(Value::Null) | None => new_id(),
        _ => return Err("用例 id 必须是非空字符串。".into()),
    };
    let existing = project.get("cases").and_then(Value::as_array);
    if existing
        .map(|cases| {
            cases
                .iter()
                .any(|c| c.get("id").and_then(Value::as_str) == Some(&id))
        })
        .unwrap_or(false)
    {
        return Err(format!("用例 ID {id} 已存在。"));
    }
    let next_number = existing.map(Vec::len).unwrap_or(0) + 1;
    let name = optional_string(args, "name")?.unwrap_or_else(|| format!("用例 {next_number}"));
    let connection_ids: Vec<String> = match args.get("connectionIds") {
        Some(Value::Array(list)) => list
            .iter()
            .map(|v| {
                v.as_str()
                    .map(str::to_string)
                    .ok_or_else(|| "connectionIds 的元素必须是字符串。".to_string())
            })
            .collect::<Result<_, _>>()?,
        Some(Value::Null) | None => match optional_string(args, "connectionId")? {
            Some(id) => vec![id],
            None => default_connection_ids(project)
                .into_iter()
                .take(1)
                .collect(),
        },
        _ => return Err("connectionIds 必须是字符串数组。".into()),
    };
    let connection_id = match optional_string(args, "connectionId")? {
        Some(id) if !id.is_empty() => id,
        _ => connection_ids
            .first()
            .cloned()
            .ok_or_else(|| "项目没有可用的通信地址。".to_string())?,
    };
    let interval_ms = match args.get("intervalMs") {
        Some(Value::Number(n)) => n
            .as_i64()
            .ok_or_else(|| "intervalMs 必须是整数。".to_string())?,
        Some(_) => return Err("intervalMs 必须是整数。".into()),
        None => 500,
    };
    let count = match args.get("count") {
        Some(Value::Number(n)) => n
            .as_i64()
            .ok_or_else(|| "count 必须是非负整数。".to_string())?,
        Some(_) => return Err("count 必须是整数。".into()),
        None => 10,
    };
    let mut signals = Map::new();
    if let Some(value) = args.get("signals") {
        if !value.is_null() {
            for (key, value) in object(value)?.clone() {
                if !value.is_null() {
                    signals.insert(key, Value::String(coerce_signal_value(&value)?));
                }
            }
        }
    }
    let mut case = Map::new();
    case.insert("id".into(), json!(id));
    case.insert("name".into(), json!(name));
    case.insert("connectionId".into(), json!(connection_id));
    case.insert("connectionIds".into(), json!(connection_ids));
    case.insert("intervalMs".into(), json!(interval_ms));
    case.insert("count".into(), json!(count));
    case.insert("signals".into(), Value::Object(signals));
    for key in [
        "variables",
        "generators",
        "jsonText",
        "trainNumber",
        "fleet",
        "schedule",
        "scenario",
        "generatorOffsetMinutes",
        "kafkaPartition",
    ] {
        if let Some(value) = args.get(key) {
            if !value.is_null() {
                case.insert(key.into(), value.clone());
            }
        }
    }
    let mut value = Value::Object(case);
    prune_dynamic_rules(&mut value);
    let project_index = workspace
        .get("projects")
        .and_then(Value::as_array)
        .and_then(|projects| {
            projects
                .iter()
                .position(|p| p.get("id") == project.get("id"))
        })
        .ok_or_else(|| "项目不存在。".to_string())?;
    validate_project_case(workspace, project_index, &value)?;
    Ok(value)
}

fn update_case_at(
    workspace: &Value,
    project_index: usize,
    case_index: usize,
    args: &Map<String, Value>,
    nested_key: &str,
) -> Result<Value, String> {
    let project = &workspace["projects"][project_index];
    let original = &project["cases"][case_index];
    let mut case = original.clone();
    let map = case
        .as_object_mut()
        .ok_or_else(|| "用例数据格式无效。".to_string())?;
    let nested: Option<&Map<String, Value>> = args
        .get(nested_key)
        .or_else(|| {
            if nested_key == "patch" {
                None
            } else {
                args.get("patch")
            }
        })
        .and_then(Value::as_object);
    let mut patch = Map::new();
    if let Some(obj) = nested {
        patch.extend(obj.clone());
    }
    // Flat arguments override nested objects.
    for (key, value) in args {
        if matches!(
            key.as_str(),
            "project" | "projectId" | "projectName" | "case" | "caseId" | "caseName" | "patch"
        ) || key == nested_key
        {
            continue;
        }
        patch.insert(key.clone(), value.clone());
    }
    let replace_signals = patch
        .get("replaceSignals")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    for key in [
        "name",
        "connectionId",
        "connectionIds",
        "intervalMs",
        "count",
    ] {
        if let Some(value) = patch.get(key) {
            if value.is_null() {
                return Err(format!("{key} 不能为空。"));
            }
            map.insert(key.into(), value.clone());
        }
    }
    if patch.contains_key("connectionIds") && !patch.contains_key("connectionId") {
        if let Some(first) = map
            .get("connectionIds")
            .and_then(Value::as_array)
            .and_then(|list| list.first())
            .and_then(Value::as_str)
            .map(str::to_string)
        {
            map.insert("connectionId".into(), Value::String(first));
        }
    } else if patch.contains_key("connectionId") && !patch.contains_key("connectionIds") {
        if let Some(id) = map
            .get("connectionId")
            .and_then(Value::as_str)
            .map(str::to_string)
        {
            map.insert("connectionIds".into(), json!([id]));
        }
    }
    if let Some(signals) = patch.get("signals") {
        let entries = signal_map_input(signals)?;
        let target = map
            .entry("signals")
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .ok_or_else(|| "用例 signals 数据格式无效。".to_string())?;
        apply_signal_entries(target, entries, replace_signals);
    }
    for key in ["variables", "generators", "jsonText"] {
        if let Some(value) = patch.get(key) {
            map.insert(key.into(), value.clone());
        }
    }
    for key in [
        "trainNumber",
        "fleet",
        "schedule",
        "scenario",
        "generatorOffsetMinutes",
        "kafkaPartition",
    ] {
        if let Some(value) = patch.get(key) {
            if value.is_null() {
                map.remove(key);
            } else {
                map.insert(key.into(), value.clone());
            }
        }
    }
    let mut value = Value::Object(map.clone());
    prune_dynamic_rules(&mut value);
    validate_project_case(workspace, project_index, &value)?;
    Ok(value)
}

pub fn create_case(workspace: &mut Value, args: &Map<String, Value>) -> Result<Value, String> {
    let project_ident = resolve_project_identifier(args)?;
    let project_index = project_index(workspace, &project_ident)?;
    let project = &workspace["projects"][project_index];
    let case = case_from_args(workspace, project, args)?;
    projects_mut(workspace)?[project_index]
        .get_mut("cases")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "项目用例列表无效。".to_string())?
        .push(case.clone());
    Ok(json!({ "projectId": workspace["projects"][project_index]["id"], "case": case }))
}

pub fn update_case(workspace: &mut Value, args: &Map<String, Value>) -> Result<Value, String> {
    let project_ident = resolve_project_identifier(args)?;
    let case_ident = resolve_case_identifier(args)?;
    let project_index = project_index(workspace, &project_ident)?;
    let project = &workspace["projects"][project_index];
    let case_index = find_case_index(project, &case_ident)?;
    let case = update_case_at(workspace, project_index, case_index, args, "patch")?;
    workspace["projects"][project_index]["cases"][case_index] = case.clone();
    Ok(json!({ "projectId": workspace["projects"][project_index]["id"], "case": case }))
}

pub fn set_case_signals(workspace: &mut Value, args: &Map<String, Value>) -> Result<Value, String> {
    let project_ident = resolve_project_identifier(args)?;
    let case_ident = resolve_case_identifier(args)?;
    let signals = args
        .get("signals")
        .ok_or_else(|| "缺少 signals 参数（对象：信号 key → 值，null 表示移除）。".to_string())?;
    if !signals.is_object() {
        return Err(
            "signals 必须是对象：信号 key → 值（字符串、数字或布尔值，null 表示移除）。".into(),
        );
    }
    let project_index = project_index(workspace, &project_ident)?;
    let project = &workspace["projects"][project_index];
    let case_index = find_case_index(project, &case_ident)?;
    let original = &project["cases"][case_index];
    if original.get("jsonText").is_some_and(|v| !v.is_null()) {
        return Err(
            "该用例处于 JSON 消息模式；请先用 update_case 删除 jsonText 后再设置信号。".into(),
        );
    }
    // Validate key existence and value bounds up front for clear errors.
    let context = catalog_for_project(workspace, original_project(workspace, project_index))?;
    let entries = signal_map_input(signals)?;
    for (key, value) in &entries {
        let signal = context.get(key)?;
        if let Some(value) = value {
            validate_signal_value(signal, value)?;
        }
        if let Some(rule) = original.get("generators").and_then(|g| g.get(key)) {
            let _ = rule;
        }
    }
    let replace = args
        .get("replace")
        .or_else(|| args.get("replaceSignals"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut case = original.clone();
    let map = case
        .as_object_mut()
        .ok_or_else(|| "用例数据格式无效。".to_string())?;
    let target = map
        .entry("signals")
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(|| "用例 signals 数据格式无效。".to_string())?;
    apply_signal_entries(target, entries, replace);
    let mut value = Value::Object(map.clone());
    prune_dynamic_rules(&mut value);
    let context = catalog_for_project(workspace, original_project(workspace, project_index))?;
    validate_case(
        workspace,
        original_project(workspace, project_index),
        &value,
        &context,
    )?;
    workspace["projects"][project_index]["cases"][case_index] = value.clone();
    Ok(json!({
        "projectId": workspace["projects"][project_index]["id"],
        "case": value,
    }))
}

fn original_project(workspace: &Value, index: usize) -> &Value {
    &workspace["projects"][index]
}

pub fn delete_case(workspace: &mut Value, args: &Map<String, Value>) -> Result<Value, String> {
    let project_ident = resolve_project_identifier(args)?;
    let case_ident = resolve_case_identifier(args)?;
    let project_index = project_index(workspace, &project_ident)?;
    let project = &workspace["projects"][project_index];
    let case_index = find_case_index(project, &case_ident)?;
    let removed = projects_mut(workspace)?[project_index]["cases"]
        .as_array_mut()
        .ok_or_else(|| "项目用例列表无效。".to_string())?
        .remove(case_index);
    Ok(json!({
        "projectId": workspace["projects"][project_index]["id"],
        "deleted": { "id": removed.get("id"), "name": removed.get("name") },
    }))
}
