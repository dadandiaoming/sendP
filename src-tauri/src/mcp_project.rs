use crate::{
    mcp_case::new_id,
    mcp_validate::{catalog_for_project, object, project_index, string_arg, validate_case},
    packet,
};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
type Args = Map<String, Value>;
type ResultValue = Result<Value, String>;

pub fn definitions() -> Vec<Value> {
    let project = json!({"type":"string","description":"项目 ID 或唯一名称"});
    let name = json!({"type":"string","minLength":1});
    let port = json!({"type":"integer","minimum":1,"maximum":65535});
    let mut tools = Vec::new();
    for (tool,description,props,required) in [
 ("create_project","创建独立空项目，返回项目 ID。",json!({"name":name,"description":{"type":"string"},"trainNumbers":{"type":"array","items":{"type":"string","pattern":"^[0-9]{1,4}$"}}}),vec!["name"]),
 ("configure_connection","新增项目通信地址，传 connectionId 则修改本项目地址。TCP 服务端填写 localPort。密码请在桌面端设置。",json!({"project":project,"connectionId":{"type":"string"},"name":name,"protocol":{"enum":["udp","tcp-client","tcp-server","websocket","kafka"]},"host":{"type":"string"},"port":port,"localHost":{"type":"string"},"localPort":{"type":"integer","minimum":0,"maximum":65535},"timeoutMs":{"type":"integer","minimum":100,"maximum":120000},"websocketUrl":{"type":"string"},"kafkaBrokers":{"type":"string"},"kafkaTopic":{"type":"string"},"kafkaProjectId":{"type":"string"},"transmitFormat":{"enum":["raw","base64-line"]}}),vec!["project"]),
 ("get_packet","读取项目动态报文结构、字段 ID 和变量。",json!({"project":project}),vec!["project"]),
 ("configure_packet","配置手动动态报文。fields 整体替换，保留原字段 ID 以保留信号。variables 为字符串默认值，字段值可用 ${变量名}。仅配置，不发送。",json!({"project":project,"variables":{"type":"object","additionalProperties":{"type":"string"}},"fields":{"type":"array","minItems":1,"maxItems":512,"items":{"type":"object","required":["name","kind"],"properties":{"id":{"type":"string"},"name":name,"kind":{"enum":["hex","string","u8","u16","u32","u64","i8","i16","i32","i64","f32","f64","datetime8","length","sum8","xor8","crc16","crc32","group"]},"value":{"type":"string"},"endian":{"enum":["le","be"]},"repeat":{"type":"string"},"children":{"type":"array"},"range":{"type":"array","items":{"type":"string"}}}}}}),vec!["project","fields"])
 ]{
 tools.push(json!({"name":tool,"description":description,"inputSchema":{"type":"object","properties":props,"required":required,"additionalProperties":false}}));
 }
    tools
}

fn required(a: &Args, key: &str) -> Result<String, String> {
    let s = string_arg(a, key)?;
    if s.trim().is_empty() {
        return Err(format!("{key} 不能为空"));
    }
    Ok(s.trim().to_owned())
}
fn append(ws: &mut Value, key: &str, item: Value) -> Result<(), String> {
    let list = ws[key].as_array_mut().ok_or(format!("无效列表 {key}"))?;
    if list.len() >= 100 {
        return Err(format!("{key} 数量达到上限"));
    }
    list.push(item);
    Ok(())
}
fn template_index(ws: &Value, i: usize) -> Result<usize, String> {
    let id = &ws["projects"][i]["templateId"];
    ws["templates"]
        .as_array()
        .and_then(|v| v.iter().position(|x| x["id"] == *id))
        .ok_or("找不到项目模板".into())
}
pub fn get_packet(ws: &Value, a: &Args) -> ResultValue {
    let i = project_index(ws, &required(a, "project")?)?;
    let t = &ws["templates"][template_index(ws, i)?];
    Ok(
        json!({"templateId":t["id"],"fields":t["fields"],"variables":t["variables"],"mode":t["mode"]}),
    )
}
fn connection(ws: &mut Value, i: usize, a: &Args) -> ResultValue {
    let mut c = json!({"id":new_id(),"host":"127.0.0.1","port":9000,"localHost":"0.0.0.0","localPort":0,"timeoutMs":5000,"reconnect":false,"keepAlive":true,"framing":{"mode":"raw","delimiter":"0D 0A","fixed":16,"offset":0,"width":2,"endian":"le","adjustment":2},"replies":[]});
    let mut index = None;
    if let Some(id) = a.get("connectionId") {
        if !id.is_string()
            || !ws["projects"][i]["connectionIds"]
                .as_array()
                .is_some_and(|ids| ids.contains(id))
            || ws["projects"]
                .as_array()
                .unwrap()
                .iter()
                .enumerate()
                .any(|(j, p)| {
                    j != i
                        && p["connectionIds"]
                            .as_array()
                            .is_some_and(|ids| ids.contains(id))
                })
        {
            return Err("请指定项目独占的地址 ID".into());
        }
        let j = ws["connections"]
            .as_array()
            .and_then(|v| v.iter().position(|x| x["id"] == *id))
            .ok_or("地址不存在")?;
        c = ws["connections"][j].clone();
        index = Some(j);
    }
    for (k, v) in a {
        match k.as_str() {
            "project" | "connectionId" => continue,
            "name" | "host" | "localHost" | "protocol" | "websocketUrl" | "kafkaBrokers"
            | "kafkaTopic" | "kafkaProjectId" | "transmitFormat" => {
                c[k] = json!(required(a, k)?);
            }
            "port" | "localPort" | "timeoutMs" => {
                let n = v.as_u64().ok_or("端口或超时必须为整数")?;
                if !(match k.as_str() {
                    "timeoutMs" => 100..=120000,
                    "port" => 1..=65535,
                    _ => 0..=65535,
                })
                .contains(&n)
                {
                    return Err(format!("{k} 超出范围"));
                }
                c[k] = v.clone();
            }
            _ => return Err(format!("不支持的地址属性 {k}")),
        }
    }
    required(object(&c)?, "name")?;
    if !matches!(
        c["transmitFormat"].as_str(),
        None | Some("raw" | "base64-line")
    ) {
        return Err("无效封装".into());
    }
    match c["protocol"].as_str() {
        Some("tcp-client" | "udp") => {
            if index.is_none() && (!a.contains_key("host") || !a.contains_key("port")) {
                return Err("缺少 host 或 port".into());
            }
        }
        Some("tcp-server") if c["localPort"].as_u64().unwrap_or(0) > 0 => {}
        Some("websocket") => {
            let u = tauri::Url::parse(&required(object(&c)?, "websocketUrl")?)
                .map_err(|_| "无效 WebSocket URL")?;
            if !matches!(u.scheme(), "ws" | "wss")
                || u.host().is_none()
                || !u.username().is_empty()
                || u.password().is_some()
            {
                return Err("请填写无凭据的 ws/wss 地址".into());
            }
        }
        Some("kafka") => {
            required(object(&c)?, "kafkaBrokers")?;
            required(object(&c)?, "kafkaTopic")?;
        }
        _ => return Err("请核对协议和监听端口".into()),
    }
    if let Some(j) = index {
        ws["connections"][j] = c.clone()
    } else {
        append(ws, "connections", c.clone())?;
        ws["projects"][i]["connectionIds"]
            .as_array_mut()
            .ok_or("项目地址列表无效")?
            .push(c["id"].clone());
    }
    Ok(json!({"connectionId":c["id"],"name":c["name"],"protocol":c["protocol"]}))
}

fn normalize(
    fields: &mut [packet::Field],
    ids: &mut HashSet<String>,
    depth: usize,
) -> Result<(), String> {
    if fields.len() > 512 || depth > 16 && !fields.is_empty() {
        return Err("字段数量或层级超限".into());
    }
    for f in fields {
        if f.id.is_empty() {
            f.id = new_id()
        }
        if !ids.insert(f.id.clone())
            || f.name.trim().is_empty()
            || !matches!(
                f.kind.as_str(),
                "hex"
                    | "string"
                    | "u8"
                    | "u16"
                    | "u32"
                    | "u64"
                    | "i8"
                    | "i16"
                    | "i32"
                    | "i64"
                    | "f32"
                    | "f64"
                    | "datetime8"
                    | "length"
                    | "sum8"
                    | "xor8"
                    | "crc16"
                    | "crc32"
                    | "group"
            )
            || !matches!(f.endian.as_str(), "le" | "be")
        {
            return Err(format!("字段无效或重复：{}", f.name));
        }
        if f.encoding.is_empty() {
            f.encoding = "utf-8".into()
        }
        normalize(&mut f.children, ids, depth + 1)?;
    }
    Ok(())
}
fn packet_config(ws: &mut Value, i: usize, a: &Args) -> ResultValue {
    let j = template_index(ws, i)?;
    let t = &ws["templates"][j];
    if t.get("signalTable").is_some()
        || t.get("profile").is_some()
        || t["mode"] == "excel"
        || ws["projects"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|p| p["templateId"] == t["id"])
            .count()
            != 1
    {
        return Err("仅允许修改项目独占的手动报文".into());
    }
    let mut fields = a["fields"].clone();
    fn add_ids(v: &mut Value) {
        if let Some(arr) = v.as_array_mut() {
            for f in arr.iter_mut().filter(|x| x.is_object()) {
                f.as_object_mut()
                    .unwrap()
                    .entry("id")
                    .or_insert_with(|| json!(new_id()));
                if let Some(children) = f.get_mut("children") {
                    add_ids(children)
                }
            }
        }
    }
    add_ids(&mut fields);
    let vars = a.get("variables").unwrap_or(&t["variables"]);
    let mut req: packet::BuildRequest =
        serde_json::from_value(json!({"fields":fields,"variables":vars}))
            .map_err(|e| e.to_string())?;
    normalize(&mut req.fields, &mut HashSet::new(), 0)?;
    if !req.fields.iter().any(|f| f.enabled) {
        return Err("至少启用一个字段".into());
    }
    let packet = packet::build(&req)?;
    ws["templates"][j]["fields"] = json!(req.fields);
    ws["templates"][j]["variables"] = json!(req.variables);
    let project = &ws["projects"][i];
    let catalog = catalog_for_project(ws, project)?;
    for case in project["cases"].as_array().ok_or("用例列表无效")? {
        validate_case(ws, project, case, &catalog)?;
    }
    Ok(
        json!({"templateId":project["templateId"],"fields":req.fields,"byteLength":packet.bytes.len()}),
    )
}

pub fn apply(ws: &mut Value, tool: &str, a: &Args) -> ResultValue {
    if tool == "create_project" {
        let name = required(a, "name")?;
        if ws.get("projects").is_none() {
            ws["projects"] = json!([])
        }
        if ws["projects"]
            .as_array()
            .ok_or("项目列表无效")?
            .iter()
            .any(|p| p["name"] == name)
        {
            return Err("项目名称已存在".into());
        }
        let mut p = json!({"id":new_id(),"name":name,"description":a.get("description").map(|_|string_arg(a,"description")).transpose()?.unwrap_or_default(),"templateId":new_id(),"connectionIds":[],"cases":[],"configured":false});
        if let Some(numbers) = a.get("trainNumbers") {
            let trains = numbers.as_array().ok_or("请提供车号数组")?;
            if trains.len() > 1000
                || trains.iter().any(|x| {
                    !x.as_str().is_some_and(|s| {
                        (1..=4).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
                    })
                })
            {
                return Err("车号应为 1–4 位数字".into());
            }
            p["trainNumbers"] = numbers.clone();
        }
        append(
            ws,
            "templates",
            json!({"id":p["templateId"],"name":format!("{name} · 报文构造"),"description":"","fields":[],"variables":{},"mode":"manual"}),
        )?;
        append(ws, "projects", p.clone())?;
        return Ok(p);
    }
    let i = project_index(ws, &required(a, "project")?)?;
    let result = match tool {
        "configure_connection" => connection(ws, i, a)?,
        "configure_packet" => packet_config(ws, i, a)?,
        _ => return Err("未知项目工具".into()),
    };
    ws["projects"][i]["configured"] = json!(false);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn run(ws: &mut Value, name: &str, a: Value) -> ResultValue {
        apply(ws, name, object(&a)?)
    }
    #[test]
    fn project_to_signal_case() {
        let mut ws = json!({"projects":[],"templates":[],"connections":[]});
        run(
            &mut ws,
            "create_project",
            json!({"name":"Demo","trainNumbers":["0001","0002"]}),
        )
        .unwrap();
        let c = run(
            &mut ws,
            "configure_connection",
            json!({"project":"Demo","name":"UDP","protocol":"udp","host":"127.0.0.1","port":9001}),
        )
        .unwrap();
        run(
            &mut ws,
            "configure_connection",
            json!({"project":"Demo","connectionId":c["connectionId"],"port":9010}),
        )
        .unwrap();
        assert_eq!(ws["connections"][0]["port"], 9010);
        assert_eq!(ws["connections"].as_array().unwrap().len(), 1);
        let args = json!({"project":"Demo","fields":[{"name":"Header","kind":"hex","value":"AA BB"},{"id":"speed","name":"Speed","kind":"u16","value":"${speed}"},{"name":"Counter","kind":"u8","value":"${seq}"}],"variables":{"speed":"12"}});
        let result = run(&mut ws, "configure_packet", args.clone()).unwrap();
        assert_eq!(result["byteLength"], 5);
        assert!(result["fields"][0]["id"].is_string());
        let lookup = json!({"project":"Demo","vids":["speed","speed","missing"],"limit":1});
        let matches = crate::mcp_case::list_case_signals(&ws, object(&lookup).unwrap()).unwrap();
        assert_eq!(matches["total"], 1);
        assert_eq!(matches["missingVids"], json!(["missing"]));
        assert_eq!(matches["signals"][0]["key"], "field:speed");
        let filter = json!({"project":"Demo","kind":"u16"});
        let signals = crate::mcp_case::list_case_signals(&ws, object(&filter).unwrap()).unwrap();
        assert_eq!(signals["total"], 1);
        let case = json!({"project":"Demo","name":"Run","intervalMs":250,"count":20,"connectionIds":[c["connectionId"]],"signals":{"field:speed":42}});
        crate::mcp_case::create_case(&mut ws, object(&case).unwrap()).unwrap();
        assert_eq!(
            ws["projects"][0]["cases"][0]["signals"]["field:speed"],
            "42"
        );
        let saved = &ws["projects"][0]["cases"][0];
        assert_eq!(saved["intervalMs"], 250);
        assert_eq!(saved["count"], 20);
        assert_eq!(saved["connectionId"], c["connectionId"]);
        let patch = json!({"project":"Demo","case":"Run","signals":{"field:speed":67}});
        crate::mcp_case::set_case_signals(&mut ws, object(&patch).unwrap()).unwrap();
        assert_eq!(
            ws["projects"][0]["cases"][0]["signals"]["field:speed"],
            "67"
        );
        let invalid = json!({"project":"Demo","name":"Invalid","signals":{"field:missing":"1"}});
        assert!(crate::mcp_case::create_case(&mut ws, object(&invalid).unwrap()).is_err());
        assert_eq!(ws["projects"][0]["cases"].as_array().unwrap().len(), 1);
        assert!(run(
            &mut ws,
            "configure_connection",
            json!({"project":"Demo","port":99999})
        )
        .is_err());
        assert!(run(
            &mut ws,
            "configure_packet",
            json!({"project":"Demo","fields":[{"name":"Raw","kind":"hex","value":"ZZ"}]})
        )
        .is_err());
    }
    #[test]
    fn tools_are_discoverable() {
        let defs = crate::mcp::tool_definitions();
        for name in crate::mcp::tool_names() {
            assert_eq!(
                defs.iter().filter(|d| d["name"] == name).count(),
                1,
                "{name}"
            );
        }
    }
}
