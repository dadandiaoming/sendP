use crate::packet;
use calamine::{open_workbook_auto_from_rs, Data, Range, Reader};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    io::Cursor,
};
const MAX_FILE: usize = 16 * 1024 * 1024;
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetPreview {
    name: String,
    rows: usize,
    columns: usize,
    preview: Vec<Vec<String>>,
}
fn workbook(bytes: Vec<u8>) -> Result<calamine::Sheets<Cursor<Vec<u8>>>, String> {
    if bytes.is_empty() || bytes.len() > MAX_FILE {
        return Err("Excel 文件须为 1 字节至 16 MiB".into());
    }
    open_workbook_auto_from_rs(Cursor::new(bytes)).map_err(|e| format!("Excel 无法读取：{e}"))
}
fn cell(range: &Range<Data>, row: usize, col: usize) -> String {
    range
        .get_value((row as u32, col as u32))
        .map(ToString::to_string)
        .unwrap_or_default()
        .trim()
        .to_string()
}
fn dimensions(range: &Range<Data>) -> Result<(usize, usize), String> {
    let (rows, cols) = range
        .end()
        .map(|(r, c)| (r as usize + 1, c as usize + 1))
        .unwrap_or((0, 0));
    if rows > 100000 || cols > 256 {
        return Err("单表最多 100000 行、256 列".into());
    }
    Ok((rows, cols))
}
#[tauri::command]
pub async fn inspect_signal_workbook(bytes: Vec<u8>) -> Result<Vec<SheetPreview>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut book = workbook(bytes)?;
        let names = book.sheet_names().to_vec();
        if names.len() > 100 {
            return Err("工作表不能超过 100 个".into());
        }
        let mut result = vec![];
        for name in names {
            let range = book.worksheet_range(&name).map_err(|e| e.to_string())?;
            let (rows, columns) = dimensions(&range)?;
            let preview = (0..rows.min(30))
                .map(|r| (0..columns).map(|c| cell(&range, r, c)).collect())
                .collect();
            result.push(SheetPreview {
                name,
                rows,
                columns,
                preview,
            });
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub sheet: String,
    pub header_row: usize,
    pub columns: HashMap<String, usize>,
    pub base_offset: usize,
    pub relative_offsets: bool,
    pub endian: String,
    pub payload_length: Option<usize>,
    #[allow(dead_code)] // Retained for compatibility; default-value fallback is now unconditional.
    pub fallback_defaults: bool,
    #[serde(default)]
    pub project_filter: String,
    #[serde(default)]
    pub package_filter: String,
    #[serde(default)]
    pub full_table_mode: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Signal {
    package_id: String,
    project_code: String,
    id: String,
    row: usize,
    system: String,
    car: String,
    port: String,
    name: String,
    description: String,
    note: String,
    kind: String,
    offset: usize,
    bit: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_value: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationConflict {
    package_id: String,
    byte_offset: usize,
    bit_offset: usize,
    byte_only: bool,
    signals: Vec<ConflictSignal>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSignal {
    package_id: String,
    row: usize,
    vid: String,
    name: String,
    kind: String,
    default_value: String,
    raw_bit_offset: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BitOffsetWarning {
    row: usize,
    vid: String,
    name: String,
    kind: String,
    package_id: String,
    byte_offset: usize,
    bit_offset: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    signals: Vec<Signal>,
    default_payload_hex: String,
    payload_length: usize,
    warnings: Vec<String>,
    warning_count: usize,
    bit_offset_warnings: Vec<BitOffsetWarning>,
    errors: Vec<String>,
    error_count: usize,
    skipped_rows: usize,
    location_conflicts: Vec<LocationConflict>,
    default_value_conflicts: Vec<LocationConflict>,
}
fn kind(raw: &str) -> Option<(&'static str, &'static str, usize)> {
    Some(
        match raw.to_uppercase().replace([' ', '_', '-'], "").as_str() {
            "BOOLEAN1" | "BOOL" | "BOOLEAN" | "BIT" | "布尔" => ("BOOLEAN1", "bool", 1),
            "UNSIGNED8" | "UINT8" | "U8" | "BYTE" => ("UNSIGNED8", "u8", 1),
            "UNSIGNED16" | "UINT16" | "U16" | "UINT" | "WORD" => ("UNSIGNED16", "u16", 2),
            "UNSIGNED32" | "UINT32" | "U32" | "UDINT" | "DWORD" => ("UNSIGNED32", "u32", 4),
            "UNSIGNED64" | "UINT64" | "U64" | "ULINT" => ("UNSIGNED64", "u64", 8),
            "INTEGER8" | "INT8" | "I8" | "SINT" => ("INTEGER8", "i8", 1),
            "INTEGER16" | "INT16" | "I16" | "INT" => ("INTEGER16", "i16", 2),
            "INTEGER32" | "INT32" | "I32" | "DINT" => ("INTEGER32", "i32", 4),
            "INTEGER64" | "INT64" | "I64" | "LINT" => ("INTEGER64", "i64", 8),
            "REAL32" | "REAL" | "FLOAT" | "FLOAT32" | "F32" => ("REAL32", "f32", 4),
            "REAL64" | "LREAL" | "DOUBLE" | "FLOAT64" | "F64" => ("REAL64", "f64", 8),
            _ => return None,
        },
    )
}
fn position(raw: &str) -> Result<usize, String> {
    if let Ok(n) = raw.parse::<usize>() {
        return Ok(n);
    }
    let n: f64 = raw
        .parse()
        .map_err(|_| format!("位置不是非负整数：{raw}"))?;
    if !n.is_finite() || n < 0.0 || n.fract() != 0.0 || n > packet::MAX_PACKET as f64 {
        return Err(format!("位置不是有效整数：{raw}"));
    }
    Ok(n as usize)
}
fn issue(messages: &mut Vec<String>, count: &mut usize, message: String) {
    *count += 1;
    if messages.len() < 100 {
        messages.push(message);
    }
}
fn mapped_cell(range: &Range<Data>, opts: &Options, row: usize, key: &str) -> String {
    opts.columns
        .get(key)
        .map(|&col| cell(range, row, col))
        .unwrap_or_default()
}
fn filtered_out(range: &Range<Data>, opts: &Options, row: usize) -> bool {
    (!opts.project_filter.is_empty()
        && mapped_cell(range, opts, row, "project") != opts.project_filter)
        || (!opts.package_filter.is_empty()
            && mapped_cell(range, opts, row, "package") != opts.package_filter)
}
// Check source positions before type/default parsing or bit normalization. Even rows
// with another error must appear in the complete list of affected VIDs.
fn byte_aligned_integer(raw: &str) -> bool {
    kind(raw).is_some_and(|(canonical, _, _)| {
        matches!(
            canonical,
            "UNSIGNED8" | "UNSIGNED16" | "UNSIGNED32" | "INTEGER8" | "INTEGER16" | "INTEGER32"
        )
    })
}
fn location_conflicts(range: &Range<Data>, opts: &Options, rows: usize) -> Vec<LocationConflict> {
    let mut locations: HashMap<(String, usize, usize), Vec<ConflictSignal>> = HashMap::new();
    let mut integers: HashMap<(String, usize), Vec<ConflictSignal>> = HashMap::new();
    for row in opts.header_row..rows {
        if filtered_out(range, opts, row) {
            continue;
        }
        let get = |key: &str| mapped_cell(range, opts, row, key);
        if get("id").is_empty() && get("kind").is_empty() && get("offset").is_empty() {
            continue;
        }
        let package = get("package");
        let Ok(offset) = position(&get("offset")) else {
            continue;
        };
        if package.is_empty() {
            continue;
        }
        let raw_bit = get("bit");
        let signal = ConflictSignal {
            package_id: package.clone(),
            row: row + 1,
            vid: get("id"),
            name: get("name"),
            kind: get("kind"),
            default_value: get("default"),
            raw_bit_offset: raw_bit.clone(),
        };
        // Integer byte uniqueness must not depend on the value or validity of bitOffset.
        if byte_aligned_integer(&signal.kind) {
            integers
                .entry((package.clone(), offset))
                .or_default()
                .push(signal.clone());
        }
        let Ok(bit) = position(if raw_bit.is_empty() { "0" } else { &raw_bit }) else {
            continue;
        };
        if bit > 7 {
            continue;
        }
        locations
            .entry((package, offset, bit))
            .or_default()
            .push(signal);
    }
    let mut covered = HashSet::new();
    let mut conflicts = Vec::new();
    for ((package_id, byte_offset), signals) in integers {
        if signals.len() < 2 {
            continue;
        }
        for signal in &signals {
            covered.insert(signal.row);
        }
        conflicts.push(LocationConflict {
            package_id,
            byte_offset,
            bit_offset: 0,
            byte_only: true,
            signals,
        });
    }
    for ((package_id, byte_offset, bit_offset), signals) in locations {
        // Avoid reporting the same integer pair again as an identical-bit conflict.
        if signals.len() < 2 || signals.iter().all(|signal| covered.contains(&signal.row)) {
            continue;
        }
        conflicts.push(LocationConflict {
            package_id,
            byte_offset,
            bit_offset,
            byte_only: false,
            signals,
        });
    }
    conflicts.sort_by_key(|c| (c.signals[0].row, !c.byte_only));
    conflicts
}

fn is_dotted_version_or_ip(raw: &str) -> bool {
    let s = raw.strip_prefix(['v', 'V']).unwrap_or(raw);
    let parts: Vec<&str> = s.split('.').collect();
    (2..=8).contains(&parts.len())
        && parts.iter().all(|part| {
            !part.is_empty() && part.len() <= 5 && part.bytes().all(|b| b.is_ascii_digit())
        })
}

fn normalize_default_text(raw: &str, canonical_kind: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || matches!(
            trimmed.to_ascii_lowercase().as_str(),
            "spare"
                | "reserved"
                | "null"
                | "none"
                | "n/a"
                | "na"
                | "/"
                | "-"
                | "--"
                | "tbd"
                | "无"
                | "空"
                | "预留"
                | "备用"
                | "待定"
        )
    {
        return "0".into();
    }
    if trimmed.eq_ignore_ascii_case("true") {
        return "1".into();
    }
    if trimmed.eq_ignore_ascii_case("false") {
        return "0".into();
    }
    if canonical_kind == "BOOLEAN1" {
        return if matches!(trimmed, "1" | "1.0") || trimmed.eq_ignore_ascii_case("0x1") {
            "1".into()
        } else {
            "0".into()
        };
    }
    if trimmed.starts_with("0x") || trimmed.starts_with("0X") {
        if let Ok(n) = packet::integer(trimmed) {
            return n.to_string();
        }
    }
    if canonical_kind == "STRING" {
        return trimmed.to_string();
    }
    if trimmed.parse::<i128>().is_ok()
        || trimmed.parse::<f64>().is_ok_and(f64::is_finite)
        || is_dotted_version_or_ip(trimmed)
    {
        return trimmed.to_string();
    }
    "0".into()
}

fn parse_full_table(range: &Range<Data>, opts: &Options) -> Result<Report, String> {
    let (rows, cols) = dimensions(range)?;
    if opts.header_row == 0
        || opts.header_row >= rows
        || opts.base_offset > packet::MAX_PACKET
        || !["be", "le"].contains(&opts.endian.as_str())
    {
        return Err("表头行、载荷基准或字节序配置无效".into());
    }
    if !opts.columns.contains_key("id") {
        return Err("请映射必填列：id".into());
    }
    if opts.columns.values().any(|&c| c >= cols) {
        return Err("映射列超出工作表范围".into());
    }
    if !opts.project_filter.is_empty() && !opts.columns.contains_key("project") {
        return Err("请先映射项目号列".into());
    }
    if !opts.package_filter.is_empty() && !opts.columns.contains_key("package") {
        return Err("请先映射包 ID 列".into());
    }
    let mut result = Report {
        signals: vec![],
        default_payload_hex: "00".into(),
        payload_length: 1,
        warnings: vec![],
        warning_count: 0,
        bit_offset_warnings: vec![],
        errors: vec![],
        error_count: 0,
        skipped_rows: 0,
        location_conflicts: vec![],
        default_value_conflicts: vec![],
    };
    let mut id_index: HashMap<String, usize> = HashMap::new();
    for r in opts.header_row..rows {
        let get = |key: &str| mapped_cell(range, opts, r, key);
        if filtered_out(range, opts, r) {
            result.skipped_rows += 1;
            continue;
        }
        let id = get("id");
        let raw_kind = get("kind");
        let raw_offset = get("offset");
        if id.is_empty() && raw_kind.is_empty() && raw_offset.is_empty() {
            result.skipped_rows += 1;
            continue;
        }
        let parsed = (|| {
            if id.is_empty() || id.len() > 128 {
                return Err("信号 ID 为空或过长".to_string());
            }
            if let Some(Data::Float(n)) = range.get_value((r as u32, opts.columns["id"] as u32)) {
                if n.abs() > 9_007_199_254_740_991.0 {
                    return Err("数值型 VID 超出精确范围，请在 Excel 中将 VID 保存为文本".into());
                }
            }
            let canonical = kind(&raw_kind)
                .map(|(canonical, _, _)| canonical)
                .unwrap_or("STRING");
            let offset = position(&raw_offset)
                .ok()
                .and_then(|addr| {
                    if opts.relative_offsets {
                        addr.checked_add(opts.base_offset)
                    } else if addr >= opts.base_offset {
                        Some(addr)
                    } else {
                        None
                    }
                })
                .filter(|&off| off <= packet::MAX_PACKET)
                .unwrap_or(opts.base_offset);
            let bit = if canonical == "BOOLEAN1" && !get("bit").is_empty() {
                position(&get("bit")).ok().filter(|&b| b <= 7).unwrap_or(0) as u8
            } else {
                0
            };
            let raw_default = get("default");
            let default_text = normalize_default_text(&raw_default, canonical);
            Ok::<_, String>(Signal {
                package_id: get("package"),
                project_code: get("project"),
                id: id.clone(),
                row: r + 1,
                system: get("system"),
                car: get("car"),
                port: get("port"),
                name: if get("name").is_empty() {
                    id.clone()
                } else {
                    get("name")
                },
                description: get("description"),
                note: get("note"),
                kind: canonical.into(),
                offset,
                bit,
                default_value: Some(default_text),
            })
        })();
        match parsed {
            Ok(signal) => {
                if let Some(&existing) = id_index.get(&signal.id) {
                    issue(
                        &mut result.warnings,
                        &mut result.warning_count,
                        format!(
                            "第{}行 VID {} 与第{}行重复，全量表模式已保留首次定义",
                            r + 1,
                            signal.id,
                            result.signals[existing].row
                        ),
                    );
                } else {
                    if result.signals.len() >= 30000 {
                        return Err("单份点表最多30000个信号".into());
                    }
                    id_index.insert(signal.id.clone(), result.signals.len());
                    result.signals.push(signal);
                }
            }
            Err(error) => issue(
                &mut result.errors,
                &mut result.error_count,
                format!("第{}行：{error}", r + 1),
            ),
        }
    }
    if result.signals.is_empty() && result.error_count == 0 {
        return Err("未发现有效信号，请检查工作表、表头行、列映射和筛选条件".into());
    }
    Ok(result)
}

fn parse(range: &Range<Data>, opts: &Options) -> Result<Report, String> {
    if opts.full_table_mode {
        return parse_full_table(range, opts);
    }
    let (rows, cols) = dimensions(range)?;
    if opts.header_row == 0
        || opts.header_row >= rows
        || opts.base_offset > packet::MAX_PACKET
        || !["be", "le"].contains(&opts.endian.as_str())
    {
        return Err("表头行、载荷基准或字节序配置无效".into());
    }
    for key in ["id", "kind", "offset", "package"] {
        if !opts.columns.contains_key(key) {
            return Err(format!("请映射必填列：{key}"));
        }
    }
    if opts.columns.values().any(|&c| c >= cols) {
        return Err("映射列超出工作表范围".into());
    }
    if !opts.project_filter.is_empty() && !opts.columns.contains_key("project") {
        return Err("请先映射项目号列".into());
    }
    let mut result = Report {
        signals: vec![],
        default_payload_hex: String::new(),
        payload_length: 0,
        warnings: vec![],
        warning_count: 0,
        bit_offset_warnings: vec![],
        errors: vec![],
        error_count: 0,
        skipped_rows: 0,
        location_conflicts: location_conflicts(range, opts, rows),
        default_value_conflicts: vec![],
    };
    for conflict in &result.location_conflicts {
        issue(
            &mut result.errors,
            &mut result.error_count,
            if conflict.byte_only {
                format!("包 ID {}、字节偏移 {} 被多个整数信号重复使用（{} 行）；整数类型不考虑位偏移，不能导入，请查看位置冲突明细", conflict.package_id, conflict.byte_offset, conflict.signals.len())
            } else {
                format!(
                    "包 ID {}、字节偏移 {}、位偏移 {} 重复（{} 行），请查看位置冲突明细",
                    conflict.package_id,
                    conflict.byte_offset,
                    conflict.bit_offset,
                    conflict.signals.len()
                )
            },
        );
    }
    let mut defaults = vec![];
    let mut ids = HashSet::new();
    let mut max_end = 0usize;
    for r in opts.header_row..rows {
        let get = |key: &str| mapped_cell(range, opts, r, key);
        if filtered_out(range, opts, r) {
            result.skipped_rows += 1;
            continue;
        }
        let id = get("id");
        let raw_kind = get("kind");
        let raw_offset = get("offset");
        if id.is_empty() && raw_kind.is_empty() && raw_offset.is_empty() {
            result.skipped_rows += 1;
            continue;
        }
        let parsed = (|| {
            if get("package").is_empty() {
                return Err(format!("VID {id}：包 ID 为空，无法校验位置唯一性"));
            }
            if id.is_empty() || id.len() > 128 {
                return Err("信号 ID 为空或过长".to_string());
            }
            if let Some(Data::Float(n)) = range.get_value((r as u32, opts.columns["id"] as u32)) {
                if n.abs() > 9_007_199_254_740_991.0 {
                    return Err("数值型 VID 超出精确范围，请在 Excel 中将 VID 保存为文本".into());
                }
            }
            if !ids.insert(id.clone()) {
                return Err(format!("VID 重复：{id}，请筛选项目/分包或整理源表"));
            }
            let (canonical, wire_kind, width) =
                kind(&raw_kind).ok_or_else(|| format!("不支持的数据类型：{raw_kind}"))?;
            let address = position(&raw_offset)?;
            let relative = if opts.relative_offsets {
                address
            } else {
                address
                    .checked_sub(opts.base_offset)
                    .ok_or("字节偏移小于载荷基准")?
            };
            let end = relative.checked_add(width).ok_or("偏移溢出")?;
            if end > packet::MAX_PACKET {
                return Err("点位超出 1 MiB 载荷上限".into());
            }
            let mut bit = if get("bit").is_empty() {
                0
            } else {
                position(&get("bit"))?
            };
            if bit > 7 {
                return Err("位偏移须为0–7".into());
            }
            if canonical != "BOOLEAN1" && bit != 0 {
                result.bit_offset_warnings.push(BitOffsetWarning {
                    row: r + 1,
                    vid: id.clone(),
                    name: get("name"),
                    kind: canonical.into(),
                    package_id: get("package"),
                    byte_offset: address,
                    bit_offset: bit,
                });
                issue(&mut result.warnings, &mut result.warning_count, format!("第{}行 VID {id}：{canonical} 按整字节编码，位偏移应为0；Excel中的位偏移为{bit}，导入后将忽略该位偏移并按0编码，请核对协议", r+1));
                bit = 0;
            }
            let raw_default = get("default");
            let value = match raw_default.to_lowercase().as_str() {
                "true" => "1".to_string(),
                "false" => "0".to_string(),
                _ => raw_default.clone(),
            };
            let encoded = match crate::generator::encode(&value, wire_kind, &opts.endian) {
                Ok(b) => b,
                Err(e) => {
                    result.default_value_conflicts.push(LocationConflict {
                        package_id: get("package"),
                        byte_offset: address,
                        bit_offset: bit,
                        byte_only: false,
                        signals: vec![ConflictSignal {
                            package_id: get("package"),
                            row: r + 1,
                            vid: id.clone(),
                            name: get("name"),
                            kind: canonical.into(),
                            default_value: raw_default.clone(),
                            raw_bit_offset: get("bit"),
                        }],
                    });
                    issue(
                        &mut result.warnings,
                        &mut result.warning_count,
                        format!("第{}行 VID {id}：默认值「{raw_default}」置0（{e}）", r + 1),
                    );
                    vec![0; width]
                }
            };
            max_end = max_end.max(end);
            defaults.push((relative, bit as u8, canonical == "BOOLEAN1", encoded, r + 1));
            result.signals.push(Signal {
                package_id: get("package"),
                project_code: get("project"),
                id: id.clone(),
                row: r + 1,
                system: get("system"),
                car: get("car"),
                port: get("port"),
                name: if get("name").is_empty() {
                    id
                } else {
                    get("name")
                },
                description: get("description"),
                note: get("note"),
                kind: canonical.into(),
                offset: relative + opts.base_offset,
                bit: bit as u8,
                default_value: Some(normalize_default_text(&raw_default, canonical)),
            });
            Ok::<_, String>(())
        })();
        if let Err(error) = parsed {
            issue(
                &mut result.errors,
                &mut result.error_count,
                format!("第{}行：{error}", r + 1),
            );
        }
        if result.signals.len() > 30000 {
            return Err("单份点表最多30000个信号".into());
        }
    }
    if result.signals.is_empty() {
        if result.error_count > 0 {
            return Ok(result);
        }
        return Err("未发现有效信号，请检查工作表、表头行、列映射和筛选条件".into());
    }
    let length = opts.payload_length.unwrap_or(max_end);
    if length < max_end || length > packet::MAX_PACKET {
        issue(
            &mut result.errors,
            &mut result.error_count,
            format!("载荷长度须至少为 {max_end} 字节，且不超过1 MiB"),
        );
        return Ok(result);
    }
    let mut body = vec![0u8; length];
    let mut assigned: HashMap<(usize, u8), (bool, usize)> = HashMap::new();
    let mut default_conflicts: HashMap<(usize, u8), HashSet<usize>> = HashMap::new();
    for (offset, bit, boolean, bytes, row) in defaults {
        for (i, byte) in bytes.iter().enumerate() {
            let mask = if boolean { 1u8 << bit } else { 255 };
            let bits = if boolean { *byte << bit } else { *byte };
            for shift in 0..8 {
                if mask & (1 << shift) != 0 {
                    let value = bits & (1 << shift) != 0;
                    let key = (offset + i, shift);
                    if let Some((old, previous)) = assigned.get(&key) {
                        if *old != value {
                            let affected =
                                default_conflicts.entry((offset + i, shift)).or_default();
                            affected.insert(*previous);
                            affected.insert(row);
                            issue(
                                &mut result.warnings,
                                &mut result.warning_count,
                                format!(
                                    "第{row}行默认值与第{previous}行在载荷字节{}的bit{shift}冲突，该位按0处理",
                                    offset + i
                                ),
                            );
                        }
                    }
                    assigned.insert(key, (value, row));
                }
            }
            body[offset + i] = (body[offset + i] & !mask) | (bits & mask);
        }
    }
    for ((offset, bit), affected) in default_conflicts {
        body[offset] &= !(1u8 << bit);
        let mut affected: Vec<usize> = affected.into_iter().collect();
        affected.sort_unstable();
        let signals: Vec<ConflictSignal> = affected
            .into_iter()
            .map(|row| {
                let get = |key: &str| mapped_cell(range, opts, row - 1, key);
                ConflictSignal {
                    package_id: get("package"),
                    row,
                    vid: get("id"),
                    name: get("name"),
                    kind: get("kind"),
                    default_value: get("default"),
                    raw_bit_offset: get("bit"),
                }
            })
            .collect();
        let mut packages: Vec<String> = signals
            .iter()
            .map(|signal| signal.package_id.clone())
            .collect();
        packages.sort();
        packages.dedup();
        result.default_value_conflicts.push(LocationConflict {
            package_id: packages.join(" / "),
            byte_offset: offset + opts.base_offset,
            bit_offset: bit as usize,
            byte_only: false,
            signals,
        });
    }
    result
        .default_value_conflicts
        .sort_by_key(|conflict| (conflict.byte_offset, conflict.bit_offset));
    result.default_payload_hex = packet::hex(&body);
    result.payload_length = length;
    Ok(result)
}
#[tauri::command]
pub async fn import_signal_workbook(bytes: Vec<u8>, options: Options) -> Result<Report, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut book = workbook(bytes)?;
        let range = book
            .worksheet_range(&options.sheet)
            .map_err(|e| e.to_string())?;
        parse(&range, &options)
    })
    .await
    .map_err(|e| e.to_string())?
}

// Decoder catalogs retain every package and every alias. They do not construct a
// default payload: overlapping offsets in different packages are intentional.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodeCatalogReport {
    signals: Vec<Signal>,
    errors: Vec<String>,
    error_count: usize,
}
fn parse_decode_catalog(
    range: &Range<Data>,
    opts: &Options,
) -> Result<DecodeCatalogReport, String> {
    let (rows, cols) = dimensions(range)?;
    if opts.header_row == 0 || opts.header_row >= rows || opts.base_offset > packet::MAX_PACKET {
        return Err("表头行或载荷基准无效".into());
    }
    for key in ["id", "kind", "offset", "package"] {
        if !opts.columns.contains_key(key) {
            return Err(format!("请映射必填列：{key}"));
        }
    }
    if opts.columns.values().any(|&col| col >= cols) {
        return Err("映射列超出工作表范围".into());
    }
    let mut report = DecodeCatalogReport {
        signals: vec![],
        errors: vec![],
        error_count: 0,
    };
    for row in opts.header_row..rows {
        let get = |key: &str| mapped_cell(range, opts, row, key);
        let id = get("id");
        if id.is_empty() && get("kind").is_empty() && get("offset").is_empty() {
            continue;
        }
        let parsed = (|| {
            if id.is_empty() || id.len() > 128 {
                return Err("VID 为空或过长".to_string());
            }
            if let Some(Data::Float(n)) = range.get_value((row as u32, opts.columns["id"] as u32)) {
                if n.abs() > 9_007_199_254_740_991.0 {
                    return Err("VID 超出精确范围，请保存为文本".into());
                }
            }
            let package_id = get("package");
            if package_id.is_empty() {
                return Err("包 ID 为空".into());
            }
            let (canonical, _, width) = kind(&get("kind")).ok_or("不支持的数据类型")?;
            let address = position(&get("offset"))?;
            let offset = if opts.relative_offsets {
                address.checked_add(opts.base_offset).ok_or("偏移溢出")?
            } else {
                address
            };
            if offset < opts.base_offset
                || offset
                    .checked_add(width)
                    .map_or(true, |end| end > packet::MAX_PACKET)
            {
                return Err("字节偏移超出有效载荷范围".into());
            }
            // Integers/floats occupy whole bytes; only BOOLEAN1 uses bit offset.
            let bit = if canonical == "BOOLEAN1" && !get("bit").is_empty() {
                position(&get("bit"))?
            } else {
                0
            };
            if bit > 7 {
                return Err("位偏移须为 0–7".into());
            }
            Ok(Signal {
                id,
                row: row + 1,
                package_id,
                project_code: get("project"),
                name: get("name"),
                system: get("system"),
                car: get("car"),
                port: get("port"),
                description: get("description"),
                note: get("note"),
                kind: canonical.into(),
                offset,
                bit: bit as u8,
                default_value: Some(normalize_default_text(&get("default"), canonical)),
            })
        })();
        match parsed {
            Ok(signal) => report.signals.push(signal),
            Err(error) => issue(
                &mut report.errors,
                &mut report.error_count,
                format!("第{}行：{error}", row + 1),
            ),
        }
        if report.signals.len() > 30000 {
            return Err("解析全量表最多 30000 个信号".into());
        }
    }
    if report.signals.is_empty() && report.error_count == 0 {
        return Err("未发现信号定义".into());
    }
    Ok(report)
}
#[tauri::command]
pub async fn import_decode_catalog(
    bytes: Vec<u8>,
    options: Options,
) -> Result<DecodeCatalogReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut book = workbook(bytes)?;
        let range = book
            .worksheet_range(&options.sheet)
            .map_err(|e| e.to_string())?;
        parse_decode_catalog(&range, &options)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_table_mode_preserves_multi_package_vids_string_defaults_and_deduplicates_aliases() {
        let rows = range(&[
            &[
                "id", "type", "offset", "bit", "default", "package", "project",
            ],
            &["30000811050", "BOOL", "35", "0", "Spare", "1", "PMA8S"],
            &["30000404610", "FLOAT", "35", "0", "0.00", "2", "PMA8S"],
            &[
                "30001201760",
                "UNSIGNED32",
                "35",
                "0",
                "3.0.1.10",
                "12",
                "PMA8S",
            ],
            &[
                "30001201880",
                "VARCHAR",
                "",
                "",
                "166.236.211.154",
                "12",
                "PMA8S",
            ],
            &["30000811050", "BOOL", "35", "0", "1", "2", "PMA8S"],
        ]);
        let mut opts = options();
        opts.columns.insert("project".into(), 6);
        opts.full_table_mode = true;
        let report = parse(&rows, &opts).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.warning_count, 1);
        assert_eq!(report.signals.len(), 4);
        assert_eq!(report.signals[0].default_value.as_deref(), Some("0"));
        assert_eq!(report.signals[1].default_value.as_deref(), Some("0.00"));
        assert_eq!(report.signals[2].default_value.as_deref(), Some("3.0.1.10"));
        assert_eq!(report.signals[3].kind, "STRING");
        assert_eq!(
            report.signals[3].default_value.as_deref(),
            Some("166.236.211.154")
        );
    }
    #[test]
    fn decode_catalog_preserves_packages_projects_aliases_without_default_conflicts() {
        let rows = range(&[
            &[
                "id", "type", "offset", "bit", "default", "package", "project",
            ],
            &["A", "UINT16", "35", "1", "INVALID", "1", "A8S"],
            &["B", "UINT16", "35", "0", "99", "2", "A8S"],
            &["Alias", "UINT16", "35", "0", "99", "1", "A8S"],
            &["A", "BOOL", "37", "7", "0", "1", "OTHER"],
        ]);
        let mut opts = options();
        opts.columns.insert("project".into(), 6);
        let report = parse_decode_catalog(&rows, &opts).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.signals.len(), 4);
        assert_eq!(report.signals[0].package_id, "1");
        assert_eq!(report.signals[1].package_id, "2");
        assert_eq!(report.signals[0].project_code, "A8S");
        assert_eq!(report.signals[0].bit, 0);
        assert_eq!(report.signals[3].bit, 7);
    }
    #[test]
    fn decode_catalog_rejects_invalid_offsets_and_bits() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default", "package"],
            &["A", "BOOL", "34", "0", "0", "1"],
            &["B", "BOOL", "35", "8", "0", "1"],
            &["C", "BOOL", "35", "0", "0", ""],
        ]);
        let report = parse_decode_catalog(&rows, &options()).unwrap();
        assert_eq!(report.error_count, 3);
        assert!(report.signals.is_empty());
    }
    #[test]
    #[ignore = "Set SENDP_POINT_WORKBOOK to the real PMA8S workbook"]
    fn real_decode_catalog_includes_all_twelve_packages() {
        let path = std::env::var("SENDP_POINT_WORKBOOK").unwrap();
        let mut book = workbook(std::fs::read(path).unwrap()).unwrap();
        let range = book.worksheet_range("全量表").unwrap();
        let mut opts = options();
        opts.columns = HashMap::from([
            ("id".into(), 0),
            ("project".into(), 1),
            ("system".into(), 2),
            ("port".into(), 4),
            ("name".into(), 6),
            ("description".into(), 7),
            ("note".into(), 8),
            ("car".into(), 9),
            ("package".into(), 10),
            ("kind".into(), 12),
            ("offset".into(), 13),
            ("bit".into(), 14),
        ]);
        opts.columns.insert("default".into(), 11);
        let sending = parse(&range, &opts).unwrap();
        println!(
            "sending signals={}, errors={}, warnings={}, default-warning-groups={}",
            sending.signals.len(),
            sending.error_count,
            sending.warning_count,
            sending.default_value_conflicts.len()
        );
        assert_eq!(
            sending.error_count,
            sending.location_conflicts.len(),
            "{:?}",
            sending.errors
        );
        let report = parse_decode_catalog(&range, &opts).unwrap();
        assert_eq!(report.error_count, 0, "{:?}", report.errors);
        assert_eq!(report.signals.len(), 27973);
        assert_eq!(
            report
                .signals
                .iter()
                .map(|s| &s.package_id)
                .collect::<HashSet<_>>()
                .len(),
            12
        );
        assert_eq!(
            report
                .signals
                .iter()
                .find(|s| s.id == "30000106350")
                .unwrap()
                .offset,
            635
        );
        if let Ok(output) = std::env::var("SENDP_NIFI_CATALOG_OUTPUT") {
            std::fs::write(output, serde_json::to_vec(&report.signals).unwrap()).unwrap();
        }
    }
    // A real multi-sheet XLSX exercises the same command boundary as the UI.
    fn test_workbook() -> Vec<u8> {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let entries = [
            (
                "[Content_Types].xml",
                r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#,
            ),
            (
                "xl/workbook.xml",
                r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="说明" sheetId="1" r:id="rId1"/><sheet name="全量表" sheetId="2" r:id="rId2"/></sheets></workbook>"#,
            ),
            (
                "xl/_rels/workbook.xml.rels",
                r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>"#,
            ),
            (
                "xl/worksheets/sheet1.xml",
                r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>请选择全量表</t></is></c></row></sheetData></worksheet>"#,
            ),
            (
                "xl/worksheets/sheet2.xml",
                r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>包 ID</t></is></c><c r="B2" t="inlineStr"><is><t>VID</t></is></c><c r="C2" t="inlineStr"><is><t>默认值</t></is></c><c r="D2" t="inlineStr"><is><t>字节偏移</t></is></c><c r="E2" t="inlineStr"><is><t>数据类型</t></is></c><c r="F2" t="inlineStr"><is><t>位偏移</t></is></c></row><row r="3"><c r="A3"><v>1</v></c><c r="B3" t="inlineStr"><is><t>VID-A</t></is></c><c r="C3"><v>1</v></c><c r="D3"><v>35</v></c><c r="E3" t="inlineStr"><is><t>BOOL</t></is></c><c r="F3"><v>2</v></c></row><row r="4"><c r="A4"><v>1</v></c><c r="B4" t="inlineStr"><is><t>VID-B</t></is></c><c r="C4"><v>1</v></c><c r="D4"><v>35</v></c><c r="E4" t="inlineStr"><is><t>BOOL</t></is></c><c r="F4"><v>2</v></c></row></sheetData></worksheet>"#,
            ),
        ];
        for (name, content) in entries {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }
    #[tokio::test]
    async fn commands_read_selected_sheet_header_and_custom_column_mapping() {
        let bytes = test_workbook();
        let sheets = inspect_signal_workbook(bytes.clone()).await.unwrap();
        assert_eq!(
            sheets.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            vec!["说明", "全量表"]
        );
        assert_eq!(sheets[1].rows, 4);
        assert_eq!(sheets[1].preview[1][0], "包 ID");
        assert_eq!(sheets[1].preview[2][1], "VID-A");
        let mut opts = options();
        opts.sheet = "全量表".into();
        opts.header_row = 2;
        opts.columns = HashMap::from([
            ("package".into(), 0),
            ("id".into(), 1),
            ("default".into(), 2),
            ("offset".into(), 3),
            ("kind".into(), 4),
            ("bit".into(), 5),
        ]);
        let report = import_signal_workbook(bytes.clone(), opts.clone())
            .await
            .unwrap();
        assert_eq!(report.error_count, 1);
        assert_eq!(report.location_conflicts[0].signals[0].row, 3);
        assert_eq!(report.location_conflicts[0].signals[1].vid, "VID-B");
        opts.sheet = "说明".into();
        assert!(import_signal_workbook(bytes, opts).await.is_err());
    }
    fn options() -> Options {
        Options {
            sheet: "points".into(),
            header_row: 1,
            columns: HashMap::from([
                ("id".into(), 0),
                ("kind".into(), 1),
                ("offset".into(), 2),
                ("bit".into(), 3),
                ("default".into(), 4),
                ("package".into(), 5),
            ]),
            base_offset: 35,
            relative_offsets: false,
            endian: "be".into(),
            payload_length: None,
            fallback_defaults: false,
            project_filter: String::new(),
            package_filter: String::new(),
            full_table_mode: false,
        }
    }
    fn range(rows: &[&[&str]]) -> Range<Data> {
        let mut range = Range::new((0, 0), (rows.len() as u32 - 1, 5));
        for (r, row) in rows.iter().enumerate() {
            if row.len() <= 5 {
                range.set_value((r as u32, 5), Data::String("1".into()));
            }
            for (c, v) in row.iter().enumerate() {
                range.set_value((r as u32, c as u32), Data::String(v.to_string()));
            }
        }
        range
    }
    #[test]
    fn encodes_defaults_and_preserves_individual_boolean_bits() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default"],
            &["A", "UINT16", "35", "0", "4660"],
            &["B", "BOOL", "37", "0", "1"],
            &["C", "BOOL", "37", "5", "1"],
            &["D", "FLOAT", "38", "0", "1.5"],
        ]);
        let report = parse(&rows, &options()).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.payload_length, 7);
        assert_eq!(report.default_payload_hex, "12 34 21 3F C0 00 00");
        let mut le = options();
        le.endian = "le".into();
        le.relative_offsets = true;
        le.base_offset = 0;
        let report = parse(
            &range(&[
                &["id", "type", "offset", "bit", "default"],
                &["A", "INT64", "0", "0", "-2"],
            ]),
            &le,
        )
        .unwrap();
        assert_eq!(report.default_payload_hex, "FE FF FF FF FF FF FF FF");
    }
    #[test]
    fn imports_zero_and_hex_defaults_without_losing_integer_precision() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default"],
            &["ZERO", "UINT32", "35", "0", "0"],
            &["MAX32", "UINT32", "39", "0", "0xFFFFFFFF"],
            &["MAX64", "UINT64", "43", "0", "0XFFFFFFFFFFFFFFFF"],
            &["WORD", "UINT16", "51", "0", " 0x1234 "],
            &["FLAG", "BOOL", "53", "3", "0x1"],
        ]);
        let report = parse(&rows, &options()).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.warning_count, 0);
        assert_eq!(
            report.default_payload_hex,
            "00 00 00 00 FF FF FF FF FF FF FF FF FF FF FF FF 12 34 08"
        );
        let mut le = options();
        le.endian = "le".into();
        let report = parse(&rows, &le).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(
            report.default_payload_hex,
            "00 00 00 00 FF FF FF FF FF FF FF FF FF FF FF FF 34 12 08"
        );
    }
    #[test]
    fn reports_out_of_range_and_malformed_hex_defaults_instead_of_truncating() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default"],
            &["OVERFLOW", "UINT32", "35", "0", "0x100000000"],
            &["SIGNED", "INT32", "39", "0", "0xFFFFFFFF"],
            &["BAD", "UINT16", "43", "0", "0xGG"],
        ]);
        let strict = parse(&rows, &options()).unwrap();
        assert_eq!(strict.error_count, 0);
        assert_eq!(strict.warning_count, 3);
        let mut fallback = options();
        fallback.fallback_defaults = true;
        let report = parse(&rows, &fallback).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.warning_count, 3);
        assert_eq!(report.default_payload_hex, "00 00 00 00 00 00 00 00 00 00");
    }
    #[test]
    fn conflicting_defaults_are_warnings_zeroed_and_reported_in_full_table() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default", "package"],
            &["A", "UINT8", "35", "0", "0", "1"],
            &["B", "UINT8", "35", "0", "255", "2"],
        ]);
        let report = parse(&rows, &options()).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.warning_count, 8);
        assert_eq!(report.default_payload_hex, "00");
        assert_eq!(report.default_value_conflicts.len(), 8);
        assert_eq!(report.default_value_conflicts[0].signals[0].package_id, "1");
        assert_eq!(report.default_value_conflicts[0].signals[1].package_id, "2");
    }
    #[test]
    fn reports_bad_defaults_duplicate_ids_invalid_bits_and_overlaps() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default"],
            &["A", "UINT8", "35", "0", "300"],
            &["A", "UINT8", "36", "0", "1"],
            &["B", "BOOL", "37", "8", "1"],
            &["C", "UINT8", "35", "0", "1"],
        ]);
        let mut opts = options();
        opts.fallback_defaults = true;
        let report = parse(&rows, &opts).unwrap();
        assert_eq!(report.warning_count, 2);
        assert!(report.error_count >= 3);
        opts.payload_length = Some(0);
        assert!(parse(&rows, &opts)
            .unwrap()
            .errors
            .iter()
            .any(|e| e.contains("载荷长度")));
        opts.header_row = 0;
        assert!(parse(&rows, &opts).is_err());
    }
    #[test]
    fn rejects_duplicate_locations_even_with_identical_defaults_and_lists_every_vid() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default", "package", "name"],
            &["VID-A", "BOOL", "35", "2", "1", "P1", "门状态"],
            &["VID-B", "BOOL", "35.0", "2.0", "1", "P1", "开门状态"],
            &["VID-C", "BOOL", "35", "2", "1", "P1", "第三信号"],
        ]);
        let mut opts = options();
        opts.columns.insert("name".into(), 6);
        let report = parse(&rows, &opts).unwrap();
        assert_eq!(report.error_count, 1);
        let conflict = &report.location_conflicts[0];
        assert_eq!(
            (
                &*conflict.package_id,
                conflict.byte_offset,
                conflict.bit_offset
            ),
            ("P1", 35, 2)
        );
        assert_eq!(
            conflict
                .signals
                .iter()
                .map(|s| (&*s.vid, s.row))
                .collect::<Vec<_>>(),
            vec![("VID-A", 2), ("VID-B", 3), ("VID-C", 4)]
        );
        assert_eq!(conflict.signals[0].name, "门状态");
        assert_eq!(conflict.signals[0].default_value, "1");
    }
    #[test]
    fn permits_distinct_bits_packages_and_byte_offsets() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default", "package"],
            &["A", "BOOL", "35", "0", "0", "P1"],
            &["B", "BOOL", "35", "1", "0", "P1"],
            &["C", "BOOL", "35", "0", "0", "P2"],
            &["D", "BOOL", "36", "0", "0", "P1"],
        ]);
        let report = parse(&rows, &options()).unwrap();
        assert_eq!(report.error_count, 0);
        assert!(report.location_conflicts.is_empty());
    }
    #[test]
    fn uses_source_bits_and_offsets_before_normalization_and_keeps_invalid_rows() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default", "package"],
            &["A", "UINT8", "0", "3", "0", "P1"],
            &["B", "UINT8", "0", "3", "0", "P1"],
            &["C", "UNKNOWN", "1", "", "bad", "P1"],
            &["C", "BOOL", "1", "0", "bad", "P1"],
        ]);
        let mut opts = options();
        opts.relative_offsets = true;
        let report = parse(&rows, &opts).unwrap();
        assert_eq!(report.location_conflicts.len(), 2);
        assert_eq!(report.location_conflicts[0].byte_offset, 0);
        assert!(report.location_conflicts[0].byte_only);
        assert_eq!(report.location_conflicts[0].signals[0].raw_bit_offset, "3");
        assert_eq!(report.location_conflicts[1].signals.len(), 2);
        assert_eq!(report.signals[0].bit, 0);
        // All rows can fail normal parsing; conflict details must still survive.
        opts.relative_offsets = false;
        let report = parse(&rows, &opts).unwrap();
        assert!(report.signals.is_empty());
        assert_eq!(report.location_conflicts.len(), 2);
        // A too-short payload must not discard the detailed report either.
        opts.relative_offsets = true;
        opts.payload_length = Some(0);
        assert_eq!(parse(&rows, &opts).unwrap().location_conflicts.len(), 2);
    }
    #[test]
    fn warns_for_nonzero_integer_bits_but_not_zero_blank_or_boolean_bits() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default", "package", "name"],
            &["I16", "INT16", "35", "3", "-1", "P1", "有符号整数"],
            &[
                "U32",
                "UNSIGNED32",
                "37",
                "5",
                "0xFFFFFFFF",
                "P1",
                "无符号整数",
            ],
            &["ZERO", "INTEGER16", "41", "0", "12", "P1", ""],
            &["BLANK", "UNSIGNED32", "43", "", "1000", "P1", ""],
            &["BOOL", "BOOLEAN1", "47", "4", "1", "P1", ""],
        ]);
        let mut opts = options();
        opts.columns.insert("name".into(), 6);
        let report = parse(&rows, &opts).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.warning_count, 2);
        assert_eq!(report.bit_offset_warnings.len(), 2);
        assert_eq!(report.bit_offset_warnings[0].kind, "INTEGER16");
        assert_eq!(report.bit_offset_warnings[0].row, 2);
        assert_eq!(report.bit_offset_warnings[0].byte_offset, 35);
        assert_eq!(report.bit_offset_warnings[0].bit_offset, 3);
        assert_eq!(report.bit_offset_warnings[0].name, "有符号整数");
        assert_eq!(report.bit_offset_warnings[1].vid, "U32");
        assert!(report.warnings.iter().all(|w| w.contains("位偏移应为0")));
        assert_eq!(report.signals[0].bit, 0);
        assert_eq!(report.signals[1].bit, 0);
        assert_eq!(report.signals[4].bit, 4);
        assert_eq!(
            report.default_payload_hex,
            "FF FF FF FF FF FF 00 0C 00 00 03 E8 10"
        );
    }
    #[test]
    fn rejects_same_package_integer_bytes_regardless_of_bits_and_type() {
        let kinds = [
            "UNSIGNED8",
            "UNSIGNED16",
            "UNSIGNED32",
            "INTEGER8",
            "INTEGER16",
            "INTEGER32",
        ];
        let mut rows = vec![vec![
            "id".to_string(),
            "type".into(),
            "offset".into(),
            "bit".into(),
            "default".into(),
            "package".into(),
        ]];
        for (index, kind) in kinds.iter().enumerate() {
            rows.push(vec![
                format!("A-{kind}"),
                kind.to_string(),
                (35 + index * 8).to_string(),
                "0".into(),
                "0".into(),
                "P1".into(),
            ]);
            rows.push(vec![
                format!("B-{kind}"),
                kind.to_string(),
                (35 + index * 8).to_string(),
                "7".into(),
                "0".into(),
                "P1".into(),
            ]);
        }
        let refs: Vec<Vec<&str>> = rows
            .iter()
            .map(|r| r.iter().map(String::as_str).collect())
            .collect();
        let slices: Vec<&[&str]> = refs.iter().map(Vec::as_slice).collect();
        let report = parse(&range(&slices), &options()).unwrap();
        assert_eq!(report.error_count, 6);
        assert_eq!(report.location_conflicts.len(), 6);
        assert!(report
            .location_conflicts
            .iter()
            .all(|c| c.byte_only && c.signals.len() == 2));
        assert_eq!(report.location_conflicts[0].signals[1].raw_bit_offset, "7");
        assert!(report.errors.iter().all(|e| e.contains("不考虑位偏移")));
        // Different integer types also cannot start at the same byte.
        let rows = range(&[
            &["id", "type", "offset", "bit", "default", "package"],
            &["X", "INT16", "35", "1", "0", "P1"],
            &["Y", "UINT32", "35", "2", "0", "P1"],
        ]);
        let report = parse(&rows, &options()).unwrap();
        assert_eq!(report.location_conflicts.len(), 1);
        assert!(report.location_conflicts[0].byte_only);
    }
    #[test]
    fn integer_byte_check_ignores_invalid_bits_but_respects_package_and_filters() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default", "package"],
            &["X", "INTEGER16", "35", "bad", "0", "P1"],
            &["Y", "UNSIGNED32", "35", "9", "0", "P1"],
            &["Z", "UNSIGNED32", "35", "0", "0", "P2"],
            &["W", "UNSIGNED32", "39", "0", "0", "P2"],
        ]);
        let report = parse(&rows, &options()).unwrap();
        assert_eq!(report.location_conflicts.len(), 1);
        assert_eq!(report.location_conflicts[0].package_id, "P1");
        assert_eq!(report.location_conflicts[0].signals.len(), 2);
        let mut opts = options();
        opts.package_filter = "P2".into();
        let report = parse(&rows, &opts).unwrap();
        assert_eq!(report.error_count, 0);
        assert!(report.location_conflicts.is_empty());
    }
    #[test]
    fn integer_byte_conflicts_are_complete_after_a_hundred_errors() {
        let mut rows = Range::new((0, 0), (302, 5));
        for r in 1..=302 {
            for (c, value) in [
                format!("VID-{r}"),
                "UNSIGNED32".into(),
                (35 + (r - 1) / 2 * 4).to_string(),
                (r % 2).to_string(),
                "0".into(),
                "P1".into(),
            ]
            .into_iter()
            .enumerate()
            {
                rows.set_value((r, c as u32), Data::String(value));
            }
        }
        let report = parse(&rows, &options()).unwrap();
        assert_eq!(report.error_count, 151);
        assert_eq!(report.errors.len(), 100);
        assert_eq!(report.location_conflicts.len(), 151);
        assert!(report.location_conflicts.iter().all(|c| c.byte_only));
        let json = serde_json::to_value(report).unwrap();
        assert_eq!(
            json["locationConflicts"][150]["signals"][1]["vid"],
            "VID-302"
        );
    }
    #[test]
    fn covers_all_six_integer_types_with_nonzero_bits_without_warning_on_zero() {
        let kinds = [
            "UNSIGNED8",
            "UNSIGNED16",
            "UNSIGNED32",
            "INTEGER8",
            "INTEGER16",
            "INTEGER32",
        ];
        let mut rows = vec![vec![
            "id".to_string(),
            "type".into(),
            "offset".into(),
            "bit".into(),
            "default".into(),
            "package".into(),
        ]];
        for (index, kind) in kinds.iter().enumerate() {
            rows.push(vec![
                format!("NONZERO-{kind}"),
                kind.to_string(),
                (35 + index * 4).to_string(),
                "3".into(),
                "0".into(),
                "P1".into(),
            ]);
        }
        for (index, kind) in kinds.iter().enumerate() {
            rows.push(vec![
                format!("ZERO-{kind}"),
                kind.to_string(),
                (59 + index * 4).to_string(),
                "0".into(),
                "0".into(),
                "P1".into(),
            ]);
        }
        let refs: Vec<Vec<&str>> = rows
            .iter()
            .map(|r| r.iter().map(String::as_str).collect())
            .collect();
        let slices: Vec<&[&str]> = refs.iter().map(Vec::as_slice).collect();
        let report = parse(&range(&slices), &options()).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.signals.len(), 12);
        assert_eq!(report.warning_count, 6);
        assert_eq!(report.bit_offset_warnings.len(), 6);
        for (warning, kind) in report.bit_offset_warnings.iter().zip(kinds) {
            assert_eq!(warning.kind, kind);
            assert_eq!(warning.vid, format!("NONZERO-{kind}"));
            assert_eq!(warning.bit_offset, 3);
        }
        assert!(report.signals.iter().all(|s| s.bit == 0));
    }
    #[test]
    fn preserves_all_bit_warning_details_beyond_the_generic_warning_limit() {
        let mut rows = vec![vec![
            "id".to_string(),
            "type".into(),
            "offset".into(),
            "bit".into(),
            "default".into(),
            "package".into(),
        ]];
        for index in 0..151 {
            rows.push(vec![
                format!("VID-{index}"),
                "UNSIGNED32".into(),
                (35 + index * 4).to_string(),
                "3".into(),
                "0".into(),
                "P1".into(),
            ]);
        }
        let refs: Vec<Vec<&str>> = rows
            .iter()
            .map(|r| r.iter().map(String::as_str).collect())
            .collect();
        let slices: Vec<&[&str]> = refs.iter().map(Vec::as_slice).collect();
        let report = parse(&range(&slices), &options()).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.warning_count, 151);
        assert_eq!(report.warnings.len(), 100);
        assert_eq!(report.bit_offset_warnings.len(), 151);
        let json = serde_json::to_value(&report).unwrap();
        assert_eq!(json["bitOffsetWarnings"][150]["vid"], "VID-150");
        assert_eq!(json["bitOffsetWarnings"][150]["row"], 152);
    }
    #[test]
    fn validates_only_rows_matching_both_filters() {
        let rows = range(&[
            &[
                "id", "type", "offset", "bit", "default", "package", "project",
            ],
            &["A", "BOOL", "35", "0", "0", "P1", "X"],
            &["B", "BOOL", "35", "0", "0", "P1", "Y"],
            &["C", "BOOL", "35", "1", "0", "P2", "X"],
            &["D", "BOOL", "35", "1", "0", "P2", "X"],
        ]);
        let mut opts = options();
        opts.columns.insert("project".into(), 6);
        opts.project_filter = "X".into();
        opts.package_filter = "P1".into();
        let report = parse(&rows, &opts).unwrap();
        assert_eq!(report.error_count, 0);
        assert_eq!(report.signals.len(), 1);
        assert_eq!(report.skipped_rows, 3);
        opts.columns.remove("project");
        assert!(parse(&rows, &opts).err().unwrap().contains("映射项目号"));
    }
    #[test]
    fn requires_package_ids_and_treats_an_unmapped_bit_as_zero() {
        let rows = range(&[
            &["id", "type", "offset", "bit", "default", "package"],
            &["A", "BOOL", "35", "2", "0", "P1"],
            &["B", "BOOL", "35", "3", "0", "P1"],
            &["C", "BOOL", "35", "4", "0", ""],
        ]);
        let mut opts = options();
        opts.columns.remove("bit");
        let report = parse(&rows, &opts).unwrap();
        assert_eq!(report.error_count, 2);
        assert_eq!(report.location_conflicts[0].bit_offset, 0);
        assert!(report
            .errors
            .iter()
            .any(|e| e.contains("VID C：包 ID 为空")));
        opts.columns.remove("package");
        assert!(parse(&rows, &opts).err().unwrap().contains("package"));
    }
    #[test]
    fn never_truncates_location_conflicts_at_the_generic_error_limit() {
        let mut rows = Range::new((0, 0), (302, 5));
        for r in 1..=302 {
            for (c, value) in [
                format!("VID-{r}"),
                "BOOL".into(),
                (35 + (r - 1) / 2).to_string(),
                "0".into(),
                "0".into(),
                "P1".into(),
            ]
            .into_iter()
            .enumerate()
            {
                rows.set_value((r, c as u32), Data::String(value));
            }
        }
        let report = parse(&rows, &options()).unwrap();
        assert_eq!(report.error_count, 151);
        assert_eq!(report.errors.len(), 100);
        assert_eq!(report.location_conflicts.len(), 151);
        assert_eq!(
            report.location_conflicts.last().unwrap().signals[1].vid,
            "VID-302"
        );
        let json = serde_json::to_value(report).unwrap();
        assert_eq!(json["locationConflicts"][150]["signals"][1]["row"], 303);
    }
    #[test]
    #[ignore = "Requires SENDP_POINT_WORKBOOK to point to the supplied Excel fixture"]
    fn real_workbook_matches_builtin_defaults_and_reports_duplicate_locations() {
        let path = std::env::var("SENDP_POINT_WORKBOOK").expect("Set SENDP_POINT_WORKBOOK");
        let mut book = workbook(std::fs::read(path).unwrap()).unwrap();
        let range = book.worksheet_range("全量表").unwrap();
        let mut opts = options();
        opts.fallback_defaults = true;
        opts.payload_length = Some(13904);
        opts.columns = HashMap::from([
            ("id".into(), 0),
            ("system".into(), 2),
            ("port".into(), 4),
            ("name".into(), 6),
            ("description".into(), 7),
            ("note".into(), 8),
            ("car".into(), 9),
            ("default".into(), 11),
            ("kind".into(), 12),
            ("offset".into(), 13),
            ("bit".into(), 14),
            ("package".into(), 10),
        ]);
        let report = parse(&range, &opts).unwrap();
        assert_eq!(
            report.error_count,
            report.location_conflicts.len(),
            "{:?}",
            report.errors
        );
        println!(
            "signals={}, payload={}, warnings={}, errors={}",
            report.signals.len(),
            report.payload_length,
            report.warning_count,
            report.error_count
        );
        assert_eq!(report.signals.len(), 24595);
        assert_eq!(report.payload_length, 13904);
        let builtin: serde_json::Value =
            serde_json::from_str(include_str!("../../src/pma8t/template.json")).unwrap();
        let payload = builtin["fields"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["id"] == "payload")
            .unwrap()["value"]
            .as_str()
            .unwrap();
        assert_eq!(
            report.default_payload_hex.to_lowercase(),
            payload.to_lowercase()
        );
    }
}
