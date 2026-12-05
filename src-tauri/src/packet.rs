use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
};
use time::{OffsetDateTime, UtcOffset};

pub const MAX_PACKET: usize = 1024 * 1024;
fn yes() -> bool {
    true
}
fn one() -> String {
    "1".into()
}
fn le() -> String {
    "le".into()
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub id: String,
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub value: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default = "le")]
    pub endian: String,
    #[serde(default)]
    pub encoding: String,
    #[serde(default)]
    pub size: Option<usize>,
    #[serde(default)]
    pub pad: u8,
    #[serde(default)]
    pub pad_side: PadSide,
    #[serde(default)]
    pub truncate: bool,
    #[serde(default = "one")]
    pub repeat: String,
    #[serde(default)]
    pub condition: Option<Condition>,
    #[serde(default)]
    pub children: Vec<Field>,
    #[serde(default)]
    pub range: Vec<String>,
    #[serde(default)]
    pub offset: i64,
    #[serde(default)]
    pub crc: Option<Crc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub datetime: Option<DateTimeConfig>,
}
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PadSide {
    Start,
    #[default]
    End,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DateTimeConfig {
    offset_minutes: i16,
    millis_encoding: MillisEncoding,
}
impl Default for DateTimeConfig {
    fn default() -> Self {
        Self {
            offset_minutes: 480,
            millis_encoding: MillisEncoding::Split100,
        }
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum MillisEncoding {
    Split100,
    U16Be,
    U16Le,
}
impl DateTimeConfig {
    fn encode(self, now: OffsetDateTime) -> Result<[u8; 8], String> {
        if !(-1439..=1439).contains(&self.offset_minutes) {
            return Err("时区偏移须在 -1439 至 1439 分钟之间".into());
        }
        let offset = UtcOffset::from_whole_seconds(i32::from(self.offset_minutes) * 60)
            .map_err(|err| err.to_string())?;
        let local = now.checked_to_offset(offset).ok_or("时间超出日期范围")?;
        let millis = local.millisecond();
        let end = match self.millis_encoding {
            MillisEncoding::Split100 => [(millis / 100) as u8, (millis % 100) as u8],
            MillisEncoding::U16Be => millis.to_be_bytes(),
            MillisEncoding::U16Le => millis.to_le_bytes(),
        };
        Ok([
            local.year().rem_euclid(100) as u8,
            u8::from(local.month()),
            local.day(),
            local.hour(),
            local.minute(),
            local.second(),
            end[0],
            end[1],
        ])
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Condition {
    pub variable: String,
    pub equals: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Crc {
    pub polynomial: u32,
    pub initial: u32,
    pub xor_out: u32,
    pub reflected: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BuildRequest {
    pub fields: Vec<Field>,
    #[serde(default)]
    pub variables: HashMap<String, String>,
    #[serde(default)]
    pub sequence: u64,
    #[serde(default)]
    pub iteration: u64,
    #[serde(default)]
    pub elapsed_ms: u64,
    #[serde(default = "default_generator_offset")]
    pub generator_offset_minutes: i16,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub generators: Vec<crate::generator::Target>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Span {
    pub id: String,
    pub name: String,
    pub offset: usize,
    pub length: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<Span>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit_length: Option<usize>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Packet {
    pub bytes: Vec<u8>,
    pub hex: String,
    pub spans: Vec<Span>,
}
fn default_generator_offset() -> i16 {
    480
}
pub fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}
pub fn parse_hex(value: &str) -> Result<Vec<u8>, String> {
    let s: String = value
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '_')
        .collect();
    let s = s.replace("0x", "").replace("0X", "");
    if s.len() % 2 != 0 || !s.is_ascii() {
        return Err("HEX 必须由完整的双位字节组成".into());
    }
    (0..s.len())
        .step_by(2)
        .map(|i| {
            u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| format!("非法 HEX: {}", &s[i..i + 2]))
        })
        .collect()
}
pub fn interpolate(s: &str, vars: &HashMap<String, String>) -> Result<String, String> {
    let mut result = String::new();
    let mut rest = s;
    while let Some(i) = rest.find("${") {
        result.push_str(&rest[..i]);
        let tail = &rest[i + 2..];
        let j = tail.find('}').ok_or("变量引用缺少 }")?;
        result.push_str(
            vars.get(&tail[..j])
                .ok_or_else(|| format!("未知变量: {}", &tail[..j]))?,
        );
        rest = &tail[j + 1..];
        if result.len() > MAX_PACKET * 2 {
            return Err("变量展开过大".into());
        }
    }
    result.push_str(rest);
    Ok(result)
}
pub(super) fn integer(s: &str) -> Result<i128, String> {
    let s = s.trim();
    if let Some(v) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        i128::from_str_radix(v, 16)
    } else {
        s.parse()
    }
    .map_err(|_| format!("非法整数: {s}"))
}
pub(super) fn numeric(
    n: i128,
    width: usize,
    signed: bool,
    endian: &str,
) -> Result<Vec<u8>, String> {
    let bits = width * 8;
    let (min, max) = if signed {
        (-(1i128 << (bits - 1)), (1i128 << (bits - 1)) - 1)
    } else {
        (0, (1i128 << bits) - 1)
    };
    if n < min || n > max {
        return Err(format!(
            "{n} 超出 {} 位{}整数范围",
            bits,
            if signed { "有符号" } else { "无符号" }
        ));
    }
    Ok(if endian == "be" {
        n.to_be_bytes()[16 - width..].to_vec()
    } else {
        n.to_le_bytes()[..width].to_vec()
    })
}
pub fn encode_text(value: &str, encoding: &str) -> Result<Vec<u8>, String> {
    if encoding.is_empty() || encoding.eq_ignore_ascii_case("utf-8") {
        return Ok(value.as_bytes().to_vec());
    }
    if encoding.eq_ignore_ascii_case("ascii") {
        return if value.is_ascii() {
            Ok(value.as_bytes().to_vec())
        } else {
            Err("ASCII 不支持此字符".into())
        };
    }
    if encoding == "utf-16le" || encoding == "utf-16be" {
        return Ok(value
            .encode_utf16()
            .flat_map(|n| {
                if encoding == "utf-16be" {
                    n.to_be_bytes()
                } else {
                    n.to_le_bytes()
                }
            })
            .collect());
    }
    let codec = encoding_rs::Encoding::for_label(encoding.as_bytes()).ok_or("不支持的字符编码")?;
    let (data, _, errors) = codec.encode(value);
    if errors {
        return Err("包含编码无法表示的字符".into());
    }
    Ok(data.into_owned())
}
pub fn checksum(bytes: &[u8], kind: &str, custom: Option<&Crc>) -> u32 {
    if kind == "sum8" {
        return bytes.iter().fold(0u8, |a, b| a.wrapping_add(*b)) as u32;
    }
    if kind == "xor8" {
        return bytes.iter().fold(0u8, |a, b| a ^ b) as u32;
    }
    let width = if kind == "crc32" { 32 } else { 16 };
    let default = if width == 32 {
        Crc {
            polynomial: 0xedb88320,
            initial: 0xffffffff,
            xor_out: 0xffffffff,
            reflected: true,
        }
    } else {
        Crc {
            polynomial: 0xa001,
            initial: 0xffff,
            xor_out: 0,
            reflected: true,
        }
    };
    let p = custom.unwrap_or(&default);
    let mask = if width == 32 { u32::MAX } else { 0xffff };
    let mut crc = p.initial & mask;
    for b in bytes {
        if p.reflected {
            crc ^= *b as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    (crc >> 1) ^ p.polynomial
                } else {
                    crc >> 1
                };
            }
        } else {
            crc ^= (*b as u32) << (width - 8);
            for _ in 0..8 {
                crc = if crc & (1 << (width - 1)) != 0 {
                    (crc << 1) ^ p.polynomial
                } else {
                    crc << 1
                };
            }
        }
        crc &= mask;
    }
    (crc ^ p.xor_out) & mask
}
#[derive(Default)]
struct EncodedField {
    bytes: Vec<u8>,
    children: Vec<Span>,
    unit_length: Option<usize>,
}
struct Builder<'a> {
    fields: &'a [Field],
    vars: &'a HashMap<String, String>,
    now: OffsetDateTime,
    cache: HashMap<String, Rc<EncodedField>>,
    visiting: HashSet<String>,
    depth: usize,
}
impl Builder<'_> {
    fn field(&mut self, id: &str) -> Result<Rc<EncodedField>, String> {
        if let Some(v) = self.cache.get(id) {
            return Ok(v.clone());
        }
        if !self.visiting.insert(id.into()) {
            return Err(format!("字段依赖循环: {id}"));
        }
        let f = self
            .fields
            .iter()
            .find(|f| f.id == id)
            .ok_or_else(|| format!("不存在的字段引用: {id}"))?
            .clone();
        let result = Rc::new(self.render(&f).map_err(|e| format!("{}: {e}", f.name))?);
        self.visiting.remove(id);
        self.cache.insert(id.into(), result.clone());
        Ok(result)
    }
    fn render(&mut self, f: &Field) -> Result<EncodedField, String> {
        if !f.enabled {
            return Ok(EncodedField::default());
        }
        if let Some(c) = &f.condition {
            if self
                .vars
                .get(&c.variable)
                .ok_or_else(|| format!("未知条件变量: {}", c.variable))?
                != &interpolate(&c.equals, self.vars)?
            {
                return Ok(EncodedField::default());
            }
        }
        if f.endian != "be" && f.endian != "le" {
            return Err("字节序只能是 le 或 be".into());
        }
        let count = integer(&interpolate(&f.repeat, self.vars)?)?;
        if !(0..=10000).contains(&count) {
            return Err("重复次数必须在 0..10000 内".into());
        }
        let value = || interpolate(&f.value, self.vars);
        let mut children = vec![];
        let mut bytes = match f.kind.as_str() {
            "hex" | "file" => parse_hex(&value()?)?,
            "string" => encode_text(&value()?, &f.encoding)?,
            "datetime8" => f.datetime.unwrap_or_default().encode(self.now)?.to_vec(),
            "group" => {
                let (bytes, spans) =
                    build_fields(&f.children, self.vars, self.now, self.depth + 1)?;
                children = spans;
                bytes
            }
            "f32" => {
                let n: f32 = value()?.parse().map_err(|_| "非法 f32")?;
                if !n.is_finite() {
                    return Err("浮点数必须有限".into());
                }
                if f.endian == "be" {
                    n.to_be_bytes().to_vec()
                } else {
                    n.to_le_bytes().to_vec()
                }
            }
            "f64" => {
                let n: f64 = value()?.parse().map_err(|_| "非法 f64")?;
                if !n.is_finite() {
                    return Err("浮点数必须有限".into());
                }
                if f.endian == "be" {
                    n.to_be_bytes().to_vec()
                } else {
                    n.to_le_bytes().to_vec()
                }
            }
            "length" | "sum8" | "xor8" | "crc16" | "crc32" => {
                let ids = if f.range.is_empty() {
                    self.fields
                        .iter()
                        .take_while(|x| x.id != f.id)
                        .map(|x| x.id.clone())
                        .collect::<Vec<_>>()
                } else {
                    f.range.clone()
                };
                let mut input = vec![];
                for id in ids {
                    let b = self.field(&id)?;
                    if input.len() + b.bytes.len() > MAX_PACKET {
                        return Err("计算范围超过 1 MiB".into());
                    }
                    input.extend_from_slice(&b.bytes);
                }
                let n = if f.kind == "length" {
                    input.len() as i128 + f.offset as i128
                } else {
                    checksum(&input, &f.kind, f.crc.as_ref()) as i128
                };
                let w = if f.kind == "crc32" {
                    4
                } else if f.kind == "sum8" || f.kind == "xor8" {
                    1
                } else {
                    f.size.unwrap_or(2)
                };
                if ![1, 2, 4, 8].contains(&w) {
                    return Err("计算字段宽度必须为 1/2/4/8".into());
                }
                numeric(n, w, false, &f.endian)?
            }
            k if ["u8", "u16", "u32", "u64", "i8", "i16", "i32", "i64"].contains(&k) => numeric(
                integer(&value()?)?,
                k[1..].parse::<usize>().unwrap() / 8,
                k.starts_with('i'),
                &f.endian,
            )?,
            _ => return Err(format!("不支持的字段类型: {}", f.kind)),
        };
        if ["string", "hex", "file", "group"].contains(&f.kind.as_str()) {
            if let Some(size) = f.size {
                if size > MAX_PACKET {
                    return Err("固定长度超过 1 MiB".into());
                }
                if bytes.len() > size && !f.truncate {
                    return Err(format!("内容 {} 字节超过固定长度 {size}", bytes.len()));
                }
                let original_length = bytes.len();
                bytes.resize(size, f.pad);
                if size > original_length && matches!(f.pad_side, PadSide::Start) {
                    let padding = size - original_length;
                    bytes.copy_within(..original_length, padding);
                    bytes[..padding].fill(f.pad);
                    for span in &mut children {
                        span.offset += padding;
                    }
                }
            }
        }
        if bytes.len().saturating_mul(count as usize) > MAX_PACKET {
            return Err("字段超过 1 MiB".into());
        }
        let unit_length = (f.kind == "group").then_some(bytes.len());
        if count != 1 {
            bytes = bytes.repeat(count as usize);
        }
        Ok(EncodedField {
            bytes,
            children,
            unit_length,
        })
    }
}
fn build_fields(
    fields: &[Field],
    vars: &HashMap<String, String>,
    now: OffsetDateTime,
    depth: usize,
) -> Result<(Vec<u8>, Vec<Span>), String> {
    if depth > 16 || fields.len() > 512 {
        return Err("结构过深或字段超过 512 个".into());
    }
    let mut ids = HashSet::new();
    for f in fields {
        if f.id.is_empty() || !ids.insert(&f.id) {
            return Err("同级字段 ID 不能为空或重复".into());
        }
    }
    let mut b = Builder {
        fields,
        vars,
        now,
        cache: HashMap::new(),
        visiting: HashSet::new(),
        depth,
    };
    let mut bytes = vec![];
    let mut spans = vec![];
    for f in fields {
        let value = b.field(&f.id)?;
        spans.push(Span {
            id: f.id.clone(),
            name: f.name.clone(),
            offset: bytes.len(),
            length: value.bytes.len(),
            children: value.children.clone(),
            unit_length: value.unit_length,
        });
        bytes.extend_from_slice(&value.bytes);
        if bytes.len() > MAX_PACKET {
            return Err("报文超过 1 MiB".into());
        }
    }
    Ok((bytes, spans))
}
pub fn build_with_suffix(req: &BuildRequest, suffix: &str) -> Result<Packet, String> {
    build_at(req, suffix, OffsetDateTime::now_utc())
}

fn build_at(req: &BuildRequest, suffix: &str, now: OffsetDateTime) -> Result<Packet, String> {
    let mut vars = req.variables.clone();
    vars.insert("seq".into(), req.sequence.to_string());
    vars.insert(
        "timestamp".into(),
        now.unix_timestamp_nanos().div_euclid(1_000_000).to_string(),
    );
    vars.insert("random".into(), rand::random::<u32>().to_string());
    let generated;
    let fields = if req.generators.is_empty() {
        &req.fields
    } else {
        let mut fields = req.fields.clone();
        crate::generator::apply(
            &mut fields,
            &req.generators,
            crate::generator::Context {
                now,
                index: req.iteration,
                sequence: req.sequence,
                elapsed_ms: req.elapsed_ms,
                offset_minutes: req.generator_offset_minutes,
            },
        )?;
        generated = fields;
        &generated
    };
    let (mut bytes, spans) = build_fields(fields, &vars, now, 0)?;
    bytes.extend(parse_hex(suffix)?);
    if bytes.len() > MAX_PACKET {
        return Err("报文超过 1 MiB".into());
    }
    Ok(Packet {
        hex: hex(&bytes),
        bytes,
        spans,
    })
}

pub fn build(req: &BuildRequest) -> Result<Packet, String> {
    build_with_suffix(req, "")
}

#[derive(Serialize)]
pub struct FieldLength {
    id: String,
    length: Option<usize>,
    error: Option<String>,
}

// Measure each row separately. Checksum/length values depend on other fields,
// but their encoded widths do not; a broken reference must not hide that width.
pub fn field_lengths(req: &BuildRequest) -> Vec<FieldLength> {
    fn normalize(fields: &mut [Field]) {
        for field in fields {
            let width = match field.kind.as_str() {
                "crc32" => Some(4),
                "sum8" | "xor8" => Some(1),
                "length" | "crc16" => Some(field.size.unwrap_or(2)),
                _ => None,
            };
            if let Some(width) = width {
                field.kind = format!("u{}", width * 8);
                field.value = "0".into();
            }
            normalize(&mut field.children);
        }
    }
    fn measure(
        fields: &[Field],
        vars: &HashMap<String, String>,
        now: OffsetDateTime,
        depth: usize,
        rows: &mut Vec<FieldLength>,
    ) {
        if depth > 16 {
            return;
        }
        for field in fields {
            let mut builder = Builder {
                fields,
                vars,
                now,
                cache: HashMap::new(),
                visiting: HashSet::new(),
                depth,
            };
            let result = builder.field(&field.id);
            rows.push(FieldLength {
                id: field.id.clone(),
                length: result.as_ref().ok().map(|value| value.bytes.len()),
                error: result.err(),
            });
            measure(&field.children, vars, now, depth + 1, rows);
        }
    }
    let now = OffsetDateTime::now_utc();
    let mut vars = req.variables.clone();
    vars.insert("seq".into(), req.sequence.to_string());
    vars.insert(
        "timestamp".into(),
        now.unix_timestamp_nanos().div_euclid(1_000_000).to_string(),
    );
    vars.insert("random".into(), rand::random::<u32>().to_string());
    let mut fields = req.fields.clone();
    normalize(&mut fields);
    let mut rows = vec![];
    measure(&fields, &vars, now, 0, &mut rows);
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_payload_updates_length_crc_and_shares_packet_clock() {
        let mut req: BuildRequest = serde_json::from_value(serde_json::json!({
            "fields":[{"id":"payload","name":"载荷","kind":"hex","value":"A0 00 00"},
              {"id":"length","name":"长度","kind":"length","size":2,"endian":"be","range":["payload"]},
              {"id":"clock","name":"时间","kind":"datetime8"},
              {"id":"crc","name":"校验","kind":"crc16","range":["payload","clock"]}],
            "generators":[{"id":"one","name":"故障位","fieldId":"payload","kind":"bool","byteOffset":0,"bit":1,"endian":"be","defaultValue":"0","rule":{"mode":"function","code":"return index % 2;"}},
             {"id":"time","name":"毫秒信号","fieldId":"payload","kind":"u16","byteOffset":1,"bit":0,"endian":"be","defaultValue":"0","rule":{"mode":"function","code":"return Millisecond();"}}]
        })).unwrap();
        let now = OffsetDateTime::from_unix_timestamp(1796101822)
            .unwrap()
            .replace_millisecond(738)
            .unwrap();
        let first = build_at(&req, "", now).unwrap();
        req.iteration = 1;
        let second = build_at(&req, "", now).unwrap();
        assert_eq!(first.bytes[0], 0xa0);
        assert_eq!(second.bytes[0], 0xa2);
        assert_eq!(&second.bytes[1..3], &738u16.to_be_bytes());
        assert_eq!(&second.bytes[3..5], &[0, 3]);
        assert_eq!(&second.bytes[11..13], &[7, 38]);
        assert_ne!(&first.bytes[13..15], &second.bytes[13..15]);
        assert_eq!(second.spans[0].length, 3);
    }
    fn req(fields: serde_json::Value) -> BuildRequest {
        serde_json::from_value(
            serde_json::json!({"fields":fields,"variables":{"msg":"Hi"},"sequence":258}),
        )
        .unwrap()
    }
    #[test]
    fn custom_protocol_forward_length_crc_and_spans() {
        let r = req(serde_json::json!([
            {"id":"head","name":"包头","kind":"hex","value":"AA 55"},
            {"id":"seq","name":"序号","kind":"u16","value":"${seq}"},
            {"id":"len","name":"长度","kind":"length","range":["data"]},
            {"id":"data","name":"数据","kind":"string","value":"${msg}"},
            {"id":"crc","name":"校验","kind":"crc16","range":["seq","len","data"]}
        ]));
        let p = build(&r).unwrap();
        assert_eq!(&p.bytes[..8], &[0xaa, 0x55, 2, 1, 2, 0, b'H', b'i']);
        assert_eq!(
            &p.bytes[8..],
            &(checksum(&p.bytes[2..8], "crc16", None) as u16).to_le_bytes()
        );
        assert_eq!(p.spans[3].offset, 6);
        assert_eq!(p.spans[3].length, 2);
    }
    #[test]
    fn checksum_known_vectors() {
        assert_eq!(checksum(b"123456789", "crc16", None), 0x4b37);
        assert_eq!(checksum(b"123456789", "crc32", None), 0xcbf43926);
        assert_eq!(checksum(&[255, 2], "sum8", None), 1);
        assert_eq!(checksum(&[0xaa, 0x55], "xor8", None), 255);
    }
    #[test]
    fn cycles_unknown_variables_and_overflow_rejected() {
        assert!(build(&req(serde_json::json!([{"id":"a","name":"a","kind":"length","range":["b"]},{"id":"b","name":"b","kind":"length","range":["a"]}]))).unwrap_err().contains("循环"));
        assert!(build(&req(
            serde_json::json!([{"id":"a","name":"a","kind":"u8","value":"256"}])
        ))
        .is_err());
        assert!(build(&req(
            serde_json::json!([{"id":"a","name":"a","kind":"string","value":"${missing}"}])
        ))
        .is_err());
        assert!(parse_hex("A").is_err());
        assert!(parse_hex("你").is_err());
        assert_eq!(parse_hex("0xAA 0x55").unwrap(), vec![0xaa, 0x55]);
    }
    #[test]
    fn nested_conditions_repetition_padding_encoding() {
        let p=build(&req(serde_json::json!([
            {"id":"g","name":"组","kind":"group","repeat":"2","children":[{"id":"v","name":"v","kind":"i16","endian":"be","value":"-2"}]},
            {"id":"s","name":"字符串","kind":"string","value":"${msg}","size":4,"pad":32},
            {"id":"off","name":"禁用","kind":"u8","value":"1","condition":{"variable":"msg","equals":"bye"}}
        ]))).unwrap();
        assert_eq!(p.bytes, vec![255, 254, 255, 254, 72, 105, 32, 32]);
        assert_eq!(encode_text("中", "gbk").unwrap(), vec![0xd6, 0xd0]);
        assert!(encode_text("中", "ascii").is_err());
    }
    #[test]
    fn malicious_sizes_and_duplicate_ids_rejected() {
        assert!(build(&req(
            serde_json::json!([{"id":"a","name":"a","kind":"string","value":"x","size":1048577}])
        ))
        .is_err());
        assert!(build(&req(serde_json::json!([{"id":"a","name":"a","kind":"hex"},{"id":"a","name":"a","kind":"hex"}]))).is_err());
        assert!(build(&req(
            serde_json::json!([{"id":"a","name":"a","kind":"u8","value":"1","repeat":"10001"}])
        ))
        .is_err());
    }
    #[test]
    fn bundled_nested_example_builds_as_documented() {
        let request: BuildRequest =
            serde_json::from_str(include_str!("../../examples/nested-protocol.json")).unwrap();
        let packet = build(&request).unwrap();
        let payload = packet.spans.iter().find(|s| s.id == "payload").unwrap();
        assert_eq!(payload.length, 9);
        assert_eq!(
            &packet.bytes[payload.offset..payload.offset + payload.length],
            &[1, 255, 156, 255, 156, 255, 156, 222, 173]
        );
        assert_eq!(&packet.bytes[5..7], &[9, 0]);
    }
    #[test]
    fn nested_spans_preserve_unit_geometry_and_ignore_suffix() {
        let request = req(serde_json::json!([
            {"id":"head","name":"头","kind":"hex","value":"AA"},
            {"id":"group","name":"组","kind":"group","size":2,"truncate":true,"repeat":"2",
             "children":[
                 {"id":"first","name":"第一项","kind":"hex","value":"01"},
                 {"id":"second","name":"第二项","kind":"hex","value":"02 03"}
             ]}
        ]));
        let packet = build_with_suffix(&request, "0D 0A").unwrap();
        assert_eq!(packet.bytes, [0xaa, 1, 2, 1, 2, 13, 10]);
        assert_eq!(packet.hex, "AA 01 02 01 02 0D 0A");
        let group = &packet.spans[1];
        assert_eq!(
            (group.offset, group.length, group.unit_length),
            (1, 4, Some(2))
        );
        assert_eq!((group.children[1].offset, group.children[1].length), (1, 2));
        assert_eq!(packet.spans.len(), 2);
    }

    #[test]
    fn datetime_encodes_calendar_bytes_and_all_millisecond_modes() {
        use time::{Date, Month, Time};
        let now = Date::from_calendar_date(2021, Month::June, 30)
            .unwrap()
            .with_time(Time::from_hms_milli(15, 23, 23, 633).unwrap())
            .assume_utc();
        let request = req(serde_json::json!([
            {"id":"local","name":"日期时间","kind":"datetime8"},
            {"id":"be","name":"UTC 大端","kind":"datetime8",
             "datetime":{"offsetMinutes":0,"millisEncoding":"u16be"}},
            {"id":"le","name":"UTC 小端","kind":"datetime8",
             "datetime":{"offsetMinutes":0,"millisEncoding":"u16le"}}
        ]));
        let packet = build_at(&request, "", now).unwrap();
        assert_eq!(&packet.bytes[..8], &[0x15, 6, 30, 23, 23, 23, 6, 33]);
        assert_eq!(&packet.bytes[8..16], &[0x15, 6, 30, 15, 23, 23, 2, 0x79]);
        assert_eq!(&packet.bytes[16..], &[0x15, 6, 30, 15, 23, 23, 0x79, 2]);
        assert!(packet.spans.iter().all(|span| span.length == 8));
    }

    #[test]
    fn datetime_at_offset_25_refreshes_and_shares_the_clock_with_nested_fields_and_crc() {
        use time::{Date, Duration, Month, Time};
        let before = Date::from_calendar_date(2025, Month::December, 31)
            .unwrap()
            .with_time(Time::from_hms_milli(15, 59, 59, 999).unwrap())
            .assume_utc();
        let after = before + Duration::milliseconds(1);
        let request = req(serde_json::json!([
            {"id":"prefix","name":"前置字段","kind":"hex","size":25},
            {"id":"clock","name":"日期时间","kind":"datetime8","value":"${unused}"},
            {"id":"crc","name":"校验","kind":"crc16","range":["clock"]},
            {"id":"group","name":"子结构","kind":"group","children":[
                {"id":"clock","name":"日期时间","kind":"datetime8"},
                {"id":"unix","name":"Unix 毫秒","kind":"u64","value":"${timestamp}"}
            ]}
        ]));
        let first = build_at(&request, "", before).unwrap();
        let second = build_at(&request, "", after).unwrap();
        assert_eq!((second.spans[1].offset, second.spans[1].length), (25, 8));
        assert_eq!(&first.bytes[25..33], &[25, 12, 31, 23, 59, 59, 9, 99]);
        assert_eq!(&second.bytes[25..33], &[26, 1, 1, 0, 0, 0, 0, 0]);
        assert_ne!(&first.bytes[33..35], &second.bytes[33..35]);
        assert_eq!(
            &second.bytes[33..35],
            &(checksum(&second.bytes[25..33], "crc16", None) as u16).to_le_bytes()
        );
        assert_eq!(&second.bytes[25..33], &second.bytes[35..43]);
        assert_eq!(
            &second.bytes[43..],
            &((after.unix_timestamp_nanos() / 1_000_000) as u64).to_le_bytes()
        );
    }

    #[test]
    fn datetime_rejects_invalid_offset_and_supports_negative_offsets() {
        let mut request = req(serde_json::json!([
            {"id":"clock","name":"日期时间","kind":"datetime8",
             "datetime":{"offsetMinutes":-210,"millisEncoding":"split100"}}
        ]));
        let packet = build_at(&request, "", OffsetDateTime::UNIX_EPOCH).unwrap();
        assert_eq!(packet.bytes, [69, 12, 31, 20, 30, 0, 0, 0]);
        request.fields[0].datetime.as_mut().unwrap().offset_minutes = 1440;
        assert!(build_at(&request, "", OffsetDateTime::UNIX_EPOCH)
            .unwrap_err()
            .contains("时区偏移"));
    }
    #[test]
    fn pma8t_preset_builds_header_length_and_dynamic_clock_at_exact_offsets() {
        let request: BuildRequest =
            serde_json::from_str(include_str!("../../src/pma8t/template.json")).unwrap();
        let packet = build(&request).unwrap();
        assert_eq!(packet.bytes.len(), 13944);
        assert_eq!(&packet.bytes[..6], &[0xaa, 0xab, 0xac, 0, 0, 0x32]);
        assert_eq!(&packet.bytes[6..12], b"\0PMA8T");
        assert_eq!(&packet.bytes[12..18], b"\x00\x001106");
        assert_eq!(&packet.bytes[19..25], &[0, 0, 0, 0x0b, 0x0a, 0]);
        assert_eq!(
            packet
                .spans
                .iter()
                .find(|span| span.id == "clock")
                .unwrap()
                .offset,
            25
        );
        assert_eq!(&packet.bytes[33..35], &[0x36, 0x50]);
        assert_eq!(
            packet
                .spans
                .iter()
                .find(|span| span.id == "payload")
                .unwrap()
                .length,
            13904
        );
        assert_eq!(&packet.bytes[13939..], &[0, 0, 0xba, 0xbb, 0xbc]);
    }

    #[test]
    fn leading_padding_preserves_group_spans_and_truncation_rules() {
        let request = req(serde_json::json!([
            {"id":"project","name":"项目号","kind":"string","value":"PMA8T","size":6,"padSide":"start"},
            {"id":"group","name":"组","kind":"group","size":3,"pad":0,"padSide":"start","repeat":"2","children":[
                {"id":"byte","name":"字节","kind":"hex","value":"AA"}
            ]},
            {"id":"legacy","name":"原后补齐","kind":"string","value":"A","size":2,"pad":32},
            {"id":"truncated","name":"截断","kind":"hex","value":"01 02 03","size":2,"padSide":"start","truncate":true}
        ]));
        let packet = build(&request).unwrap();
        assert_eq!(
            packet.bytes,
            [0, b'P', b'M', b'A', b'8', b'T', 0, 0, 0xaa, 0, 0, 0xaa, b'A', 32, 1, 2]
        );
        assert_eq!(packet.spans[1].children[0].offset, 2);
        assert_eq!(packet.spans[1].unit_length, Some(3));
    }

    #[test]
    fn missing_header_preserves_actual_field_spans_for_diagnostics() {
        let mut request: BuildRequest =
            serde_json::from_str(include_str!("../../src/pma8t/template.json")).unwrap();
        request.fields.retain(|field| field.id != "head");
        let packet = build(&request).unwrap();
        assert_eq!(packet.spans[0].id, "type");
        assert_eq!(packet.spans[0].length, 3);
        let payload = packet
            .spans
            .iter()
            .find(|span| span.id == "payload")
            .unwrap();
        assert_eq!(payload.offset, 32);
        assert_eq!(payload.length, 13904);
        assert_eq!(packet.bytes.len(), 13941);
    }

    #[test]
    fn field_lengths_are_independent_of_invalid_siblings_and_checksum_references() {
        let request = req(serde_json::json!([
            {"id":"bad","name":"坏字段","kind":"hex","value":"GG"},
            {"id":"hex","name":"字节","kind":"hex","value":"AA BB CC"},
            {"id":"int","name":"整数","kind":"u32","value":"0"},
            {"id":"crc","name":"校验","kind":"crc16","range":["bad"]},
            {"id":"text","name":"文本","kind":"string","encoding":"utf-8","value":"中"},
            {"id":"repeat","name":"重复","kind":"hex","value":"AA","repeat":"3"},
            {"id":"off","name":"禁用","kind":"hex","value":"AA","enabled":false},
            {"id":"group","name":"组","kind":"group","children":[
                {"id":"child","name":"子项","kind":"u16","value":"1"}
            ]}
        ]));
        assert!(build(&request).is_err());
        let rows = field_lengths(&request);
        assert!(rows[0].error.is_some());
        assert_eq!(
            rows.iter().map(|row| row.length).collect::<Vec<_>>(),
            vec![
                None,
                Some(3),
                Some(4),
                Some(2),
                Some(3),
                Some(3),
                Some(0),
                Some(2),
                Some(2)
            ]
        );
    }

    #[test]
    fn train_number_uses_two_null_bytes_and_four_ascii_digits() {
        let mut request: BuildRequest =
            serde_json::from_str(include_str!("../../src/pma8t/template.json")).unwrap();
        for value in ["3", "0003"] {
            request.variables.insert("trainNumber".into(), value.into());
            let packet = build(&request).unwrap();
            assert_eq!(&packet.bytes[6..12], b"\0PMA8T");
            assert_eq!(&packet.bytes[12..18], &[0, 0, b'0', b'0', b'0', b'3']);
            assert_eq!(
                packet
                    .spans
                    .iter()
                    .find(|span| span.id == "clock")
                    .unwrap()
                    .offset,
                25
            );
        }
    }
}
