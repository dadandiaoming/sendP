use crate::mcp_catalog::{
    catalog_for_template, numeric_kind, validate_numeric_value, validate_signal_value, Catalog,
    SignalDef,
};
use chrono::NaiveDateTime;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

const DAY: i64 = 86_400_000;
const MAX_SESSIONS: usize = 100;

pub fn object<'a>(value: &'a Value) -> Result<&'a Map<String, Value>, String> {
    value
        .as_object()
        .ok_or_else(|| "参数必须是 JSON 对象。".to_string())
}

pub fn string_arg(args: &Map<String, Value>, key: &str) -> Result<String, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("缺少字符串参数 {key}。"))
}

pub fn optional_string(args: &Map<String, Value>, key: &str) -> Result<Option<String>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(format!("参数 {key} 必须是字符串。")),
    }
}

pub fn project_index(workspace: &Value, ident: &str) -> Result<usize, String> {
    let projects = workspace
        .get("projects")
        .and_then(Value::as_array)
        .ok_or_else(|| "工作区还没有项目，请先在 SendP 中创建项目。".to_string())?;
    let by_id: Vec<usize> = projects
        .iter()
        .enumerate()
        .filter(|(_, p)| p.get("id").and_then(Value::as_str) == Some(ident))
        .map(|(i, _)| i)
        .collect();
    if let Some(index) = by_id.first() {
        return Ok(*index);
    }
    let by_name: Vec<usize> = projects
        .iter()
        .enumerate()
        .filter(|(_, p)| p.get("name").and_then(Value::as_str) == Some(ident))
        .map(|(i, _)| i)
        .collect();
    match by_name.as_slice() {
        [index] => Ok(*index),
        [] => {
            let names: Vec<String> = projects
                .iter()
                .map(|p| {
                    format!(
                        "{}({})",
                        p.get("name").and_then(Value::as_str).unwrap_or("未命名"),
                        p.get("id").and_then(Value::as_str).unwrap_or("?")
                    )
                })
                .collect();
            Err(format!(
                "未找到项目「{ident}」。可用项目：{}",
                if names.is_empty() {
                    "无".into()
                } else {
                    names.join("、")
                }
            ))
        }
        _ => Err(format!("存在多个同名项目「{ident}」，请改用项目 ID。")),
    }
}

pub fn case_index(project: &Value, ident: &str) -> Result<usize, String> {
    let cases = project
        .get("cases")
        .and_then(Value::as_array)
        .ok_or_else(|| "项目用例列表无效。".to_string())?;
    if let Some((index, _)) = cases
        .iter()
        .enumerate()
        .find(|(_, c)| c.get("id").and_then(Value::as_str) == Some(ident))
    {
        return Ok(index);
    }
    let matches: Vec<usize> = cases
        .iter()
        .enumerate()
        .filter(|(_, c)| c.get("name").and_then(Value::as_str) == Some(ident))
        .map(|(i, _)| i)
        .collect();
    match matches.as_slice() {
        [index] => Ok(*index),
        [] => {
            let names: Vec<String> = cases
                .iter()
                .map(|c| {
                    format!(
                        "{}({})",
                        c.get("name").and_then(Value::as_str).unwrap_or("未命名"),
                        c.get("id").and_then(Value::as_str).unwrap_or("?")
                    )
                })
                .collect();
            Err(format!(
                "未找到用例「{ident}」。可用用例：{}",
                if names.is_empty() {
                    "无".into()
                } else {
                    names.join("、")
                }
            ))
        }
        _ => Err(format!("存在多个同名用例「{ident}」，请改用例 ID。")),
    }
}

pub struct CatalogContext {
    pub catalog: Catalog,
    pub by_key: BTreeMap<String, SignalDef>,
}

impl CatalogContext {
    pub fn if_exists(&self, key: &str) -> bool {
        self.by_key.contains_key(key)
    }
    pub fn get(&self, key: &str) -> Result<&SignalDef, String> {
        self.by_key
            .get(key)
            .ok_or_else(|| format!("信号 {key} 不存在于当前项目模板的可选信号中。"))
    }
}

pub fn catalog_for_project(workspace: &Value, project: &Value) -> Result<CatalogContext, String> {
    let template_id = project
        .get("templateId")
        .and_then(Value::as_str)
        .ok_or_else(|| "项目缺少报文模板。".to_string())?;
    let template = workspace
        .get("templates")
        .and_then(Value::as_array)
        .and_then(|templates| {
            templates
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(template_id))
        })
        .ok_or_else(|| format!("项目关联的报文模板 {template_id} 不存在。"))?;
    let catalog = catalog_for_template(template, workspace)?;
    let by_key = catalog
        .signals
        .iter()
        .cloned()
        .map(|signal| (signal.key.clone(), signal))
        .collect();
    Ok(CatalogContext { catalog, by_key })
}

pub fn coerce_signal_value(value: &Value) -> Result<String, String> {
    match value {
        Value::String(s) => Ok(s.clone()),
        Value::Number(n) => Ok(n.to_string()),
        Value::Bool(true) => Ok("1".into()),
        Value::Bool(false) => Ok("0".into()),
        _ => Err("信号值必须是字符串、数字或布尔值。".into()),
    }
}

pub fn signal_map_input(value: &Value) -> Result<Vec<(String, Option<String>)>, String> {
    let map = object(value)?;
    let mut entries = Vec::new();
    for (key, raw) in map {
        if raw.is_null() {
            entries.push((key.clone(), None));
        } else {
            entries.push((key.clone(), Some(coerce_signal_value(raw)?)));
        }
    }
    Ok(entries)
}

fn validation_error(path: &str, message: impl AsRef<str>) -> String {
    format!("{path}: {}", message.as_ref())
}

fn valid_variables(value: &Value) -> Result<(), String> {
    let map = object(value).map_err(|_| "变量必须是对象。".to_string())?;
    if map.len() > 1000 {
        return Err("变量最多 1000 个。".into());
    }
    for (key, value) in map {
        if key.is_empty()
            || key.contains('{')
            || key.contains('}')
            || key.contains('\r')
            || key.contains('\n')
            || ["seq", "timestamp", "random"].contains(&key.as_str())
        {
            return Err(format!(
                "变量名无效：{key}（不能覆盖内置 seq、timestamp、random）。"
            ));
        }
        let text = value
            .as_str()
            .ok_or_else(|| format!("变量 {key} 的值必须是字符串。"))?;
        if text.len() > 1_048_576 {
            return Err(format!("变量 {key} 的值不能超过 1 MiB。"));
        }
    }
    Ok(())
}

fn valid_generators(
    generators: &Value,
    signals: &Map<String, Value>,
    catalog: &CatalogContext,
) -> Result<(), String> {
    let map = object(generators).map_err(|_| "generators 必须是对象。".to_string())?;
    if map.len() > 128 {
        return Err("每用例最多 128 个动态信号。".into());
    }
    for (key, rule) in map {
        if !signals.contains_key(key) {
            return Err(format!("动态信号 {key} 必须先勾选并存在于 signals 中。"));
        }
        let signal = catalog.get(key)?;
        let kind =
            numeric_kind(signal).ok_or_else(|| format!("动态生成仅支持数值或布尔信号：{key}"))?;
        let rule = object(rule).map_err(|_| format!("信号 {key} 的动态规则必须是对象。"))?;
        match rule.get("mode").and_then(Value::as_str) {
            Some("random") => {
                let min = rule
                    .get("min")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("{key} 的随机下限 min 必须是字符串。"))?;
                let max = rule
                    .get("max")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("{key} 的随机上限 max 必须是字符串。"))?;
                if min.trim().is_empty() || max.trim().is_empty() {
                    return Err(format!("{key} 的随机范围不能为空。"));
                }
                validate_numeric_value(kind, min)
                    .map_err(|e| format!("{key} 的随机下限无效：{e}"))?;
                validate_numeric_value(kind, max)
                    .map_err(|e| format!("{key} 的随机上限无效：{e}"))?;
                if min.trim().parse::<f64>().unwrap_or(f64::NAN)
                    > max.trim().parse::<f64>().unwrap_or(f64::NAN)
                {
                    return Err(format!("{key} 的随机下限不能大于上限。"));
                }
            }
            Some("function") => {
                let code = rule
                    .get("code")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("{key} 的自定义函数 code 必须是字符串。"))?;
                if code.trim().is_empty() || code.len() > 8192 {
                    return Err(format!("{key} 的自定义函数须为 1–8192 字节。"));
                }
            }
            _ => return Err(format!("{key} 的生成方式只能是 random 或 function。")),
        }
    }
    Ok(())
}

fn train_numbers(fleet: &Value) -> Result<Vec<String>, String> {
    let map = object(fleet).map_err(|_| "fleet 必须是对象。".to_string())?;
    let numbers = map
        .get("numbers")
        .and_then(Value::as_str)
        .ok_or_else(|| "fleet.numbers 必须是字符串。".to_string())?;
    if numbers.len() > 2048 {
        return Err("fleet.numbers 过长。".into());
    }
    if let Some(field_id) = map.get("fieldId") {
        if field_id.as_str().map(str::is_empty).unwrap_or(true) {
            return Err("fleet.fieldId 必须是非空字符串。".into());
        }
    }
    if let Some(values) = map.get("kafkaPartitions") {
        for (train, partition) in object(values)? {
            if train.len() != 4
                || !train.bytes().all(|c| c.is_ascii_digit())
                || !partition.as_u64().is_some_and(|n| n <= i32::MAX as u64)
            {
                return Err("Kafka 分区需要四位车号和非负 32 位有符号整数".into());
            }
        }
    }
    let stagger = map
        .get("staggerMs")
        .and_then(Value::as_i64)
        .ok_or_else(|| "fleet.staggerMs 必须是整数。".to_string())?;
    if !(0..=60000).contains(&stagger) {
        return Err("错峰间隔须为 0–60000 毫秒的整数。".into());
    }
    let normalized = numbers
        .trim()
        .replace(['–', '~', '～', '至'], "-")
        .replace(['，', '、', '；', ';'], ",");
    let mut set = BTreeSet::new();
    // Split on whitespace and commas; ranges have no inner spaces after replacement only for
    // hyphen variants. Also tolerate spaces around a hyphen.
    let compact = normalized
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace(" - ", "-")
        .replace("- ", "-")
        .replace(" -", "-");
    for token in compact.split(|c: char| c == ',' || c.is_whitespace()) {
        if token.is_empty() {
            continue;
        }
        let (start_text, end_text) = match token.split_once('-') {
            Some((a, b)) => (a, b),
            None => (token, token),
        };
        let parse = |s: &str| -> Result<u32, String> {
            if s.is_empty() || s.len() > 4 || !s.chars().all(|c| c.is_ascii_digit()) {
                return Err("请输入 1–4 位车号，用逗号分隔或填写范围，如 0001-0030。".into());
            }
            s.parse::<u32>().map_err(|_| "车号超出范围。".to_string())
        };
        let start = parse(start_text)?;
        let end = parse(end_text)?;
        if start > end {
            return Err("结束车号不能小于起始车号。".into());
        }
        for n in start..=end {
            let id = format!("{n:04}");
            if !set.insert(id) {
                return Err(format!("列车 {} 重复，请检查车号范围。", format!("{n:04}")));
            }
            if set.len() > MAX_SESSIONS {
                return Err("每个批量用例最多模拟 100 列车。".into());
            }
        }
    }
    if set.len() < 2 {
        return Err("批量模拟至少需要两列车。".into());
    }
    Ok(set.into_iter().collect())
}

fn parse_local(value: &str) -> Result<NaiveDateTime, String> {
    if value.len() != 16 && value.len() != 19 {
        return Err("请填写完整本地时间，如 2026-12-31T08:30 或 2026-12-31T08:30:00。".into());
    }
    let normal = if value.len() == 16 {
        format!("{value}:00")
    } else {
        value.to_string()
    };
    if normal.as_bytes().get(10) != Some(&b'T') {
        return Err("本地时间格式应为 YYYY-MM-DDTHH:MM(:SS)。".into());
    }
    NaiveDateTime::parse_from_str(&normal, "%Y-%m-%dT%H:%M:%S")
        .map_err(|_| "所选日期或本地时间无效。".to_string())
}

fn validate_schedule(schedule: &Value) -> Result<(), String> {
    let map = object(schedule).map_err(|_| "schedule 必须是对象。".to_string())?;
    let repeat = map
        .get("repeat")
        .and_then(Value::as_str)
        .ok_or_else(|| "schedule.repeat 必须为 once 或 daily。".to_string())?;
    if repeat != "once" && repeat != "daily" {
        return Err("schedule.repeat 必须为 once 或 daily。".into());
    }
    let start_text = map
        .get("start")
        .and_then(Value::as_str)
        .ok_or_else(|| "schedule.start 必须是本地时间字符串。".to_string())?;
    let start = parse_local(start_text)?;
    if let Some(end_value) = map.get("end") {
        if !end_value.is_null() {
            let end_text = end_value
                .as_str()
                .ok_or_else(|| "schedule.end 必须是本地时间字符串。".to_string())?;
            let end = parse_local(end_text)?;
            if end <= start {
                return Err("自动停止时间必须晚于开始时间。".into());
            }
            if repeat == "daily" && (end - start).num_milliseconds() >= DAY {
                return Err("每日任务须在次日启动前停止。".into());
            }
        }
    }
    Ok(())
}

fn validate_scenario(
    scenario: &Value,
    case: &Map<String, Value>,
    catalog: &CatalogContext,
) -> Result<(), String> {
    let map = object(scenario).map_err(|_| "scenario 必须是对象。".to_string())?;
    if !map.get("repeat").and_then(Value::as_bool).unwrap_or(false)
        && map.get("repeat").and_then(Value::as_bool).is_none()
    {
        return Err("scenario.repeat 必须是布尔值。".into());
    }
    let stages = map
        .get("stages")
        .and_then(Value::as_array)
        .ok_or_else(|| "scenario.stages 必须是数组。".to_string())?;
    if stages.is_empty() || stages.len() > 64 {
        return Err("故障场景需包含 1–64 个阶段。".into());
    }
    let interval = case.get("intervalMs").and_then(Value::as_i64).unwrap_or(0);
    let count = case.get("count").and_then(Value::as_i64).unwrap_or(0);
    let mut total: i64 = 0;
    let mut last_duration = 0i64;
    for (index, stage) in stages.iter().enumerate() {
        let stage = object(stage).map_err(|_| format!("阶段 {} 必须是对象。", index + 1))?;
        let name = stage
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("阶段 {} 缺少名称。", index + 1))?;
        if name.trim().is_empty() || name.chars().count() > 60 {
            return Err(format!("阶段 {} 名称无效（1–60 字）。", index + 1));
        }
        let transition = stage
            .get("transition")
            .and_then(Value::as_str)
            .unwrap_or("");
        if transition != "step" && transition != "linear" {
            return Err(format!(
                "阶段 {} 变化方式必须为 step 或 linear。",
                index + 1
            ));
        }
        if index == 0 && transition != "step" {
            return Err("故障场景首阶段的变化方式应为 step。".into());
        }
        let duration = stage
            .get("durationMs")
            .and_then(Value::as_i64)
            .ok_or_else(|| format!("阶段 {} 的 durationMs 必须是整数。", index + 1))?;
        if duration < interval || duration > DAY {
            return Err(format!(
                "阶段「{name}」时长需为整数毫秒，且不能短于发送间隔。"
            ));
        }
        total += duration;
        if total > DAY {
            return Err("故障场景单轮时长不能超过 24 小时。".into());
        }
        last_duration = duration;
    }
    let tracks = map
        .get("tracks")
        .and_then(Value::as_object)
        .ok_or_else(|| "scenario.tracks 必须是对象。".to_string())?;
    if tracks.is_empty() {
        return Err("请先为故障场景添加至少一个信号。".into());
    }
    let generators = case.get("generators").and_then(Value::as_object);
    if tracks.len() + generators.map(|g| g.len()).unwrap_or(0) > 128 {
        return Err("场景信号和其他动态信号合计不能超过 128 个。".into());
    }
    let signals = case
        .get("signals")
        .and_then(Value::as_object)
        .ok_or_else(|| "signals 必须是对象。".to_string())?;
    for (key, values) in tracks {
        if !signals.contains_key(key) {
            return Err(format!("场景信号 {key} 必须是已选择的常量信号。"));
        }
        if generators.map(|g| g.contains_key(key)).unwrap_or(false) {
            return Err(format!("场景信号 {key} 不能同时设置 generators 规则。"));
        }
        let signal = catalog.get(key)?;
        let kind =
            numeric_kind(signal).ok_or_else(|| format!("场景信号 {key} 必须是数值或布尔信号。"))?;
        let values = values
            .as_array()
            .ok_or_else(|| format!("场景信号 {key} 的阶段值必须是字符串数组。"))?;
        if values.len() != stages.len() {
            return Err(format!("场景信号 {key} 的阶段值数量必须等于阶段数量。"));
        }
        for value in values {
            let value = value
                .as_str()
                .ok_or_else(|| format!("场景信号 {key} 的阶段值必须是字符串。"))?;
            if value.trim().is_empty() || value.len() > 128 {
                return Err(format!(
                    "场景信号 {key} 的阶段值不能为空且不超过 128 字符。"
                ));
            }
            validate_numeric_value(kind, value.trim())
                .map_err(|e| format!("场景信号 {key} 的阶段值无效：{e}"))?;
        }
    }
    if count > 0 {
        let required = total - last_duration;
        if (count - 1).saturating_mul(interval) < required {
            return Err("发送次数不足以到达最后一个阶段，请增加次数或设为 0。".into());
        }
    }
    Ok(())
}

/// Validate a case as it will be persisted, keeping the frontend validator rules in sync.
pub fn validate_case(
    _workspace: &Value,
    project: &Value,
    case: &Value,
    catalog: &CatalogContext,
) -> Result<(), String> {
    let map = object(case).map_err(|e| validation_error("case", e))?;
    let id = map
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "case.id 必须是字符串。".to_string())?;
    if id.trim().is_empty() {
        return Err("case.id 不能为空。".into());
    }
    let name = map
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| "case.name 必须是字符串。".to_string())?;
    if name.trim().is_empty() {
        return Err("请填写用例名称。".into());
    }
    if name.len() > 256 {
        return Err("用例名称不能超过 256 字符。".into());
    }
    let connection_id = map
        .get("connectionId")
        .and_then(Value::as_str)
        .ok_or_else(|| "case.connectionId 必须是字符串。".to_string())?;
    let project_connections: BTreeSet<&str> = project
        .get("connectionIds")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let connection_ids = map
        .get("connectionIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "case.connectionIds 必须是数组。".to_string())?;
    if connection_ids.is_empty() || connection_ids.len() > 100 {
        return Err("用例发送地址列表须包含 1–100 个地址。".into());
    }
    let mut seen_connections = BTreeSet::new();
    for item in connection_ids {
        let id = item
            .as_str()
            .ok_or_else(|| "connectionIds 的元素必须是字符串。".to_string())?;
        if !seen_connections.insert(id) {
            return Err("用例发送地址列表不能包含重复地址。".into());
        }
        if !project_connections.contains(id) {
            return Err(format!("用例引用的地址 {id} 不在项目配置的通信地址中。"));
        }
    }
    if connection_ids.first().and_then(Value::as_str) != Some(connection_id) {
        return Err("connectionId 必须等于 connectionIds 的第一个地址。".into());
    }
    if let Some(partition) = map.get("kafkaPartition") {
        if !partition
            .as_i64()
            .is_some_and(|id| (0..=i64::from(i32::MAX)).contains(&id))
        {
            return Err("Kafka 分区须为 0 至 2147483647 的整数。".into());
        }
    }
    let interval = map
        .get("intervalMs")
        .and_then(Value::as_i64)
        .ok_or_else(|| "intervalMs 必须是整数。".to_string())?;
    if !(10..=86_400_000).contains(&interval) {
        return Err("发送间隔须为 10 至 86400000 毫秒。".into());
    }
    let count = map
        .get("count")
        .and_then(Value::as_i64)
        .ok_or_else(|| "count 必须是非负整数。".to_string())?;
    if count < 0 {
        return Err("发送次数须为非负整数，0 表示持续发送。".into());
    }
    if let Some(train) = map.get("trainNumber") {
        if !train.is_null() {
            let train = train
                .as_str()
                .ok_or_else(|| "trainNumber 必须是字符串。".to_string())?;
            if !train.is_empty() && (train.len() > 4 || !train.chars().all(|c| c.is_ascii_digit()))
            {
                return Err("列车编号须为 1–4 位数字。".into());
            }
        }
    }
    let signals = map
        .get("signals")
        .and_then(Value::as_object)
        .ok_or_else(|| "signals 必须是对象。".to_string())?;
    if signals.len() > 30_000 {
        return Err("用例信号数量超过 30000 上限。".into());
    }
    let json_text = map.get("jsonText").and_then(Value::as_str);
    if let Some(json) = map.get("jsonText") {
        if !json.is_null() && !json.is_string() {
            return Err("jsonText 必须是字符串。".into());
        }
    }
    if let Some(text) = json_text {
        if text.trim().is_empty() {
            return Err("JSON 消息不能为空。".into());
        }
        if text.len() > 1_048_576 {
            return Err("JSON 消息不能超过 1 MiB。".into());
        }
        serde_json::from_str::<Value>(text).map_err(|e| format!("JSON 格式错误：{e}"))?;
        if map.get("fleet").map(|v| !v.is_null()).unwrap_or(false)
            || map.get("scenario").map(|v| !v.is_null()).unwrap_or(false)
        {
            return Err(
                "多列车和故障场景需要使用报文结构 / 信号模式，不能与 JSON 消息同时使用。".into(),
            );
        }
    }
    for (key, value) in signals {
        let value = value
            .as_str()
            .ok_or_else(|| format!("信号 {key} 的值必须是字符串。"))?;
        if json_text.is_none() {
            let signal = catalog.get(key)?;
            validate_signal_value(signal, value)?;
        }
    }
    if let Some(variables) = map.get("variables") {
        if !variables.is_null() {
            valid_variables(variables)?;
        }
    }
    if let Some(generators) = map.get("generators") {
        if !generators.is_null() {
            valid_generators(generators, signals, catalog)?;
        }
    }
    if let Some(offset) = map.get("generatorOffsetMinutes") {
        if !offset.is_null() {
            let value = offset
                .as_i64()
                .ok_or_else(|| "generatorOffsetMinutes 必须是整数。".to_string())?;
            if !(-1439..=1439).contains(&value) {
                return Err("函数时区偏移须为 -1439 至 1439 分钟。".into());
            }
        }
    }
    let mut fleet_len = 0usize;
    if let Some(fleet) = map.get("fleet") {
        if !fleet.is_null() {
            let trains = train_numbers(fleet)?;
            fleet_len = trains.len();
            if json_text.is_some() {
                return Err("JSON 消息模式不能使用多列车。".into());
            }
        }
    }
    if fleet_len * connection_ids.len() > MAX_SESSIONS {
        return Err("车数 × 地址数不能超过 100 个独立连接。".into());
    }
    if let Some(schedule) = map.get("schedule") {
        if !schedule.is_null() {
            validate_schedule(schedule)?;
        }
    }
    if let Some(scenario) = map.get("scenario") {
        if !scenario.is_null() {
            validate_scenario(scenario, map, catalog)?;
        }
    }
    Ok(())
}
