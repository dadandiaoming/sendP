use crate::packet::{self, Field};
use rand::Rng;
use rhai::{Dynamic, Engine, OptimizationLevel, Scope, AST};
use serde::{Deserialize, Serialize};
use std::{cell::RefCell, collections::HashMap};
use time::{OffsetDateTime, UtcOffset};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum Rule {
    Constant {
        value: String,
    },
    Random {
        min: String,
        max: String,
    },
    Function {
        code: String,
    },
    Timeline {
        repeat: bool,
        #[serde(default, rename = "intervalMs")]
        interval_ms: u64,
        stages: Vec<Stage>,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stage {
    pub duration_ms: u64,
    pub value: String,
    pub linear: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub id: String,
    pub name: String,
    pub field_id: String,
    pub kind: String,
    #[serde(default)]
    pub byte_offset: usize,
    #[serde(default)]
    pub bit: u8,
    #[serde(default)]
    pub endian: String,
    pub default_value: String,
    pub rule: Rule,
}
#[derive(Clone, Copy)]
pub struct Context {
    pub now: OffsetDateTime,
    pub index: u64,
    pub sequence: u64,
    pub elapsed_ms: u64,
    pub offset_minutes: i16,
}
thread_local! { static SCRIPTS: RefCell<HashMap<String, AST>> = RefCell::new(HashMap::new()); }
fn engine(now: OffsetDateTime) -> Engine {
    let mut engine = Engine::new();
    engine.set_optimization_level(OptimizationLevel::None);
    engine.set_max_operations(10_000).set_max_call_levels(16);
    engine.set_max_expr_depths(32, 16);
    engine.set_max_variables(128).set_max_functions(32);
    engine
        .set_max_string_size(8192)
        .set_max_array_size(256)
        .set_max_map_size(128);
    engine.disable_symbol("eval");
    engine.disable_symbol("import");
    engine.on_print(|_| {});
    engine.on_debug(|_, _, _| {});
    for (name, value) in [
        ("Year", i64::from(now.year())),
        ("Shortyear", i64::from(now.year().rem_euclid(100))),
        ("ShortYear", i64::from(now.year().rem_euclid(100))),
        ("Month", i64::from(u8::from(now.month()))),
        ("Day", i64::from(now.day())),
        ("Hour", i64::from(now.hour())),
        ("Minute", i64::from(now.minute())),
        ("Second", i64::from(now.second())),
        ("Millisecond", i64::from(now.millisecond())),
    ] {
        engine.register_fn(name, move || value);
    }
    engine.register_fn("sin", |x: f64| x.sin());
    engine.register_fn("cos", |x: f64| x.cos());
    engine
}
fn numeric_text(value: Dynamic, kind: &str) -> Result<String, String> {
    if value.is::<i64>() {
        return Ok(value.cast::<i64>().to_string());
    }
    if value.is::<bool>() {
        return Ok(if value.cast::<bool>() { "1" } else { "0" }.into());
    }
    if value.is::<f64>() {
        let n = value.clone().cast::<f64>();
        if n.is_finite() {
            if !kind.starts_with('f') && (n.fract() != 0.0 || n.abs() > 9_007_199_254_740_991.0) {
                return Err("整数信号的浮点结果须为安全范围内的整数".into());
            }
            return Ok(n.to_string());
        }
    }
    if value.is::<rhai::ImmutableString>() {
        return Ok(value.cast::<rhai::ImmutableString>().to_string());
    }
    Err("函数须返回有限数值、数值字符串或布尔值。".into())
}
// Interpolate integer endpoints in i128. A signed or unsigned 64-bit signal must
// not take a round trip through a JavaScript number or an f64.
fn timeline(
    target: &Target,
    stages: &[Stage],
    repeat: bool,
    interval_ms: u64,
    elapsed: u64,
) -> Result<String, String> {
    if !(1..=64).contains(&stages.len()) {
        return Err("场景需包含 1–64 个阶段".into());
    }
    let mut total = 0;
    for stage in stages {
        if !(10..=86_400_000).contains(&stage.duration_ms) || stage.value.len() > 128 {
            return Err("场景时长或信号值无效".into());
        }
        total += stage.duration_ms;
        if total > 86_400_000 {
            return Err("场景单轮时长不能超过 24 小时".into());
        }
        encode(&stage.value, &target.kind, &target.endian)?;
    }
    let mut t = if repeat { elapsed % total } else { elapsed };
    for (index, stage) in stages.iter().enumerate() {
        if t >= stage.duration_ms {
            t -= stage.duration_ms;
            continue;
        }
        // Hold the target for the last sample period. Otherwise the final
        // recovery value would be reached only after the scenario had stopped.
        let ramp = stage.duration_ms.saturating_sub(interval_ms);
        if index == 0 || !stage.linear || target.kind == "bool" || t >= ramp {
            return Ok(stage.value.clone());
        }
        let from = &stages[index - 1].value;
        if target.kind.starts_with('f') {
            let start = from.parse::<f64>().map_err(|_| "场景起点无效")?;
            let end = stage.value.parse::<f64>().map_err(|_| "场景终点无效")?;
            let f = t as f64 / ramp as f64;
            return Ok((start * (1.0 - f) + end * f).to_string());
        }
        let start = packet::integer(from)?;
        let end = packet::integer(&stage.value)?;
        return Ok((start + (end - start) * i128::from(t) / i128::from(ramp)).to_string());
    }
    Ok(stages.last().unwrap().value.clone())
}
fn evaluate(target: &Target, engine: Option<&Engine>, ctx: Context) -> Result<String, String> {
    match &target.rule {
        Rule::Constant { value } => Ok(value.clone()),
        Rule::Timeline {
            repeat,
            stages,
            interval_ms,
        } => timeline(target, stages, *repeat, *interval_ms, ctx.elapsed_ms),
        Rule::Random { min, max } => {
            if target.kind.starts_with('f') {
                let lo: f64 = min.parse().map_err(|_| "随机下限无效")?;
                let hi: f64 = max.parse().map_err(|_| "随机上限无效")?;
                if !lo.is_finite() || !hi.is_finite() || lo > hi {
                    return Err("随机上下限须有限且下限不大于上限".into());
                }
                encode(min, &target.kind, &target.endian)?;
                encode(max, &target.kind, &target.endian)?;
                let t = rand::thread_rng().gen::<f64>();
                Ok(if lo == hi {
                    lo
                } else {
                    (lo * (1.0 - t) + hi * t).clamp(lo, hi)
                }
                .to_string())
            } else {
                let lo = packet::integer(min)?;
                let hi = packet::integer(max)?;
                encode(&lo.to_string(), &target.kind, &target.endian)?;
                encode(&hi.to_string(), &target.kind, &target.endian)?;
                if lo > hi {
                    return Err("随机下限不能大于上限".into());
                }
                Ok(rand::thread_rng().gen_range(lo..=hi).to_string())
            }
        }
        Rule::Function { code } => {
            let engine = engine.ok_or("函数引擎未初始化")?;
            if code.is_empty() || code.len() > 8192 {
                return Err("函数代码须为 1–8192 字节".into());
            }
            let ast = SCRIPTS.with(|cache| {
                let mut cache = cache.borrow_mut();
                if let Some(ast) = cache.get(code) {
                    return Ok(ast.clone());
                }
                let ast = engine
                    .compile(code)
                    .map_err(|e| format!("函数语法错误：{e}"))?;
                if cache.len() >= 128 {
                    cache.clear();
                }
                cache.insert(code.clone(), ast.clone());
                Ok::<_, String>(ast)
            })?;
            let mut scope = Scope::new();
            scope.push_constant(
                "index",
                i64::try_from(ctx.index).map_err(|_| "帧序号超出函数整数范围")?,
            );
            scope.push_constant(
                "seq",
                i64::try_from(ctx.sequence).map_err(|_| "全局序号超出函数整数范围")?,
            );
            scope.push_constant(
                "elapsedMs",
                i64::try_from(ctx.elapsed_ms).map_err(|_| "运行时长超限")?,
            );
            scope.push_constant(
                "timestamp",
                (ctx.now.unix_timestamp_nanos() / 1_000_000) as i64,
            );
            let default = packet::integer(&target.default_value)
                .ok()
                .and_then(|n| i64::try_from(n).ok())
                .map(Dynamic::from_int)
                .unwrap_or_else(|| {
                    if target.kind.starts_with('f') {
                        target
                            .default_value
                            .parse::<f64>()
                            .map(Dynamic::from_float)
                            .unwrap_or_else(|_| Dynamic::from(target.default_value.clone()))
                    } else {
                        Dynamic::from(target.default_value.clone())
                    }
                });
            scope.push_constant("defaultValue", default);
            numeric_text(
                engine
                    .eval_ast_with_scope::<Dynamic>(&mut scope, &ast)
                    .map_err(|e| format!("函数执行失败：{e}"))?,
                &target.kind,
            )
        }
    }
}
pub(super) fn encode(value: &str, kind: &str, endian: &str) -> Result<Vec<u8>, String> {
    if kind == "bool" {
        let n = packet::integer(value)?;
        return if (0..=1).contains(&n) {
            Ok(vec![n as u8])
        } else {
            Err("布尔信号须为 0 或 1".into())
        };
    }
    let be = endian == "be";
    if kind == "f32" || kind == "f64" {
        let n: f64 = value.parse().map_err(|_| "函数结果不是数值")?;
        if !n.is_finite() || (kind == "f32" && !(n as f32).is_finite()) {
            return Err("浮点值溢出或非有限数".into());
        }
        return Ok(if kind == "f32" {
            if be {
                (n as f32).to_be_bytes().to_vec()
            } else {
                (n as f32).to_le_bytes().to_vec()
            }
        } else if be {
            n.to_be_bytes().to_vec()
        } else {
            n.to_le_bytes().to_vec()
        });
    }
    let width = match kind {
        "u8" | "i8" => 1,
        "u16" | "i16" => 2,
        "u32" | "i32" => 4,
        "u64" | "i64" => 8,
        _ => return Err("此信号不支持动态数值生成".into()),
    };
    let n = packet::integer(value).or_else(|_| -> Result<i128, String> {
        let n: f64 = value.parse().map_err(|_| "函数结果不是整数")?;
        if !n.is_finite() || n.fract() != 0.0 || n.abs() > 9_007_199_254_740_991.0 {
            return Err("整数信号函数结果须为精确整数".into());
        }
        Ok(n as i128)
    })?;
    packet::numeric(n, width, kind.starts_with('i'), endian)
}
fn find<'a>(fields: &'a mut [Field], id: &str) -> Option<&'a mut Field> {
    for field in fields {
        if field.id == id {
            return Some(field);
        }
        if let Some(found) = find(&mut field.children, id) {
            return Some(found);
        }
    }
    None
}
pub fn apply_json(
    signals: &mut serde_json::Map<String, serde_json::Value>,
    targets: &[Target],
    ctx: Context,
) -> Result<(), String> {
    if targets.is_empty() {
        return Ok(());
    }
    if targets.len() > 30000
        || targets
            .iter()
            .filter(|t| !matches!(t.rule, Rule::Constant { .. }))
            .count()
            > 128
    {
        return Err("每用例最多 128 个动态信号".into());
    }
    let offset = UtcOffset::from_whole_seconds(i32::from(ctx.offset_minutes) * 60)
        .map_err(|e| e.to_string())?;
    let local = ctx.now.checked_to_offset(offset).ok_or("时间偏移超限")?;
    let engine = targets
        .iter()
        .any(|t| matches!(t.rule, Rule::Function { .. }))
        .then(|| engine(local));
    for target in targets {
        let result = (|| {
            let value = evaluate(target, engine.as_ref(), ctx)?;
            if value.len() > 1024 {
                return Err("信号值长度不能超过 1024 字节".into());
            }
            if !matches!(target.rule, Rule::Constant { .. }) && target.kind != "string" {
                encode(&value, &target.kind, &target.endian)?;
            }
            *signals
                .get_mut(&target.id)
                .ok_or_else(|| "全量表中未找到该 VID".to_string())? = value.into();
            Ok(())
        })();
        result.map_err(|e: String| format!("信号「{}」({})：{e}", target.name, target.id))?;
    }
    Ok(())
}
pub fn apply(fields: &mut [Field], targets: &[Target], ctx: Context) -> Result<(), String> {
    if targets.len() > 30000
        || targets
            .iter()
            .filter(|t| !matches!(t.rule, Rule::Constant { .. }))
            .count()
            > 128
    {
        return Err("每用例最多 128 个动态信号".into());
    }
    let offset = UtcOffset::from_whole_seconds(i32::from(ctx.offset_minutes) * 60)
        .map_err(|e| e.to_string())?;
    let local = ctx.now.checked_to_offset(offset).ok_or("时间偏移超限")?;
    let engine = targets
        .iter()
        .any(|t| matches!(t.rule, Rule::Function { .. }))
        .then(|| engine(local));
    let mut bodies: HashMap<String, Vec<u8>> = HashMap::new();
    let mut assigned: HashMap<(String, usize), (u8, u8)> = HashMap::new();
    for target in targets {
        let result = (|| {
            let value = evaluate(target, engine.as_ref(), ctx)?;
            let encoded = encode(&value, &target.kind, &target.endian)?;
            let field = find(fields, &target.field_id).ok_or("生成信号对应字段已不存在")?;
            if field.kind == "hex" {
                if !bodies.contains_key(&field.id) {
                    bodies.insert(field.id.clone(), packet::parse_hex(&field.value)?);
                }
                let body = bodies.get_mut(&field.id).unwrap();
                if target
                    .byte_offset
                    .checked_add(encoded.len())
                    .map_or(true, |end| end > body.len())
                {
                    return Err("生成信号超出载荷范围".into());
                }
                if target.kind == "bool" && target.bit > 7 {
                    return Err("布尔位偏移须为 0–7".into());
                }
                for (i, byte) in encoded.iter().enumerate() {
                    let position = target.byte_offset + i;
                    let mask = if target.kind == "bool" {
                        1 << target.bit
                    } else {
                        255
                    };
                    let bits = if target.kind == "bool" {
                        byte << target.bit
                    } else {
                        *byte
                    };
                    let entry = assigned
                        .entry((field.id.clone(), position))
                        .or_insert((0, 0));
                    if ((entry.1 ^ bits) & entry.0 & mask) != 0 {
                        return Err("与其他已选信号的共享字节生成值冲突".into());
                    }
                    entry.1 = (entry.1 & !mask) | bits;
                    entry.0 |= mask;
                    body[position] = (body[position] & !mask) | bits;
                }
            } else {
                if field.kind != target.kind {
                    return Err("生成器类型与字段类型不一致".into());
                }
                field.value = value;
            }
            Ok(())
        })();
        result.map_err(|e: String| format!("信号「{}」({})：{e}", target.name, target.id))?;
    }
    for (id, body) in bodies {
        find(fields, &id).unwrap().value = packet::hex(&body);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn context(index: u64) -> Context {
        Context {
            now: OffsetDateTime::from_unix_timestamp(1796101822)
                .unwrap()
                .replace_millisecond(738)
                .unwrap(),
            index,
            sequence: 42,
            elapsed_ms: 500,
            offset_minutes: 480,
        }
    }
    fn field() -> Vec<Field> {
        serde_json::from_value(serde_json::json!([{"id":"payload","name":"载荷","kind":"hex","value":"A0 00 00 00 00 00 00 00"}])).unwrap()
    }
    fn target(kind: &str, code: &str) -> Target {
        Target {
            id: "vid-test".into(),
            name: "测试信号".into(),
            field_id: "payload".into(),
            kind: kind.into(),
            byte_offset: 1,
            bit: 0,
            endian: "be".into(),
            default_value: "10".into(),
            rule: Rule::Function { code: code.into() },
        }
    }
    #[test]
    fn scenario_boundaries_recovery_repeat_and_byte_sharing() {
        let mut signal = target("bool", "");
        signal.byte_offset = 0;
        signal.bit = 2;
        signal.rule = Rule::Timeline {
            repeat: true,
            interval_ms: 50,
            stages: ["0", "1", "0"]
                .map(|v| Stage {
                    value: v.into(),
                    duration_ms: 500,
                    linear: false,
                })
                .to_vec(),
        };
        for (elapsed_ms, expected) in [
            (0, "A0"),
            (499, "A0"),
            (500, "A4"),
            (999, "A4"),
            (1000, "A0"),
            (2000, "A4"),
        ] {
            let mut input = field();
            apply(
                &mut input,
                &[signal.clone()],
                Context {
                    elapsed_ms,
                    ..context(0)
                },
            )
            .unwrap();
            assert!(input[0].value.starts_with(expected), "t={elapsed_ms}");
        }
    }
    #[test]
    fn scenario_interpolation_is_exact_and_checks_future_values_before_sending() {
        let mut stages = ["18446744073709551615", "18446744073709551611"].map(|v| Stage {
            value: v.into(),
            duration_ms: 100,
            linear: true,
        });
        let signal = target("u64", "");
        assert_eq!(
            timeline(&signal, &stages, false, 20, 140).unwrap(),
            "18446744073709551613"
        );
        assert_eq!(
            timeline(&signal, &stages, false, 20, 180).unwrap(),
            "18446744073709551611"
        );
        stages[1].value = "-1".into();
        assert!(timeline(&signal, &stages, false, 20, 0).is_err());
        stages[0].value = "1.5".into();
        assert_eq!(
            timeline(&target("f32", ""), &stages, false, 20, 140).unwrap(),
            "0.25"
        );
        stages[1].duration_ms = 0;
        assert!(timeline(&target("f32", ""), &stages, false, 20, 0).is_err());
    }
    #[test]
    fn custom_functions_are_evaluated_per_frame_and_preserve_other_bits() {
        let mut signal = target(
            "bool",
            "fn choose(i) { if i % 2 == 0 { return false; } return true; } choose(index)",
        );
        signal.byte_offset = 0;
        signal.bit = 2;
        let mut first = field();
        apply(&mut first, &[signal.clone()], context(0)).unwrap();
        let mut second = field();
        apply(&mut second, &[signal], context(1)).unwrap();
        assert_eq!(packet::parse_hex(&first[0].value).unwrap()[0], 0xa0);
        assert_eq!(packet::parse_hex(&second[0].value).unwrap()[0], 0xa4);
        let signal = target("u16", "return defaultValue + index + seq + elapsedMs;");
        apply(&mut first, &[signal], context(3)).unwrap();
        assert_eq!(
            &packet::parse_hex(&first[0].value).unwrap()[1..3],
            &555u16.to_be_bytes()
        );
    }
    #[test]
    fn cached_scripts_use_the_same_frame_clock_and_current_offset() {
        let mut first = field();
        let mut ctx = context(0);
        let rule = target(
            "u32",
            "return Year()*1000000 + Month()*10000 + Day()*100 + Hour();",
        );
        apply(&mut first, &[rule], ctx).unwrap();
        assert_eq!(
            &packet::parse_hex(&first[0].value).unwrap()[1..5],
            &2026120113u32.to_be_bytes()
        );
        let rule = target("u16", "return Millisecond();");
        apply(&mut first, std::slice::from_ref(&rule), ctx).unwrap();
        assert_eq!(
            &packet::parse_hex(&first[0].value).unwrap()[1..3],
            &738u16.to_be_bytes()
        );
        ctx.now = ctx.now.replace_millisecond(125).unwrap();
        apply(&mut first, &[rule], ctx).unwrap();
        assert_eq!(
            &packet::parse_hex(&first[0].value).unwrap()[1..3],
            &125u16.to_be_bytes()
        );
    }
    #[test]
    fn random_values_respect_integer_and_float_ranges() {
        for _ in 0..30 {
            let mut fields = field();
            let mut rule = target("u16", "");
            rule.rule = Rule::Random {
                min: "7".into(),
                max: "9".into(),
            };
            apply(&mut fields, &[rule], context(0)).unwrap();
            let b = packet::parse_hex(&fields[0].value).unwrap();
            assert!((7..=9).contains(&u16::from_be_bytes([b[1], b[2]])));
            let mut rule = target("f32", "");
            rule.rule = Rule::Random {
                min: "-1.5".into(),
                max: "1.5".into(),
            };
            apply(&mut fields, &[rule], context(0)).unwrap();
            let b = packet::parse_hex(&fields[0].value).unwrap();
            assert!((-1.5..=1.5).contains(&f32::from_be_bytes(b[1..5].try_into().unwrap())));
        }
    }
    #[test]
    fn script_errors_limits_types_and_bounds_are_reported_with_signal_name() {
        for code in [
            "return ;",
            "return 256;",
            "return 1.5;",
            "return 0.0/0.0;",
            "loop {}",
            "fn f() { f() } f()",
            "import \"anything\";",
            "eval(\"42\")",
            "return [];",
            "return unknown;",
        ] {
            let error = apply(&mut field(), &[target("u8", code)], context(0)).unwrap_err();
            assert!(error.contains("测试信号"), "{error}");
        }
        let mut negative = target("u8", "");
        negative.rule = Rule::Random {
            min: "-1".into(),
            max: "1".into(),
        };
        assert!(apply(&mut field(), &[negative], context(0)).is_err());
        let mut reversed = target("i16", "");
        reversed.rule = Rule::Random {
            min: "9".into(),
            max: "1".into(),
        };
        assert!(apply(&mut field(), &[reversed], context(0)).is_err());
    }
    #[test]
    fn shared_byte_conflicts_and_invalid_offsets_are_rejected() {
        let mut constant = target("u8", "");
        constant.byte_offset = 0;
        constant.rule = Rule::Constant { value: "0".into() };
        let mut bit = target("bool", "return 1;");
        bit.byte_offset = 0;
        bit.bit = 3;
        assert!(apply(&mut field(), &[constant, bit], context(0))
            .unwrap_err()
            .contains("冲突"));
        let mut out = target("u16", "return 1;");
        out.byte_offset = 8;
        assert!(apply(&mut field(), &[out], context(0))
            .unwrap_err()
            .contains("范围"));
        assert!(apply(&mut field(), &vec![target("u8", "1"); 129], context(0)).is_err());
    }
    #[test]
    fn integer64_values_do_not_pass_through_float_rounding() {
        let mut fields = field();
        fields[0].value = "00 00 00 00 00 00 00 00 00".into();
        let mut rule = target("u64", "return defaultValue;");
        rule.default_value = u64::MAX.to_string();
        apply(&mut fields, &[rule], context(0)).unwrap();
        assert_eq!(
            &packet::parse_hex(&fields[0].value).unwrap()[1..9],
            &u64::MAX.to_be_bytes()
        );
        assert!(apply(
            &mut fields,
            &[target("u64", "return 9007199254740992.0;")],
            context(0)
        )
        .is_err());
    }
}
