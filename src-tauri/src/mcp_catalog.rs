use serde_json::{json, Map, Value};
use std::sync::OnceLock;

const BUILTIN_SIGNALS: &str = include_str!("../../src/pma8t/signals.json");

#[derive(Clone, Debug)]
pub struct SignalDef {
    pub key: String,
    pub id: String,
    pub name: String,
    pub description: String,
    pub system: String,
    pub kind: String,
    pub default_value: String,
    pub car: Option<String>,
    pub port: Option<String>,
    pub row: Option<u64>,
    pub offset: Option<i64>,
    pub bit: Option<i64>,
    pub full_table: bool,
    pub manual: bool,
}

impl SignalDef {
    pub fn to_json(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("key".into(), json!(self.key));
        obj.insert("id".into(), json!(self.id));
        obj.insert("name".into(), json!(self.name));
        obj.insert("description".into(), json!(self.description));
        obj.insert("system".into(), json!(self.system));
        obj.insert("kind".into(), json!(self.kind));
        obj.insert("defaultValue".into(), json!(self.default_value));
        if let Some(car) = &self.car {
            obj.insert("car".into(), json!(car));
        }
        if let Some(port) = &self.port {
            obj.insert("port".into(), json!(port));
        }
        if let Some(row) = self.row {
            obj.insert("row".into(), json!(row));
        }
        if let Some(offset) = self.offset {
            obj.insert("offset".into(), json!(offset));
        }
        if let Some(bit) = self.bit {
            obj.insert("bit".into(), json!(bit));
        }
        Value::Object(obj)
    }
}

pub struct Catalog {
    pub template_id: String,
    pub mode: &'static str,
    pub signals: Vec<SignalDef>,
}

fn builtin_values() -> Result<&'static Vec<Value>, String> {
    static BUILTIN: OnceLock<Result<Vec<Value>, String>> = OnceLock::new();
    BUILTIN
        .get_or_init(|| {
            serde_json::from_str::<Vec<Value>>(BUILTIN_SIGNALS)
                .map_err(|e| format!("内置 PMA8T 信号表无法读取：{e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn optional_text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn builtin_catalog() -> Result<Vec<SignalDef>, String> {
    let mut result = Vec::new();
    for value in builtin_values()? {
        let row = value.get("row").and_then(Value::as_u64).unwrap_or(0);
        let id = text(value, "id");
        let name = text(value, "name");
        let description = text(value, "description");
        let system = text(value, "system");
        let kind = text(value, "kind");
        let default_value = optional_text(&value, "defaultValue").unwrap_or_else(|| "0".into());
        result.push(SignalDef {
            key: format!("pma:{row}"),
            id: id.clone(),
            name: if name.is_empty() { id.clone() } else { name },
            description: format!(
                "{id} · {description} · 字节 {}",
                value.get("offset").and_then(Value::as_i64).unwrap_or(0)
            ),
            system,
            kind: kind.clone(),
            default_value,
            car: optional_text(&value, "car"),
            port: optional_text(&value, "port"),
            row: Some(row),
            offset: value.get("offset").and_then(Value::as_i64),
            bit: value.get("bit").and_then(Value::as_i64),
            full_table: false,
            manual: false,
        });
    }
    Ok(result)
}

fn point_catalog(template: &Value, workspace: &Value) -> Result<Vec<SignalDef>, String> {
    let source = template
        .get("signalTable")
        .ok_or_else(|| "模板缺少点表配置。".to_string())?;
    let table_id = text(source, "id");
    let table = workspace
        .get("pointTables")
        .and_then(Value::as_array)
        .and_then(|tables| {
            tables
                .iter()
                .find(|table| table.pointer("/source/id").and_then(Value::as_str) == Some(&table_id))
        })
        .ok_or_else(|| {
            "项目点表尚未同步到工作区文件。请打开一次 SendP 桌面应用并等待自动保存后重试。".to_string()
        })?;
    let full_table = table
        .pointer("/source/fullTable")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let signals = table
        .get("signals")
        .and_then(Value::as_array)
        .ok_or_else(|| "点表信号数据无效。".to_string())?;
    let mut result = Vec::with_capacity(signals.len());
    for value in signals {
        let id = text(value, "id");
        let name = text(value, "name");
        let description = text(value, "description");
        let package_id = optional_text(&value, "packageId");
        let base_description = if full_table {
            format!(
                "{id}{}{}",
                package_id
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .map(|s| format!(" · 包 {s}"))
                    .unwrap_or_default(),
                if description.is_empty() {
                    String::new()
                } else {
                    format!(" · {description}")
                }
            )
        } else {
            format!(
                "{id} · {description} · 字节 {}",
                value.get("offset").and_then(Value::as_i64).unwrap_or(0)
            )
        };
        result.push(SignalDef {
            key: format!("point:{id}"),
            id: id.clone(),
            name: if name.is_empty() { id.clone() } else { name },
            description: base_description,
            system: text(value, "system"),
            kind: text(value, "kind"),
            default_value: if full_table {
                optional_text(&value, "defaultValue").unwrap_or_else(|| "0".into())
            } else {
                optional_text(&value, "defaultValue").unwrap_or_else(|| "0".into())
            },
            car: optional_text(&value, "car"),
            port: optional_text(&value, "port"),
            row: value.get("row").and_then(Value::as_u64),
            offset: value.get("offset").and_then(Value::as_i64),
            bit: value.get("bit").and_then(Value::as_i64),
            full_table,
            manual: false,
        });
    }
    Ok(result)
}

fn field_kind_supported(kind: &str) -> bool {
    matches!(
        kind,
        "u8" | "u16"
            | "u32"
            | "u64"
            | "i8"
            | "i16"
            | "i32"
            | "i64"
            | "f32"
            | "f64"
            | "string"
            | "hex"
            | "file"
    )
}

fn manual_fields(fields: &[Value], path: &str, out: &mut Vec<SignalDef>) {
    for field in fields {
        if !field.get("enabled").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let kind = text(field, "kind");
        let id = text(field, "id");
        let name = text(field, "name");
        if kind == "group" {
            let next = format!("{path} / {name}");
            if let Some(children) = field.get("children").and_then(Value::as_array) {
                manual_fields(children, &next, out);
            }
        } else if field_kind_supported(&kind) {
            out.push(SignalDef {
                key: format!("field:{id}"),
                id: id.clone(),
                name,
                description: format!("{path} · {id}"),
                system: path.to_string(),
                kind,
                default_value: text(field, "value"),
                car: None,
                port: None,
                row: None,
                offset: None,
                bit: None,
                full_table: false,
                manual: true,
            });
        }
    }
}

/// Resolve the available signals for a template, mirroring the desktop catalog rules.
pub fn catalog_for_template(
    template: &Value,
    workspace: &Value,
) -> Result<Catalog, String> {
    let template_id = text(template, "id");
    let mode = template.get("mode").and_then(Value::as_str);
    let effective_excel = match mode {
        Some("manual") => false,
        Some("excel") => true,
        _ => {
            template.get("signalTable").is_some()
                || template.get("profile").and_then(Value::as_str) == Some("pma8t-v08")
        }
    };
    if template.get("signalTable").is_some() {
        let signals = point_catalog(template, workspace)?;
        return Ok(Catalog {
            template_id,
            mode: "point",
            signals,
        });
    }
    if effective_excel
        && template.get("profile").and_then(Value::as_str) == Some("pma8t-v08")
    {
        return Ok(Catalog {
            template_id,
            mode: "pma8t",
            signals: builtin_catalog()?,
        });
    }
    let mut signals = Vec::new();
    let fields = template
        .get("fields")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    manual_fields(fields, "报文字段", &mut signals);
    Ok(Catalog {
        template_id,
        mode: "manual",
        signals,
    })
}

fn bool_kind(kind: &str) -> bool {
    matches!(
        kind.to_ascii_uppercase().as_str(),
        "BOOLEAN1" | "BOOL" | "BIT" | "布尔"
    )
}

fn parse_i128(text: &str) -> Result<i128, String> {
    let value = text.trim();
    if !value.is_empty() && (value.starts_with('+') || value.starts_with('-')) {
        // Accept explicit sign but still parse as decimal.
    }
    value
        .parse::<i128>()
        .map_err(|_| format!("需要整数，收到：{text}"))
}

fn parse_unsigned(text: &str, bits: u32) -> Result<(), String> {
    let value = text.trim();
    if value.starts_with('-') || value.starts_with('+') {
        return Err(format!("需要无符号 {bits} 位整数，收到：{text}"));
    }
    let parsed = value
        .parse::<u128>()
        .map_err(|_| format!("需要无符号 {bits} 位整数，收到：{text}"))?;
    let max = if bits >= 128 {
        u128::MAX
    } else {
        (1u128 << bits) - 1
    };
    if parsed > max {
        return Err(format!("数值超出 UNSIGNED{bits} 范围：{text}"));
    }
    Ok(())
}

fn parse_signed(text: &str, bits: u32) -> Result<(), String> {
    let parsed = text
        .trim()
        .parse::<i128>()
        .map_err(|_| format!("需要 {bits} 位有符号整数，收到：{text}"))?;
    let (min, max) = if bits >= 127 {
        (i128::MIN, i128::MAX)
    } else {
        (-(1i128 << (bits - 1)), (1i128 << (bits - 1)) - 1)
    };
    if parsed < min || parsed > max {
        return Err(format!("数值超出 INTEGER{bits} 范围：{text}"));
    }
    Ok(())
}

/// Validate a constant signal value against the signal kind and format rules.
pub fn validate_signal_value(signal: &SignalDef, value: &str) -> Result<(), String> {
    if value.len() > 1024 {
        return Err(format!("信号「{}」的发送值不能超过 1024 个字符。", signal.name));
    }
    if signal.full_table && value.len() > 1024 {
        return Err(format!("信号「{}」的发送值不能超过 1024 个字符。", signal.name));
    }
    if bool_kind(&signal.kind) {
        if value != "0" && value != "1" {
            return Err(format!(
                "信号「{}」为布尔类型，常量值只能为 0 或 1。",
                signal.name
            ));
        }
        return Ok(());
    }
    let upper = signal.kind.to_ascii_uppercase();
    let normalized = upper
        .strip_prefix("UNSIGNED")
        .map(|n| format!("U{n}"))
        .or_else(|| upper.strip_prefix("INTEGER").map(|n| format!("I{n}")))
        .or_else(|| upper.strip_prefix("REAL").map(|n| format!("F{n}")))
        .unwrap_or_else(|| upper.clone());
    let numeric = match normalized.as_str() {
        "U8" => Some((true, 8)),
        "U16" => Some((true, 16)),
        "U32" => Some((true, 32)),
        "U64" => Some((true, 64)),
        "I8" => Some((false, 8)),
        "I16" => Some((false, 16)),
        "I32" => Some((false, 32)),
        "I64" => Some((false, 64)),
        _ => None,
    };
    if let Some((unsigned, bits)) = numeric {
        if signal.manual && true {
            // Manual kinds are already lowercase; normalized covers both.
        }
        return if unsigned {
            parse_unsigned(value, bits)
        } else {
            parse_signed(value, bits).map_err(|e| format!("信号「{}」{e}", signal.name))
        };
    }
    match normalized.as_str() {
        "F32" => {
            let n: f64 = value
                .trim()
                .parse()
                .map_err(|_| format!("信号「{}」需要有效浮点数，收到：{value}", signal.name))?;
            if !n.is_finite() || !(n as f32).is_finite() {
                return Err(format!("信号「{}」超出 REAL32 范围：{value}", signal.name));
            }
            Ok(())
        }
        "F64" => {
            let n: f64 = value
                .trim()
                .parse()
                .map_err(|_| format!("信号「{}」需要有效浮点数，收到：{value}", signal.name))?;
            if !n.is_finite() {
                return Err(format!("信号「{}」超出 REAL64 范围：{value}", signal.name));
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

/// Validate numeric literal for dynamic generators and fault stages.
pub fn numeric_kind(signal: &SignalDef) -> Option<&'static str> {
    if bool_kind(&signal.kind) {
        return Some("bool");
    }
    let upper = signal.kind.to_ascii_uppercase();
    let normalized = upper
        .strip_prefix("UNSIGNED")
        .map(|n| format!("U{n}"))
        .or_else(|| upper.strip_prefix("INTEGER").map(|n| format!("I{n}")))
        .or_else(|| upper.strip_prefix("REAL").map(|n| format!("F{n}")))
        .unwrap_or(upper);
    match normalized.as_str() {
        "U8" => Some("u8"),
        "U16" => Some("u16"),
        "U32" => Some("u32"),
        "U64" => Some("u64"),
        "I8" => Some("i8"),
        "I16" => Some("i16"),
        "I32" => Some("i32"),
        "I64" => Some("i64"),
        "F32" => Some("f32"),
        "F64" => Some("f64"),
        _ => None,
    }
}

pub fn validate_numeric_value(kind: &str, value: &str) -> Result<(), String> {
    if kind == "bool" {
        if value != "0" && value != "1" {
            return Err(format!("布尔信号的值只能为 0 或 1：{value}"));
        }
        return Ok(());
    }
    let bits: u32 = kind[1..].parse().map_err(|_| format!("未知数值类型：{kind}"))?;
    match &kind[..1] {
        "u" => parse_unsigned(value, bits),
        "i" => parse_signed(value, bits),
        "f" => {
            let n: f64 = value
                .trim()
                .parse()
                .map_err(|_| format!("需要有效浮点数：{value}"))?;
            if !n.is_finite() || (kind == "f32" && !(n as f32).is_finite()) {
                return Err(format!("浮点数超出范围：{value}"));
            }
            Ok(())
        }
        _ => Err(format!("未知数值类型：{kind}")),
    }
}
