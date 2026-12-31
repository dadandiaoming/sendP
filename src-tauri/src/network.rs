use crate::kafka_sender::{KafkaSender, SecurityProtocol};
use crate::{
    framing::Framing,
    packet::{self, BuildRequest, MAX_PACKET},
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::{stream::SplitSink, SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio_tungstenite::{
    tungstenite::{protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};
const MAX_WIRE_PACKET: usize = MAX_PACKET.div_ceil(3) * 4 + 1;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TransmitFormat {
    #[default]
    Raw,
    Base64Line,
}
fn transport_bytes(bytes: &[u8], format: TransmitFormat) -> Vec<u8> {
    match format {
        TransmitFormat::Raw => bytes.to_vec(),
        TransmitFormat::Base64Line => {
            let mut encoded = STANDARD.encode(bytes).into_bytes();
            encoded.push(b'\n');
            encoded
        }
    }
}
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{tcp::OwnedWriteHalf, TcpListener, TcpSocket, TcpStream, UdpSocket},
    sync::{Mutex, RwLock},
};
use tokio_util::sync::CancellationToken;
type WsWriter = SplitSink<WebSocketStream<MaybeTlsStream<TcpStream>>, Message>;
type Writers = RwLock<HashMap<String, Arc<Mutex<OwnedWriteHalf>>>>;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyRule {
    pub contains: String,
    pub reply: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    pub id: String,
    pub name: String,
    pub protocol: String,
    pub host: String,
    #[serde(default)]
    pub websocket_url: String,
    #[serde(default)]
    pub kafka_brokers: String,
    #[serde(default)]
    pub kafka_topic: String,
    #[serde(default)]
    pub kafka_security_protocol: SecurityProtocol,
    #[serde(default)]
    pub kafka_username: String,
    #[serde(default, skip_serializing)]
    pub kafka_password: String,
    pub port: u16,
    pub local_host: String,
    pub local_port: u16,
    pub timeout_ms: u64,
    pub reconnect: bool,
    pub keep_alive: bool,
    #[serde(default)]
    pub transmit_format: TransmitFormat,
    pub framing: Framing,
    #[serde(default)]
    pub replies: Vec<ReplyRule>,
}
pub struct Session {
    config: ConnectionConfig,
    cancel: CancellationToken,
    done: CancellationToken,
    writers: Writers,
    udp: RwLock<Option<Arc<UdpSocket>>>,
    websocket: Mutex<Option<WsWriter>>,
    kafka: std::sync::Mutex<Option<KafkaSender>>,
    tx: AtomicU64,
    rx: AtomicU64,
    tx_bytes: AtomicU64,
    rx_bytes: AtomicU64,
    job_elapsed_ms: AtomicU64,
    stop_at: Option<u64>,
}
impl Session {
    fn expired(&self) -> bool {
        self.stop_at.is_some_and(|end| now_ms() >= end)
    }
}
#[derive(Default)]
pub struct Network {
    pub sessions: RwLock<HashMap<String, Arc<Session>>>,
    pub jobs: Mutex<HashMap<String, CancellationToken>>,
    pub sequence: AtomicU64,
    alarm: std::sync::Mutex<Option<CancellationToken>>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Event {
    connection_id: String,
    kind: String,
    peer: String,
    message: String,
    bytes: Vec<u8>,
    timestamp: u64,
    tx: u64,
    rx: u64,
    tx_bytes: u64,
    rx_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    spans: Option<Vec<packet::Span>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    packet_bytes: Option<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    elapsed_ms: Option<u64>,
}
#[derive(Clone)]
enum EventSink {
    Native(AppHandle),
    #[cfg(test)]
    Test(tokio::sync::mpsc::UnboundedSender<Event>),
}
impl EventSink {
    fn send(&self, event: Event) {
        match self {
            Self::Native(app) => {
                if event.kind == "tx" {
                    app.state::<crate::history_log::Recorder>().record(
                        event.timestamp,
                        &event.connection_id,
                        &event.peer,
                        &event.bytes,
                    );
                }
                let _ = app.emit("network-event", event);
            }
            #[cfg(test)]
            Self::Test(sender) => {
                let _ = sender.send(event);
            }
        }
    }
}
fn emit(app: &EventSink, s: &Session, kind: &str, peer: &str, message: &str, bytes: Vec<u8>) {
    emit_with_spans(app, s, kind, peer, message, bytes, None);
}
fn emit_with_spans(
    app: &EventSink,
    s: &Session,
    kind: &str,
    peer: &str,
    message: &str,
    bytes: Vec<u8>,
    packet: Option<(&[u8], &[packet::Span])>,
) {
    if kind == "tx" {
        s.tx.fetch_add(1, Ordering::Relaxed);
        s.tx_bytes.fetch_add(bytes.len() as u64, Ordering::Relaxed);
    }
    if kind == "rx" {
        s.rx.fetch_add(1, Ordering::Relaxed);
        s.rx_bytes.fetch_add(bytes.len() as u64, Ordering::Relaxed);
    }
    app.send(Event {
        connection_id: s.config.id.clone(),
        kind: kind.into(),
        peer: peer.into(),
        message: message.into(),
        packet_bytes: packet
            .and_then(|(original, _)| (original != bytes).then(|| original.to_vec())),
        bytes,
        timestamp: now_ms(),
        elapsed_ms: packet.map(|_| s.job_elapsed_ms.load(Ordering::Relaxed)),
        tx: s.tx.load(Ordering::Relaxed),
        rx: s.rx.load(Ordering::Relaxed),
        tx_bytes: s.tx_bytes.load(Ordering::Relaxed),
        rx_bytes: s.rx_bytes.load(Ordering::Relaxed),
        spans: packet.map(|(_, spans)| spans.to_vec()),
    });
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// A wall-clock deadline should still work after a sleep/resume or clock correction.
async fn until_wall_time(deadline: Option<u64>) {
    let Some(at) = deadline else {
        return std::future::pending().await;
    };
    loop {
        let remaining = at.saturating_sub(now_ms());
        if remaining == 0 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(remaining.min(1000))).await;
    }
}

// One wake-up for all pending cases. Only the active UI session owns the plans.
#[tauri::command]
pub fn set_schedule_alarm(
    app: AppHandle,
    network: tauri::State<'_, Arc<Network>>,
    at: Option<u64>,
) {
    let mut alarm = network.alarm.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(previous) = alarm.take() {
        previous.cancel();
    }
    if let Some(at) = at {
        let cancel = CancellationToken::new();
        *alarm = Some(cancel.clone());
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                _ = cancel.cancelled() => {},
                _ = until_wall_time(Some(at)) => { let _ = app.emit("schedule-alarm", at); }
            }
        });
    }
}

// Cancellation and the optional scheduled end also apply while waiting for
// staggered startup, DNS, a TCP client or reconnect, not just between writes.
async fn run_in_window<F>(
    cancel: &CancellationToken,
    not_before: Option<u64>,
    stop_at: Option<u64>,
    connection: F,
) -> Result<bool, String>
where
    F: std::future::Future<Output = Result<(), String>>,
{
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Ok(false),
        _ = until_wall_time(stop_at) => Ok(true),
        result = async {
            if not_before.is_some() { until_wall_time(not_before).await; }
            if stop_at.is_some_and(|end| end <= now_ms()) { return Ok(true); }
            connection.await.map(|()| false)
        } => result,
    }
}
async fn session(network: &Network, id: &str) -> Result<Arc<Session>, String> {
    network
        .sessions
        .read()
        .await
        .get(id)
        .cloned()
        .ok_or("连接不存在".into())
}
async fn write(app: &EventSink, s: &Session, bytes: &[u8], peer: &str) -> Result<(), String> {
    write_with_spans(app, s, bytes, peer, None, None).await
}
async fn write_with_spans(
    app: &EventSink,
    s: &Session,
    bytes: &[u8],
    peer: &str,
    spans: Option<&[packet::Span]>,
    kafka_partition: Option<i32>,
) -> Result<(), String> {
    if bytes.is_empty() || bytes.len() > MAX_PACKET {
        return Err("发送内容须为 1 字节至 1 MiB".into());
    }
    let wire = transport_bytes(bytes, s.config.transmit_format);
    write_wire(
        app,
        s,
        &wire,
        peer,
        spans.map(|spans| (bytes, spans)),
        kafka_partition,
    )
    .await
}
// Replay already contains the exact on-wire bytes. Never wrap it in Base64 again.
async fn write_wire(
    app: &EventSink,
    s: &Session,
    bytes: &[u8],
    peer: &str,
    packet: Option<(&[u8], &[packet::Span])>,
    kafka_partition: Option<i32>,
) -> Result<(), String> {
    if bytes.is_empty() || bytes.len() > MAX_WIRE_PACKET {
        return Err("网络报文超过编码后长度上限".into());
    }
    // A resumed send task can wake up before the connection's wall-clock timer.
    if s.cancel.is_cancelled() || s.expired() {
        return Err("连接已关闭".into());
    }
    if s.config.protocol == "kafka" {
        if bytes.len() > MAX_PACKET {
            return Err("Kafka JSON 消息超过 1 MiB".into());
        }
        serde_json::from_slice::<serde_json::Value>(bytes)
            .map_err(|e| format!("Kafka JSON 无效：{e}"))?;
        let producer = s
            .kafka
            .lock()
            .map_err(|_| "Kafka 连接无效")?
            .clone()
            .ok_or("Kafka 连接未就绪")?;
        let sending = tokio::time::timeout(
            Duration::from_millis(s.config.timeout_ms),
            producer.send(s.config.kafka_topic.clone(), bytes.to_vec(), kafka_partition),
        );
        tokio::select! {
            _ = s.cancel.cancelled() => return Err("连接已关闭".into()),
            r = sending => r.map_err(|_|"Kafka 确认超时，投递结果未知".to_string())??,
        }
        emit_with_spans(
            app,
            s,
            "tx",
            &s.config.kafka_topic,
            "Kafka JSON 已确认",
            bytes.to_vec(),
            packet,
        );
        return Ok(());
    }
    if s.config.protocol == "websocket" {
        if bytes.len() > MAX_PACKET {
            return Err("WebSocket 消息超过 1 MiB".into());
        }
        let text = std::str::from_utf8(bytes).map_err(|_| "WebSocket JSON 消息必须为 UTF-8")?;
        serde_json::from_str::<serde_json::Value>(text).map_err(|e| format!("JSON 无效：{e}"))?;
        let sending = async {
            let mut writer = s.websocket.lock().await;
            writer
                .as_mut()
                .ok_or_else(|| "WebSocket 未连接".to_string())?
                .send(Message::Text(text.to_owned().into()))
                .await
                .map_err(|e| e.to_string())
        };
        let result = tokio::select! { _ = s.cancel.cancelled() => return Err("连接已关闭".into()), r = tokio::time::timeout(Duration::from_millis(s.config.timeout_ms), sending) => r };
        if let Err(error) = result
            .map_err(|_| "WebSocket 发送超时".to_string())
            .and_then(|r| r)
        {
            s.cancel.cancel();
            return Err(error);
        }
        emit_with_spans(
            app,
            s,
            "tx",
            &s.config.websocket_url,
            "WebSocket JSON 文本消息",
            bytes.to_vec(),
            packet,
        );
        return Ok(());
    }
    if s.config.protocol == "udp" {
        if bytes.len() > 65507 {
            return Err("UDP 数据报超过 65507 字节".into());
        }
        let socket = s.udp.read().await.clone().ok_or("UDP 未就绪")?;
        let target = if peer.is_empty() {
            format!("{}:{}", bracket(&s.config.host), s.config.port)
        } else {
            peer.into()
        };
        tokio::select! {_=s.cancel.cancelled()=>return Err("连接已关闭".into()),r=socket.send_to(bytes,&target)=>{r.map_err(|e|e.to_string())?;}}
        emit_with_spans(app, s, "tx", &target, "UDP 数据报", bytes.to_vec(), packet);
        return Ok(());
    }
    let writers: Vec<_> = s
        .writers
        .read()
        .await
        .iter()
        .filter(|(p, _)| peer.is_empty() || peer == p.as_str())
        .map(|(p, w)| (p.clone(), w.clone()))
        .collect();
    if writers.is_empty() {
        return Err("没有可发送的 TCP 客户端".into());
    }
    for (p, w) in writers {
        let result = tokio::select! {_=s.cancel.cancelled()=>return Err("连接已关闭".into()),r=tokio::time::timeout(Duration::from_millis(s.config.timeout_ms),async{w.lock().await.write_all(bytes).await})=>r};
        result.map_err(|_| "发送超时")?.map_err(|e| e.to_string())?;
        emit_with_spans(app, s, "tx", &p, "TCP 写入成功", bytes.to_vec(), packet);
    }
    Ok(())
}
fn bracket(host: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.into()
    }
}
async fn receive(app: &EventSink, s: &Session, peer: &str, bytes: Vec<u8>) {
    emit(
        app,
        s,
        "rx",
        peer,
        if s.config.protocol == "websocket" {
            "WebSocket 消息"
        } else if s.config.protocol == "udp" {
            "UDP 数据报"
        } else if s.config.framing.mode == "raw" {
            "TCP 数据块"
        } else {
            "TCP 完整帧"
        },
        bytes.clone(),
    );
    if s.config.protocol == "websocket" {
        return;
    }
    for rule in &s.config.replies {
        if let (Ok(pattern), Ok(reply)) = (
            packet::parse_hex(&rule.contains),
            packet::parse_hex(&rule.reply),
        ) {
            if !pattern.is_empty() && bytes.windows(pattern.len()).any(|w| w == pattern) {
                if let Err(e) = write(app, s, &reply, peer).await {
                    emit(app, s, "error", peer, &e, vec![]);
                }
            }
        }
    }
}
async fn tcp_peer(app: EventSink, s: Arc<Session>, stream: TcpStream) -> Result<(), String> {
    stream.set_nodelay(true).map_err(|e| e.to_string())?;
    if s.config.keep_alive {
        socket2::SockRef::from(&stream)
            .set_tcp_keepalive(&socket2::TcpKeepalive::new().with_time(Duration::from_secs(30)))
            .map_err(|e| e.to_string())?;
    }
    let peer = stream.peer_addr().map_err(|e| e.to_string())?.to_string();
    let (mut reader, writer) = stream.into_split();
    s.writers
        .write()
        .await
        .insert(peer.clone(), Arc::new(Mutex::new(writer)));
    if s.config.protocol == "tcp-client" {
        emit(&app, &s, "connected", "", "TCP 已连接", vec![]);
    }
    emit(&app, &s, "peer-open", &peer, "客户端已连接", vec![]);
    let mut buffer = vec![];
    let mut block = vec![0; 65536];
    let result = loop {
        let read =
            tokio::select! {_=s.cancel.cancelled()=>break Ok(()),r=reader.read(&mut block)=>r};
        match read {
            Ok(0) => {
                if !buffer.is_empty() {
                    emit(
                        &app,
                        &s,
                        "error",
                        &peer,
                        &format!("连接结束，丢弃 {} 字节未完整帧", buffer.len()),
                        vec![],
                    );
                }
                break Ok(());
            }
            Ok(n) => {
                buffer.extend_from_slice(&block[..n]);
                match s.config.framing.extract(&mut buffer) {
                    Ok(frames) => {
                        for f in frames {
                            receive(&app, &s, &peer, f).await;
                        }
                    }
                    Err(e) => break Err(e),
                }
            }
            Err(e) => break Err(e.to_string()),
        }
    };
    s.writers.write().await.remove(&peer);
    emit(&app, &s, "peer-close", &peer, "客户端已断开", vec![]);
    result
}

fn validate_kafka_topic(topic: &str) -> Result<(), String> {
    if topic.is_empty()
        || topic.len() > 249
        || matches!(topic, "." | "..")
        || !topic
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err("Kafka Topic 须为 1–249 位字母、数字、.、_ 或 -，且不能为 . 或 ..".into());
    }
    Ok(())
}

fn parse_kafka_broker_token(token: &str) -> Result<String, String> {
    if token.contains("://") || token.contains('/') || token.chars().any(char::is_whitespace) {
        return Err(format!("Kafka 地址须为 host:port 格式：{token}"));
    }
    let (host, port_str) = if let Some(rest) = token.strip_prefix('[') {
        let (ipv6, tail) = rest
            .split_once("]:")
            .ok_or_else(|| format!("IPv6 Kafka 地址须为 [host]:port 格式：{token}"))?;
        if ipv6.is_empty() {
            return Err(format!("Kafka 主机不能为空：{token}"));
        }
        (format!("[{ipv6}]"), tail)
    } else {
        let (h, p) = token
            .rsplit_once(':')
            .ok_or_else(|| format!("Kafka 地址须包含端口（如 127.0.0.1:9092）：{token}"))?;
        if h.is_empty() || h.contains(':') {
            return Err(format!("Kafka 地址格式无效：{token}"));
        }
        (h.to_string(), p)
    };
    let port: u16 = port_str
        .parse()
        .map_err(|_| format!("Kafka 端口无效：{token}"))?;
    if port == 0 {
        return Err(format!("Kafka 端口须为 1–65535：{token}"));
    }
    Ok(format!("{host}:{port}"))
}

pub(crate) fn parse_kafka_brokers(config: &ConnectionConfig) -> Result<Vec<String>, String> {
    let raw = config.kafka_brokers.trim();
    let tokens: Vec<String> = if !raw.is_empty() {
        raw.split([',', '，', ';', '；', ' ', '\t', '\r', '\n'])
            .filter(|s| !s.is_empty())
            .map(parse_kafka_broker_token)
            .collect::<Result<Vec<_>, _>>()?
    } else if !config.host.trim().is_empty() && config.port > 0 {
        vec![parse_kafka_broker_token(&format!(
            "{}:{}",
            bracket(config.host.trim()),
            config.port
        ))?]
    } else {
        vec![]
    };
    if tokens.is_empty() {
        return Err("请填写至少一个 Kafka 地址（如 127.0.0.1:9092）".into());
    }
    if tokens.len() > 64 {
        return Err("Kafka 集群地址最多填写 64 个节点".into());
    }
    Ok(tokens)
}

fn websocket_url(value: &str) -> Result<(), String> {
    let url = url::Url::parse(value).map_err(|_| "请填写完整的 ws:// 或 wss:// 地址")?;
    if !["ws", "wss"].contains(&url.scheme())
        || url.host_str().is_none()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("WebSocket 地址须为 ws:// 或 wss://，不能包含用户名、密码或片段".into());
    }
    Ok(())
}

async fn websocket_client(app: EventSink, s: Arc<Session>) -> Result<(), String> {
    loop {
        emit(&app, &s, "connecting", "", "正在连接 WebSocket", vec![]);
        let result = tokio::select! {
            _ = s.cancel.cancelled() => return Ok(()),
            result = tokio::time::timeout(Duration::from_millis(s.config.timeout_ms),
                tokio_tungstenite::connect_async_with_config(s.config.websocket_url.trim(), Some(WebSocketConfig::default().max_message_size(Some(MAX_PACKET)).max_frame_size(Some(MAX_PACKET))), false)) => result.map_err(|_| "WebSocket 握手超时".to_string()).and_then(|r| r.map_err(|e| e.to_string()))
        };
        match result {
            Ok((stream, _)) => {
                let (writer, mut reader) = stream.split();
                *s.websocket.lock().await = Some(writer);
                emit(&app, &s, "connected", "", "WebSocket 已连接", vec![]);
                loop {
                    let message = tokio::select! {
                        _ = s.cancel.cancelled() => break,
                        message = reader.next() => message
                    };
                    match message {
                        Some(Ok(Message::Text(text))) => {
                            receive(&app, &s, &s.config.websocket_url, text.as_bytes().to_vec())
                                .await
                        }
                        Some(Ok(Message::Binary(bytes))) => {
                            receive(&app, &s, &s.config.websocket_url, bytes.to_vec()).await
                        }
                        Some(Ok(Message::Ping(_))) => {
                            let flush = async {
                                let mut writer = s.websocket.lock().await;
                                if let Some(writer) = writer.as_mut() {
                                    writer.flush().await.map_err(|e| e.to_string())?;
                                }
                                Ok::<_, String>(())
                            };
                            tokio::select! { _ = s.cancel.cancelled() => break, _ = tokio::time::timeout(Duration::from_millis(s.config.timeout_ms), flush) => {} }
                        }
                        Some(Ok(Message::Close(_))) => {
                            let closing = async {
                                if let Some(writer) = s.websocket.lock().await.as_mut() {
                                    let _ = writer.flush().await;
                                }
                            };
                            let _ = tokio::time::timeout(Duration::from_millis(200), closing).await;
                            break;
                        }
                        None => break,
                        Some(Err(error)) => {
                            emit(&app, &s, "error", "", &error.to_string(), vec![]);
                            break;
                        }
                        _ => {}
                    }
                }
                if s.cancel.is_cancelled() {
                    let closing = async {
                        if let Some(writer) = s.websocket.lock().await.as_mut() {
                            let _ = writer.send(Message::Close(None)).await;
                        }
                    };
                    let _ = tokio::time::timeout(Duration::from_millis(200), closing).await;
                }
                *s.websocket.lock().await = None;
                emit(&app, &s, "peer-close", "", "WebSocket 已断开", vec![]);
            }
            Err(error) => emit(&app, &s, "error", "", &error, vec![]),
        }
        if !s.config.reconnect || s.cancel.is_cancelled() {
            return Ok(());
        }
        emit(&app, &s, "reconnecting", "", "1 秒后重连 WebSocket", vec![]);
        tokio::select! { _ = s.cancel.cancelled() => return Ok(()), _ = tokio::time::sleep(Duration::from_secs(1)) => {} }
    }
}
#[tauri::command]
pub async fn open_connection(
    app: AppHandle,
    network: tauri::State<'_, Arc<Network>>,
    config: ConnectionConfig,
    not_before: Option<u64>,
    stop_at: Option<u64>,
) -> Result<(), String> {
    open_session(
        EventSink::Native(app),
        &network,
        config,
        not_before,
        stop_at,
    )
    .await
}
fn validate_connection_config(config: &ConnectionConfig) -> Result<(), String> {
    if config.protocol != "websocket" && config.protocol != "kafka" {
        config.framing.validate()?;
    }
    if config.id.is_empty()
        || !["tcp-client", "tcp-server", "udp", "websocket", "kafka"]
            .contains(&config.protocol.as_str())
    {
        return Err("非法连接 ID 或协议".into());
    }
    if config.timeout_ms < 100 || config.timeout_ms > 120000 {
        return Err("超时须在 100..120000 ms".into());
    }
    if config.protocol == "kafka" {
        parse_kafka_brokers(config)?;
        validate_kafka_topic(&config.kafka_topic)?;
        if config.kafka_security_protocol == SecurityProtocol::SaslPlaintext
            && (config.kafka_username.trim().is_empty()
                || config.kafka_password.is_empty()
                || config.kafka_username.contains('\0')
                || config.kafka_password.contains('\0'))
        {
            return Err("SASL/PLAIN 需要有效的 Kafka 用户名和密码".into());
        }
        if config.transmit_format != TransmitFormat::Raw {
            return Err("Kafka 不使用 Base64 单行封装".into());
        }
    }
    if config.protocol == "websocket" {
        websocket_url(&config.websocket_url)?;
        if config.transmit_format != TransmitFormat::Raw {
            return Err("WebSocket 不使用 Base64 单行封装".into());
        }
    }
    if !["tcp-server", "websocket", "kafka"].contains(&config.protocol.as_str())
        && (config.host.is_empty() || config.port == 0)
    {
        return Err("目标地址和端口不能为空".into());
    }
    for r in &config.replies {
        if packet::parse_hex(&r.contains)?.is_empty() || packet::parse_hex(&r.reply)?.is_empty() {
            return Err("自动回复内容不能为空".into());
        }
    }
    Ok(())
}

/// Test-only connection probe used by the project settings "测试连接" button.
/// It performs a real handshake/connect where possible but never writes data.
#[tauri::command]
pub async fn test_connection(config: ConnectionConfig) -> Result<String, String> {
    validate_connection_config(&config)?;
    let timeout = Duration::from_millis(config.timeout_ms);
    let started = std::time::Instant::now();
    match config.protocol.as_str() {
        "kafka" => {
            let brokers = parse_kafka_brokers(&config)?;
            let broker_count = brokers.len();
            let broker_list = brokers.join(", ");
            let probe = tokio::time::timeout(timeout, crate::kafka_sender::probe(brokers, &config))
                .await
                .map_err(|_| format!("Kafka 连接超时（{} ms）", config.timeout_ms))??;
            let auth = if config.kafka_security_protocol == SecurityProtocol::SaslPlaintext {
                "SASL/PLAIN 认证通过"
            } else {
                "PLAINTEXT 无需认证"
            };
            Ok(format!(
                "Kafka 连接成功（{}）：{auth}，Topic「{}」存在，共 {} 个分区，{} 个 Broker 地址（{broker_list}），耗时 {} ms。注意：此测试不写入消息，若仍无法发送请检查账号的 Write 权限与消息格式。",
                if broker_count > 1 { "集群" } else { "单节点" },
                config.kafka_topic,
                probe.partitions,
                broker_count,
                started.elapsed().as_millis()
            ))
        }
        "websocket" => {
            let url = config.websocket_url.trim();
            let result = tokio::time::timeout(
                timeout,
                tokio_tungstenite::connect_async_with_config(
                    url,
                    Some(
                        WebSocketConfig::default()
                            .max_message_size(Some(MAX_PACKET))
                            .max_frame_size(Some(MAX_PACKET)),
                    ),
                    false,
                ),
            )
            .await
            .map_err(|_| format!("WebSocket 连接超时（{} ms）", config.timeout_ms))?;
            match result {
                Ok((mut stream, _)) => {
                    let _ = tokio::time::timeout(
                        Duration::from_millis(200),
                        stream.send(Message::Close(None)),
                    )
                    .await;
                    Ok(format!(
                        "WebSocket 连接成功：{url}，耗时 {} ms",
                        started.elapsed().as_millis()
                    ))
                }
                Err(error) => Err(format!("WebSocket 连接失败：{error}")),
            }
        }
        "tcp-client" => {
            let address = format!("{}:{}", config.host.trim(), config.port);
            let result = tokio::time::timeout(
                timeout,
                tokio::net::TcpStream::connect((config.host.trim(), config.port)),
            )
            .await
            .map_err(|_| format!("TCP 连接超时（{} ms）：{address}", config.timeout_ms))?;
            match result {
                Ok(stream) => {
                    let peer = stream.peer_addr().map(|p| p.to_string()).unwrap_or(address);
                    Ok(format!(
                        "TCP 连接成功：{peer}，耗时 {} ms",
                        started.elapsed().as_millis()
                    ))
                }
                Err(error) => Err(format!("TCP 连接失败：{error}")),
            }
        }
        "tcp-server" => {
            let local = format!(
                "{}:{}",
                bracket(config.local_host.trim()),
                config.local_port
            );
            match TcpListener::bind(&local).await {
                Ok(listener) => {
                    let bound = listener
                        .local_addr()
                        .map(|a| a.to_string())
                        .unwrap_or(local);
                    Ok(format!("本地端口可正常监听：{bound}"))
                }
                Err(error) => Err(format!("本地端口监听失败：{error}")),
            }
        }
        "udp" => {
            let local = format!(
                "{}:{}",
                bracket(config.local_host.trim()),
                config.local_port
            );
            match UdpSocket::bind(&local).await {
                Ok(socket) => {
                    let bound = socket.local_addr().map(|a| a.to_string()).unwrap_or(local);
                    let target = format!("{}:{}", config.host.trim(), config.port);
                    Ok(format!(
                        "UDP 本地套接字可用：{bound}；目标地址已填写：{target}（UDP 不建立连接，未发送测试报文）"
                    ))
                }
                Err(error) => Err(format!("UDP 本地端口绑定失败：{error}")),
            }
        }
        _ => Err("未知协议".into()),
    }
}

async fn open_session(
    app: EventSink,
    network: &Network,
    config: ConnectionConfig,
    not_before: Option<u64>,
    stop_at: Option<u64>,
) -> Result<(), String> {
    validate_connection_config(&config)?;
    let s = Arc::new(Session {
        config: config.clone(),
        cancel: CancellationToken::new(),
        done: CancellationToken::new(),
        writers: RwLock::default(),
        udp: RwLock::default(),
        websocket: Mutex::new(None),
        kafka: Default::default(),
        tx: AtomicU64::new(0),
        rx: AtomicU64::new(0),
        tx_bytes: AtomicU64::new(0),
        rx_bytes: AtomicU64::new(0),
        job_elapsed_ms: AtomicU64::new(0),
        stop_at,
    });
    {
        let mut sessions = network.sessions.write().await;
        if sessions.contains_key(&config.id) {
            return Err("请先关闭现有连接".into());
        }
        sessions.insert(config.id.clone(), s.clone());
    }
    let task_s = s.clone();
    tauri::async_runtime::spawn(async move {
        let s = task_s;
        let connection = async {
            match config.protocol.as_str() {
                "kafka" => {
                    let brokers = parse_kafka_brokers(&config)?;
                    let timeout = Duration::from_millis(config.timeout_ms);
                    loop {
                        emit(
                            &app,
                            &s,
                            "connecting",
                            &config.kafka_topic,
                            "正在连接 Kafka",
                            vec![],
                        );
                        let connecting = tokio::time::timeout(
                            timeout,
                            KafkaSender::connect(brokers.clone(), &config),
                        );
                        let result = tokio::select! {
                            _ = s.cancel.cancelled() => break,
                            r = connecting => r.map_err(|_|"Kafka 连接超时".to_string()).and_then(|inner|inner),
                        };
                        match result {
                            Ok(producer) => {
                                *s.kafka.lock().map_err(|_| "Kafka 连接无效".to_string())? =
                                    Some(producer);
                                emit(
                                    &app,
                                    &s,
                                    "connected",
                                    &config.kafka_topic,
                                    "Kafka 已连接",
                                    vec![],
                                );
                                s.cancel.cancelled().await;
                                break;
                            }
                            Err(error) => {
                                emit(&app, &s, "error", &config.kafka_topic, &error, vec![])
                            }
                        }
                        if !config.reconnect || s.cancel.is_cancelled() {
                            break;
                        }
                        emit(
                            &app,
                            &s,
                            "reconnecting",
                            &config.kafka_topic,
                            "1 秒后重连 Kafka",
                            vec![],
                        );
                        tokio::select! {
                            _ = s.cancel.cancelled() => break,
                            _ = tokio::time::sleep(Duration::from_secs(1)) => {}
                        }
                    }
                }
                "websocket" => {
                    websocket_client(app.clone(), s.clone()).await?;
                }
                "tcp-server" => {
                    let listener = TcpListener::bind(format!(
                        "{}:{}",
                        bracket(&config.local_host),
                        config.local_port
                    ))
                    .await
                    .map_err(|e| e.to_string())?;
                    emit(
                        &app,
                        &s,
                        "listening",
                        "",
                        &format!("监听 {}", listener.local_addr().map_err(|e| e.to_string())?),
                        vec![],
                    );
                    loop {
                        tokio::select! {_=s.cancel.cancelled()=>break,r=listener.accept()=>{let (stream,_)=r.map_err(|e|e.to_string())?;let (a,c)=(app.clone(),s.clone());tauri::async_runtime::spawn(async move{if let Err(e)=tcp_peer(a.clone(),c.clone(),stream).await{emit(&a,&c,"error","",&e,vec![]);}});}}
                    }
                }
                "udp" => {
                    let socket = Arc::new(
                        UdpSocket::bind(format!(
                            "{}:{}",
                            bracket(&config.local_host),
                            config.local_port
                        ))
                        .await
                        .map_err(|e| e.to_string())?,
                    );
                    *s.udp.write().await = Some(socket.clone());
                    emit(
                        &app,
                        &s,
                        "connected",
                        "",
                        &format!(
                            "UDP 就绪 {}",
                            socket.local_addr().map_err(|e| e.to_string())?
                        ),
                        vec![],
                    );
                    let mut buffer = vec![0; 65536];
                    loop {
                        tokio::select! {_=s.cancel.cancelled()=>break,r=socket.recv_from(&mut buffer)=>{let (n,p)=r.map_err(|e|e.to_string())?;receive(&app,&s,&p.to_string(),buffer[..n].to_vec()).await;}}
                    }
                }
                _ => loop {
                    emit(&app, &s, "connecting", "", "正在连接", vec![]);
                    let connect = async {
                        let addresses =
                            tokio::net::lookup_host((config.host.as_str(), config.port))
                                .await
                                .map_err(|e| e.to_string())?;
                        let mut last = "无法解析目标地址".to_string();
                        for addr in addresses {
                            let sock = if addr.is_ipv4() {
                                TcpSocket::new_v4()
                            } else {
                                TcpSocket::new_v6()
                            }
                            .map_err(|e| e.to_string())?;
                            let local =
                                format!("{}:{}", bracket(&config.local_host), config.local_port)
                                    .parse()
                                    .map_err(|_| "本地绑定须为 IP 地址")?;
                            if let Err(e) = sock.bind(local) {
                                last = e.to_string();
                                continue;
                            }
                            match sock.connect(addr).await {
                                Ok(stream) => return Ok(stream),
                                Err(e) => last = e.to_string(),
                            }
                        }
                        Err(last)
                    };
                    let result = tokio::select! {_=s.cancel.cancelled()=>break,r=tokio::time::timeout(Duration::from_millis(config.timeout_ms),connect)=>r.map_err(|_|"连接超时".to_string()).and_then(|r|r)};
                    match result {
                        Ok(stream) => {
                            if let Err(e) = tcp_peer(app.clone(), s.clone(), stream).await {
                                emit(&app, &s, "error", "", &e, vec![]);
                            }
                        }
                        Err(e) => emit(&app, &s, "error", "", &e, vec![]),
                    }
                    if !config.reconnect || s.cancel.is_cancelled() {
                        break;
                    }
                    emit(&app, &s, "reconnecting", "", "1 秒后重连", vec![]);
                    tokio::select! {_=s.cancel.cancelled()=>break,_=tokio::time::sleep(Duration::from_secs(1))=>{}}
                },
            }
            Ok(())
        };
        match run_in_window(&s.cancel, not_before, stop_at, connection).await {
            Ok(true) => emit(&app, &s, "schedule-end", "", "已到定时停止时间。", vec![]),
            Err(e) => emit(&app, &s, "error", "", &e, vec![]),
            Ok(false) => {}
        }
        s.cancel.cancel();
        s.writers.write().await.clear();
        *s.udp.write().await = None;
        *s.websocket.lock().await = None;
        *s.kafka.lock().unwrap_or_else(|e| e.into_inner()) = None;
        emit(&app, &s, "closed", "", "连接已关闭", vec![]);
        s.done.cancel();
    });
    Ok(())
}
#[tauri::command]
pub async fn close_connection(
    network: tauri::State<'_, Arc<Network>>,
    id: String,
) -> Result<(), String> {
    close_session(&network, &id).await
}
async fn close_session(network: &Network, id: &str) -> Result<(), String> {
    let jobs = network.jobs.lock().await;
    if let Some(job) = jobs.get(id) {
        job.cancel();
    }
    drop(jobs);
    let removed = network.sessions.write().await.remove(id);
    if let Some(s) = removed {
        s.cancel.cancel();
        s.done.cancelled().await;
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Payload {
    pub mode: String,
    pub value: String,
    pub encoding: String,
    pub escape: bool,
    pub suffix: String,
    pub packet: BuildRequest,
}
fn format_kafka_train_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.is_empty() && trimmed.len() <= 5 && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        format!("{trimmed:0>5}")
    } else {
        trimmed.to_string()
    }
}

fn build_kafka_signals_bytes(
    message: &mut serde_json::Value,
    packet: &BuildRequest,
    sequence: u64,
    suffix: &str,
) -> Result<Vec<u8>, String> {
    if !suffix.trim().is_empty() {
        return Err("Kafka JSON 消息不能追加 HEX 结尾".into());
    }
    let now = time::OffsetDateTime::now_utc();
    let timestamp = (now.unix_timestamp_nanos() / 1_000_000) as i64;
    let obj = message
        .as_object_mut()
        .ok_or_else(|| "Kafka 消息须为 JSON 对象".to_string())?;
    let signals = obj
        .get_mut("signals")
        .and_then(serde_json::Value::as_object_mut)
        .ok_or_else(|| "缺少 Kafka signals 对象".to_string())?;
    crate::generator::apply_json(
        signals,
        &packet.generators,
        crate::generator::Context {
            now,
            index: packet.iteration,
            sequence,
            elapsed_ms: packet.elapsed_ms,
            offset_minutes: packet.generator_offset_minutes,
        },
    )?;
    if let Some(train_id) = packet
        .variables
        .get("train_id")
        .filter(|v| !v.trim().is_empty())
    {
        obj.insert("train_id".into(), train_id.trim().into());
    } else if let Some(train) = packet
        .variables
        .get("trainNumber")
        .filter(|v| !v.trim().is_empty())
    {
        obj.insert("train_id".into(), format_kafka_train_id(train).into());
    }
    if let Some(p_id) = packet
        .variables
        .get("p_id")
        .filter(|v| !v.trim().is_empty())
    {
        obj.insert("p_id".into(), p_id.trim().into());
    }
    obj.insert("time".into(), timestamp.into());
    obj.insert("packKey".into(), timestamp.to_string().into());
    let bytes = serde_json::to_vec(message).map_err(|e| e.to_string())?;
    if bytes.is_empty() || bytes.len() > MAX_PACKET {
        return Err("Kafka JSON 消息须为 1 字节至 1 MiB".into());
    }
    Ok(bytes)
}

fn payload_bytes(payload: &Payload, sequence: u64) -> Result<Vec<u8>, String> {
    let mut bytes = match payload.mode.as_str() {
        "builder" => {
            let mut req = payload.packet.clone();
            req.sequence = sequence;
            packet::build(&req)?.bytes
        }
        "kafka-signals" => {
            if payload.value.len() > MAX_PACKET {
                return Err("Kafka JSON 消息超过 1 MiB".into());
            }
            let mut message: serde_json::Value = serde_json::from_str(&payload.value)
                .map_err(|e| format!("Kafka JSON 无效：{e}"))?;
            return build_kafka_signals_bytes(
                &mut message,
                &payload.packet,
                sequence,
                &payload.suffix,
            );
        }
        "json" => {
            if payload.value.len() > MAX_PACKET {
                return Err("JSON 消息超过 1 MiB".into());
            }
            serde_json::from_str::<serde_json::Value>(&payload.value)
                .map_err(|e| format!("JSON 无效：{e}"))?;
            if !payload.suffix.trim().is_empty() {
                return Err("JSON 消息不能追加 HEX 结尾".into());
            }
            payload.value.as_bytes().to_vec()
        }
        "hex" | "file" => packet::parse_hex(&payload.value)?,
        "text" => packet::encode_text(
            &if payload.escape {
                unescape(&payload.value)?
            } else {
                payload.value.clone()
            },
            &payload.encoding,
        )?,
        _ => return Err("未知发送模式".into()),
    };
    bytes.extend(packet::parse_hex(&payload.suffix)?);
    if bytes.is_empty() || bytes.len() > MAX_PACKET {
        return Err("发送内容须为 1 字节至 1 MiB".into());
    }
    Ok(bytes)
}
fn prepared_payload(
    payload: &Payload,
    sequence: u64,
) -> Result<(Vec<u8>, Option<Vec<packet::Span>>), String> {
    if payload.mode == "builder" {
        let mut req = payload.packet.clone();
        req.sequence = sequence;
        let packet = packet::build_with_suffix(&req, &payload.suffix)?;
        Ok((packet.bytes, Some(packet.spans)))
    } else if payload.mode == "kafka-signals" {
        Ok((payload_bytes(payload, sequence)?, Some(vec![])))
    } else {
        Ok((payload_bytes(payload, sequence)?, None))
    }
}
fn prepared_iteration(
    payload: &Payload,
    sequence: u64,
    iteration: u64,
    elapsed_ms: u64,
) -> Result<(Vec<u8>, Option<Vec<packet::Span>>), String> {
    let mut frame_payload = payload.clone();
    frame_payload.packet.iteration = iteration;
    frame_payload.packet.elapsed_ms = elapsed_ms;
    prepared_payload(&frame_payload, sequence)
}
fn unescape(value: &str) -> Result<String, String> {
    let mut result = String::new();
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            result.push(c);
            continue;
        }
        result.push(match chars.next() {
            Some('n') => '\n',
            Some('r') => '\r',
            Some('t') => '\t',
            Some('0') => '\0',
            Some('\\') => '\\',
            _ => return Err("支持的转义为 \\n \\r \\t \\0 \\\\".into()),
        });
    }
    Ok(result)
}
#[tauri::command]
pub async fn send_once(
    app: AppHandle,
    network: tauri::State<'_, Arc<Network>>,
    id: String,
    peer: String,
    payload: Payload,
) -> Result<(), String> {
    let app = EventSink::Native(app);
    let s = session(&network, &id).await?;
    let sequence = network.sequence.fetch_add(1, Ordering::Relaxed);
    let (bytes, spans) = prepared_payload(&payload, sequence)?;
    write_with_spans(&app, &s, &bytes, &peer, spans.as_deref(), None).await
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayFrame {
    pub bytes: Vec<u8>,
    pub delay_ms: u64,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobRequest {
    pub id: String,
    pub peer: String,
    pub payload: Payload,
    pub count: u64,
    pub interval_ms: u64,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub frames: Vec<ReplayFrame>,
    #[serde(default)]
    pub kafka_partition: Option<i32>,
}
#[tauri::command]
pub async fn start_job(
    app: AppHandle,
    network: tauri::State<'_, Arc<Network>>,
    request: JobRequest,
) -> Result<(), String> {
    launch_job(EventSink::Native(app), network.inner().clone(), request).await
}
async fn launch_job(
    app: EventSink,
    network: Arc<Network>,
    request: JobRequest,
) -> Result<(), String> {
    if request.interval_ms < 10 || request.interval_ms > 86400000 {
        return Err("发送间隔须为 10..86400000 ms".into());
    }
    if request
        .duration_ms
        .is_some_and(|d| !(10..=86_400_000).contains(&d))
    {
        return Err("单次场景时长须为 10..86400000 ms".into());
    }
    if request.frames.len() > 2000 {
        return Err("回放最多 2000 帧".into());
    }
    for f in &request.frames {
        if f.bytes.is_empty() || f.bytes.len() > MAX_WIRE_PACKET || f.delay_ms > 86400000 {
            return Err("非法回放帧".into());
        }
    }
    if request.frames.is_empty() {
        payload_bytes(&request.payload, network.sequence.load(Ordering::Relaxed))?;
    }
    let mut kafka_message = if request.frames.is_empty() && request.payload.mode == "kafka-signals"
    {
        Some(
            serde_json::from_str::<serde_json::Value>(&request.payload.value)
                .map_err(|e| format!("Kafka JSON 无效：{e}"))?,
        )
    } else {
        None
    };
    let s = session(&network, &request.id).await?;
    if request
        .kafka_partition
        .is_some_and(|id| id < 0 || s.config.protocol != "kafka")
    {
        return Err("固定分区仅适用于 Kafka，且分区号须为非负整数".into());
    }
    let cancel = s.cancel.child_token();
    {
        let mut jobs = network.jobs.lock().await;
        if jobs.contains_key(&request.id) {
            return Err("已有发送任务，请先停止".into());
        }
        jobs.insert(request.id.clone(), cancel.clone());
    }
    let net = network;
    tauri::async_runtime::spawn(async move {
        emit(&app, &s, "job-start", "", "发送任务已启动", vec![]);
        let mut sent = 0u64;
        let started = std::time::Instant::now();
        let duration = request.duration_ms.map(Duration::from_millis);
        let timeline = request
            .payload
            .packet
            .generators
            .iter()
            .any(|target| matches!(target.rule, crate::generator::Rule::Timeline { .. }));
        let send_loop = async {
            loop {
                if cancel.is_cancelled() {
                    break;
                }
                if !request.frames.is_empty() {
                    if sent as usize >= request.frames.len() {
                        break;
                    }
                    let frame = &request.frames[sent as usize];
                    tokio::select! {_=cancel.cancelled()=>break,_=tokio::time::sleep(Duration::from_millis(frame.delay_ms))=>{}}
                }
                let elapsed = started.elapsed();
                if s.expired() || duration.is_some_and(|limit| elapsed >= limit) {
                    break;
                }
                let elapsed_ms = elapsed.as_millis().min(u128::from(u64::MAX)) as u64;
                let data = if request.frames.is_empty() {
                    let seq = net.sequence.fetch_add(1, Ordering::Relaxed);
                    if let Some(message) = kafka_message.as_mut() {
                        let mut packet = request.payload.packet.clone();
                        packet.iteration = sent;
                        packet.elapsed_ms = elapsed_ms;
                        build_kafka_signals_bytes(message, &packet, seq, &request.payload.suffix)
                            .map(|bytes| (bytes, Some(vec![])))
                    } else {
                        prepared_iteration(&request.payload, seq, sent, elapsed_ms)
                    }
                } else {
                    Ok((request.frames[sent as usize].bytes.clone(), None))
                };
                let replies_before = s.rx.load(Ordering::Relaxed);
                let result = match data {
                    Ok((bytes, spans)) => {
                        if s.expired() || duration.is_some_and(|limit| started.elapsed() >= limit) {
                            break;
                        }
                        s.job_elapsed_ms.store(elapsed_ms, Ordering::Relaxed);
                        let send = async {
                            if request.frames.is_empty() {
                                write_with_spans(
                                    &app,
                                    &s,
                                    &bytes,
                                    &request.peer,
                                    spans.as_deref(),
                                    request.kafka_partition,
                                )
                                .await
                            } else {
                                write_wire(&app, &s, &bytes, &request.peer, None, request.kafka_partition).await
                            }
                        };
                        tokio::select! {_=cancel.cancelled()=>break,r=send=>r}
                    }
                    Err(e) => Err(e),
                };
                if let Err(e) = result {
                    if s.expired() || cancel.is_cancelled() {
                        break;
                    }
                    emit(&app, &s, "error", "", &e, vec![]);
                    break;
                }
                sent += 1;
                if request.frames.is_empty() {
                    if request.count != 0 && sent >= request.count {
                        if s.config.protocol == "websocket" && !cancel.is_cancelled() {
                            emit(
                                &app,
                                &s,
                                "waiting-reply",
                                "",
                                "发送完成，等待接收消息或超时",
                                vec![],
                            );
                            wait_websocket_reply(&s, &cancel, replies_before).await;
                        }
                        break;
                    }
                    // Keep scene samples aligned with their local timeline even when building a
                    // frame takes time. Missed intervals are skipped rather than sent in a burst.
                    let delay = if timeline {
                        let now = started.elapsed();
                        let period = u128::from(request.interval_ms);
                        let next = (now.as_millis() / period + 1) * period;
                        Duration::from_millis(next as u64).saturating_sub(now)
                    } else {
                        Duration::from_millis(request.interval_ms)
                    };
                    tokio::select! {_=cancel.cancelled()=>break,_=tokio::time::sleep(delay)=>{}}
                }
            }
        };
        if let Some(limit) = duration {
            let _ = tokio::time::timeout(limit, send_loop).await;
        } else {
            send_loop.await;
        }
        net.jobs.lock().await.remove(&request.id);
        emit(
            &app,
            &s,
            "job-stop",
            "",
            &format!("发送任务结束，完成 {sent} 次"),
            vec![],
        );
    });
    Ok(())
}
async fn wait_websocket_reply(s: &Session, cancel: &CancellationToken, previous: u64) {
    let waiting = async {
        while s.rx.load(Ordering::Relaxed) <= previous {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::select! {
        _ = cancel.cancelled() => {},
        _ = s.cancel.cancelled() => {},
        _ = tokio::time::timeout(Duration::from_millis(s.config.timeout_ms), waiting) => {},
    }
}
#[tauri::command]
pub async fn stop_job(network: tauri::State<'_, Arc<Network>>, id: String) -> Result<(), String> {
    if let Some(c) = network.jobs.lock().await.get(&id) {
        c.cancel();
    }
    Ok(())
}
#[tauri::command]
pub fn preview_payload(payload: Payload, sequence: u64) -> Result<Vec<u8>, String> {
    payload_bytes(&payload, sequence)
}

#[tauri::command]
pub fn next_sequence(network: tauri::State<'_, Arc<Network>>) -> u64 {
    network.sequence.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn window_skips_expired_work_and_cancels_staggered_start() {
        let cancel = CancellationToken::new();
        let never_connect = || async {
            panic!("a cancelled or expired task must not connect");
        };
        assert!(
            run_in_window(&cancel, None, Some(now_ms()), never_connect())
                .await
                .unwrap()
        );
        assert!(run_in_window(
            &cancel,
            Some(now_ms() + 500),
            Some(now_ms() + 15),
            never_connect()
        )
        .await
        .unwrap());
        cancel.cancel();
        assert!(
            !run_in_window(&cancel, Some(now_ms() + 1000), None, never_connect())
                .await
                .unwrap()
        );
    }
    #[tokio::test]
    async fn window_handles_staggered_start_and_ends_while_waiting_for_peer() {
        let cancel = CancellationToken::new();
        let start = now_ms() + 20;
        assert!(!run_in_window(&cancel, Some(start), None, async {
            assert!(now_ms() >= start);
            Ok(())
        })
        .await
        .unwrap());
        assert!(
            run_in_window(&cancel, None, Some(now_ms() + 20), std::future::pending())
                .await
                .unwrap()
        );
    }
    #[tokio::test]
    async fn final_websocket_reply_wait_is_bounded_and_cancellable() {
        let mut session = make_session("websocket", "127.0.0.1".into(), 9000);
        Arc::get_mut(&mut session).unwrap().config.timeout_ms = 100;
        let cancel = CancellationToken::new();
        session.rx.store(1, Ordering::Relaxed);
        tokio::time::timeout(
            Duration::from_millis(30),
            wait_websocket_reply(&session, &cancel, 0),
        )
        .await
        .unwrap();
        cancel.cancel();
        tokio::time::timeout(
            Duration::from_millis(30),
            wait_websocket_reply(&session, &cancel, 1),
        )
        .await
        .unwrap();
        tokio::time::timeout(
            Duration::from_secs(1),
            wait_websocket_reply(&session, &CancellationToken::new(), 1),
        )
        .await
        .unwrap();
    }
    #[test]
    fn websocket_urls_and_json_payloads_are_validated_without_changing_literals() {
        for url in [
            "ws://127.0.0.1:8080/events?key=a",
            "wss://example.com/path",
            "ws://[::1]:9000/",
        ] {
            assert!(websocket_url(url).is_ok());
        }
        for url in [
            "http://example.com",
            "ws://",
            "ws://example.com/#x",
            "ws://user:pass@example.com/",
        ] {
            assert!(websocket_url(url).is_err());
        }
        let mut payload = Payload {
            mode: "json".into(),
            value: "{\"value\":18446744073709551615,\"text\":\"中文\"}".into(),
            encoding: "utf-8".into(),
            escape: false,
            suffix: String::new(),
            packet: BuildRequest::default(),
        };
        assert_eq!(
            payload_bytes(&payload, 0).unwrap(),
            payload.value.as_bytes()
        );
        payload.value = "{bad}".into();
        assert!(payload_bytes(&payload, 0).unwrap_err().contains("JSON"));
        payload.value = "{}".into();
        payload.suffix = "00".into();
        assert!(payload_bytes(&payload, 0).is_err());
    }

    #[tokio::test]
    async fn websocket_loopback_preserves_json_text_boundaries_ping_and_cancellation() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mut session = make_session("websocket", "127.0.0.1".into(), addr.port());
        Arc::get_mut(&mut session).unwrap().config.websocket_url =
            format!("ws://{addr}/events?key=demo");
        Arc::get_mut(&mut session).unwrap().config.replies.clear();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            // Tungstenite's Callback fixes the error type to an unboxed HTTP response.
            #[allow(clippy::result_large_err)]
            let mut ws = tokio_tungstenite::accept_hdr_async(
                stream,
                |request: &tokio_tungstenite::tungstenite::handshake::server::Request, response| {
                    assert_eq!(
                        request.uri().path_and_query().unwrap().as_str(),
                        "/events?key=demo"
                    );
                    Ok(response)
                },
            )
            .await
            .unwrap();
            for expected in [
                "{\"value\":18446744073709551615,\"text\":\"中文\"}",
                "[0,true,null]",
            ] {
                let message = ws.next().await.unwrap().unwrap();
                assert!(message.is_text());
                assert_eq!(message.to_text().unwrap(), expected);
                ws.send(Message::Text(message.to_text().unwrap().to_string().into()))
                    .await
                    .unwrap();
            }
            ws.send(Message::Ping(vec![1, 2, 3].into())).await.unwrap();
            let pong = tokio::time::timeout(Duration::from_secs(3), ws.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert_eq!(pong, Message::Pong(vec![1, 2, 3].into()));
            let close = tokio::time::timeout(Duration::from_secs(3), ws.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert!(close.is_close());
        });
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        let sink = EventSink::Test(sender);
        let task = tokio::spawn(websocket_client(sink.clone(), session.clone()));
        event(&mut events, "connected").await;
        assert!(write(&sink, &session, b"{bad}", "").await.is_err());
        for text in [
            "{\"value\":18446744073709551615,\"text\":\"中文\"}",
            "[0,true,null]",
        ] {
            write(&sink, &session, text.as_bytes(), "").await.unwrap();
            assert_eq!(event(&mut events, "tx").await.bytes, text.as_bytes());
            assert_eq!(event(&mut events, "rx").await.bytes, text.as_bytes());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        session.cancel.cancel();
        tokio::time::timeout(Duration::from_secs(3), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        server.await.unwrap();
        assert!(session.websocket.lock().await.is_none());
    }
    #[tokio::test]
    #[ignore = "requires a local SASL/PLAIN test broker"]
    async fn kafka_plain_login_and_delivery() {
        let addr = std::env::var("SENDP_TEST_KAFKA_BROKER").unwrap();
        let mut config = make_session("kafka", "localhost".into(), 9092)
            .config
            .clone();
        config.kafka_security_protocol = SecurityProtocol::SaslPlaintext;
        config.kafka_topic = "sendp-auth-test".into();
        config.kafka_username = "sendp-test".into();
        config.kafka_password = "incorrect".into();
        assert!(KafkaSender::connect(vec![addr.clone()], &config)
            .await
            .is_err());
        config.kafka_password = "local-test-only".into();
        let sender = KafkaSender::connect(vec![addr], &config).await.unwrap();
        sender
            .send(config.kafka_topic, br#"{"test":"sasl"}"#.to_vec(), None)
            .await
            .unwrap();
    }
    fn make_session(protocol: &str, host: String, port: u16) -> Arc<Session> {
        Arc::new(Session {
            config: ConnectionConfig {
                id: "test".into(),
                name: "test".into(),
                protocol: protocol.into(),
                host,
                websocket_url: String::new(),
                kafka_brokers: String::new(),
                kafka_topic: String::new(),
                kafka_security_protocol: Default::default(),
                kafka_username: String::new(),
                kafka_password: String::new(),
                port,
                local_host: "127.0.0.1".into(),
                local_port: 0,
                timeout_ms: 1000,
                reconnect: false,
                keep_alive: false,
                transmit_format: TransmitFormat::Raw,
                framing: Framing {
                    mode: "delimiter".into(),
                    ..Default::default()
                },
                replies: vec![ReplyRule {
                    contains: "AA 01".into(),
                    reply: "BB 02".into(),
                }],
            },
            cancel: CancellationToken::new(),
            done: CancellationToken::new(),
            writers: RwLock::default(),
            udp: RwLock::default(),
            websocket: Mutex::new(None),
            kafka: Default::default(),
            tx: AtomicU64::new(0),
            rx: AtomicU64::new(0),
            tx_bytes: AtomicU64::new(0),
            rx_bytes: AtomicU64::new(0),
            job_elapsed_ms: AtomicU64::new(0),
            stop_at: None,
        })
    }
    async fn event(
        receiver: &mut tokio::sync::mpsc::UnboundedReceiver<Event>,
        kind: &str,
    ) -> Event {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let e = receiver.recv().await.unwrap();
                if e.kind == kind {
                    return e;
                }
            }
        })
        .await
        .expect("expected event timed out")
    }

    #[test]
    fn job_iteration_recomputes_functions_and_does_not_mutate_saved_payload() {
        let payload: Payload = serde_json::from_value(serde_json::json!({
            "mode":"builder","value":"","encoding":"utf-8","escape":false,"suffix":"",
            "packet":{"fields":[{"id":"n","name":"计数","kind":"u16","value":"0","endian":"be"}],
              "generators":[{"id":"count","name":"计数","fieldId":"n","kind":"u16","defaultValue":"0","rule":{"mode":"function","code":"return index + elapsedMs;"}}]}
        })).unwrap();
        let (first, _) = prepared_iteration(&payload, 100, 0, 0).unwrap();
        let (second, spans) = prepared_iteration(&payload, 101, 1, 500).unwrap();
        assert_eq!(first, vec![0, 0]);
        assert_eq!(second, 501u16.to_be_bytes());
        assert_eq!(spans.unwrap()[0].length, 2);
        assert_eq!(payload.packet.iteration, 0);
        assert_eq!(payload.packet.elapsed_ms, 0);
        assert_eq!(prepared_iteration(&payload, 102, 0, 0).unwrap().0, first);
    }
    #[tokio::test]
    async fn scheduled_tcp_client_closes_an_unbounded_job_at_the_wall_clock_deadline() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let network = Arc::new(Network::default());
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        let sink = EventSink::Test(sender);
        let config = make_session(
            "tcp-client",
            "127.0.0.1".into(),
            listener.local_addr().unwrap().port(),
        )
        .config
        .clone();
        let start = now_ms() + 60;
        let end = start + 400;
        open_session(sink.clone(), &network, config, Some(start), Some(end))
            .await
            .unwrap();
        let (mut peer, _) = tokio::time::timeout(Duration::from_secs(3), listener.accept())
            .await
            .unwrap()
            .unwrap();
        let opened = event(&mut events, "connected").await;
        assert!(opened.timestamp >= start && opened.timestamp < end);
        let request:JobRequest = serde_json::from_value(serde_json::json!({
            "id":"test","peer":"","intervalMs":25,"count":0,
            "payload":{"mode":"hex","value":"AA AB AC","encoding":"utf-8","escape":false,"suffix":"","packet":{"fields":[]}}
        })).unwrap();
        launch_job(sink, network.clone(), request).await.unwrap();
        let mut bytes = Vec::new();
        tokio::time::timeout(Duration::from_secs(3), peer.read_to_end(&mut bytes))
            .await
            .unwrap()
            .unwrap();
        assert!(now_ms() >= end);
        assert!(bytes.len() >= 6);
        assert!(bytes.chunks(3).all(|payload| payload == [0xAA, 0xAB, 0xAC]));
        let mut sent = 0;
        let mut completed = false;
        let mut closed = false;
        let mut stopped = false;
        tokio::time::timeout(Duration::from_secs(3), async {
            while !(closed && completed && stopped) {
                let event = events.recv().await.unwrap();
                match event.kind.as_str() {
                    "tx" => {
                        assert!(event.timestamp >= start && event.timestamp <= end + 10);
                        sent += 1;
                    }
                    "error" => panic!("{}", event.message),
                    "schedule-end" => {
                        assert!(event.timestamp >= end);
                        completed = true;
                    }
                    "closed" => closed = true,
                    "job-stop" => stopped = true,
                    _ => {}
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(bytes.len(), sent * 3);
        close_session(&network, "test").await.unwrap();
        assert!(network.jobs.lock().await.is_empty());
        assert!(network.sessions.read().await.is_empty());
    }
    #[tokio::test]
    async fn three_trains_send_independent_fault_and_recovery_frames_on_loopback() {
        let server = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let port = server.local_addr().unwrap().port();
        let network = Arc::new(Network::default());
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        let sink = EventSink::Test(sender);
        let base = now_ms();
        let ids = ["0001", "0002", "0300"];
        for (index, id) in ids.iter().enumerate() {
            let mut config = make_session("udp", "127.0.0.1".into(), port).config.clone();
            config.id = id.to_string();
            let at = base + index as u64 * 20;
            open_session(sink.clone(), &network, config, Some(at), Some(base + 3000))
                .await
                .unwrap();
            let opened = event(&mut events, "connected").await;
            assert_eq!(opened.connection_id, *id);
            assert!(opened.timestamp >= at);
            let request: JobRequest = serde_json::from_value(serde_json::json!({
                "id":id,"peer":"","intervalMs":25,"count":0,"durationMs":450,
                "payload":{"mode":"builder","value":"","encoding":"utf-8","escape":false,"suffix":"",
                    "packet":{"variables":{"trainNumber":id},"fields":[
                        {"id":"train","name":"车号","kind":"string","value":"${trainNumber}","encoding":"ascii"},
                        {"id":"payload","name":"载荷","kind":"hex","value":"A0"},
                        {"id":"checksum","name":"和","kind":"sum8","range":["payload"]}
                    ],"generators":[{"id":"alarm","name":"故障位","fieldId":"payload","kind":"bool","bit":1,"defaultValue":"0",
                        "rule":{"mode":"timeline","repeat":false,"stages":[
                            {"durationMs":150,"value":"0","linear":false},
                            {"durationMs":150,"value":"1","linear":false},
                            {"durationMs":150,"value":"0","linear":false}
                        ]}}]}
                }
            })).unwrap();
            launch_job(sink.clone(), network.clone(), request)
                .await
                .unwrap();
        }
        let mut received: HashMap<String, Vec<u8>> = HashMap::new();
        let mut peers = std::collections::HashSet::new();
        let mut buf = [0; 32];
        let mut stopped = 0;
        tokio::time::timeout(Duration::from_secs(3), async {
            while stopped < ids.len() {
                tokio::select! {
                    packet = server.recv_from(&mut buf) => {
                        let (size,peer) = packet.unwrap();
                        peers.insert(peer);
                        assert_eq!(size,6);
                        assert_eq!(buf[4],buf[5],"checksum must use the actual fault bit");
                        let id = std::str::from_utf8(&buf[..4]).unwrap().to_string();
                        let states = received.entry(id).or_default();
                        if states.last() != Some(&buf[4]) { states.push(buf[4]); }
                    }
                    Some(e) = events.recv() => {
                        match e.kind.as_str() {
                            "job-stop" => stopped+=1,
                            "error" => panic!("{}",e.message),
                            "tx" => assert!(e.elapsed_ms.unwrap() < 450),
                            _ => {}
                        }
                    }
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(peers.len(), ids.len());
        for id in ids {
            assert_eq!(received[id], vec![0xA0, 0xA2, 0xA0]);
            close_session(&network, id).await.unwrap();
        }
        assert!(network.jobs.lock().await.is_empty());
        assert!(network.sessions.read().await.is_empty());
    }
    #[test]
    fn full_data_scene_preserves_train_bytes_and_unrelated_bits_through_base64_lines() {
        let mut packet: BuildRequest =
            serde_json::from_str(include_str!("../../src/pma8t/template.json")).unwrap();
        let original = packet::build(&packet).unwrap().bytes;
        // PMA8T sheet row 3, byte 37 (two bytes into the payload), bit 0.
        packet.generators = serde_json::from_value(serde_json::json!([{
            "id":"500010003700","name":"车门故障","fieldId":"payload","kind":"bool",
            "byteOffset":2,"bit":0,"defaultValue":"0","endian":"be",
            "rule":{"mode":"timeline","repeat":true,"intervalMs":500,"stages":[
                {"durationMs":1500,"linear":false,"value":"0"},
                {"durationMs":1500,"linear":false,"value":"1"},
                {"durationMs":1500,"linear":false,"value":"0"}
            ]}
        }]))
        .unwrap();
        let mut payload = Payload {
            mode: "builder".into(),
            packet,
            value: String::new(),
            encoding: "utf-8".into(),
            escape: false,
            suffix: String::new(),
        };
        for train in ["0001", "0002", "0030"] {
            payload
                .packet
                .variables
                .insert("trainNumber".into(), train.into());
            for (ms, expected_bit) in [(0, 0), (1500, 1), (3000, 0), (6000, 1)] {
                let (frame, _) = prepared_iteration(&payload, 0, ms / 500, ms).unwrap();
                assert_eq!(&frame[12..14], &[0, 0]);
                assert_eq!(&frame[14..18], train.as_bytes());
                assert!((1..=12).contains(&frame[26]));
                assert_eq!(&frame[33..37], &original[33..37]);
                assert_eq!(frame[37], (original[37] & !1) | expected_bit);
                assert_eq!(&frame[38..], &original[38..]);
                let wire = transport_bytes(&frame, TransmitFormat::Base64Line);
                assert_eq!(wire.last(), Some(&b'\n'));
                assert_eq!(STANDARD.decode(&wire[..wire.len() - 1]).unwrap(), frame);
            }
        }
    }
    #[test]
    fn base64_transport_is_single_line_padded_and_backward_compatible() {
        for (raw, encoded) in [
            (b"f".as_slice(), "Zg==\n"),
            (b"fo".as_slice(), "Zm8=\n"),
            (b"foo".as_slice(), "Zm9v\n"),
        ] {
            assert_eq!(
                transport_bytes(raw, TransmitFormat::Base64Line),
                encoded.as_bytes()
            );
            assert_eq!(transport_bytes(raw, TransmitFormat::Raw), raw);
        }
        let raw: Vec<_> = (0..=255).cycle().take(MAX_PACKET).collect();
        let wire = transport_bytes(&raw, TransmitFormat::Base64Line);
        assert_eq!(wire.len(), MAX_WIRE_PACKET);
        assert_eq!(wire.iter().filter(|&&b| b == b'\n').count(), 1);
        assert!(!wire.contains(&b'\r'));
        assert_eq!(STANDARD.decode(&wire[..wire.len() - 1]).unwrap(), raw);
        let original = make_session("tcp-client", "127.0.0.1".into(), 9980);
        let mut legacy = serde_json::to_value(&original.config).unwrap();
        legacy.as_object_mut().unwrap().remove("transmitFormat");
        assert_eq!(
            serde_json::from_value::<ConnectionConfig>(legacy.clone())
                .unwrap()
                .transmit_format,
            TransmitFormat::Raw
        );
        legacy["transmitFormat"] = serde_json::json!("unknown");
        assert!(serde_json::from_value::<ConnectionConfig>(legacy).is_err());
    }
    #[tokio::test]
    async fn base64_tcp_full_frames_decode_exactly_and_replay_is_not_double_encoded() {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (server, _) = listener.accept().await.unwrap();
        let mut session = make_session("tcp-server", "127.0.0.1".into(), 0);
        Arc::get_mut(&mut session).unwrap().config.transmit_format = TransmitFormat::Base64Line;
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        let sink = EventSink::Test(sender);
        let task = tokio::spawn(tcp_peer(sink.clone(), session.clone(), server));
        event(&mut events, "peer-open").await;
        let template: serde_json::Value =
            serde_json::from_str(include_str!("../../src/pma8t/template.json")).unwrap();
        let req: BuildRequest = serde_json::from_value(
            serde_json::json!({"fields":template["fields"], "variables":template["variables"]}),
        )
        .unwrap();
        let packet = packet::build(&req).unwrap();
        assert_eq!(packet.bytes.len(), 13944);
        assert_eq!(packet.bytes[23], 10);
        let mut reader = BufReader::new(client);
        let mut replay = vec![];
        for index in 0..2 {
            let mut original = packet.bytes.clone();
            original[35] = index;
            write_with_spans(&sink, &session, &original, "", Some(&packet.spans), None)
                .await
                .unwrap();
            let sent = event(&mut events, "tx").await;
            let mut line = vec![];
            tokio::time::timeout(Duration::from_secs(3), reader.read_until(b'\n', &mut line))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(line.len(), 18593);
            assert_eq!(sent.bytes, line);
            assert_eq!(sent.packet_bytes.as_ref().unwrap(), &original);
            assert_eq!(sent.spans.as_ref().unwrap().len(), packet.spans.len());
            assert_eq!(STANDARD.decode(&line[..line.len() - 1]).unwrap(), original);
            assert_eq!(sent.tx_bytes, (u64::from(index) + 1) * 18593);
            replay = sent.bytes;
        }
        write_wire(&sink, &session, &replay, "", None, None)
            .await
            .unwrap();
        let sent = event(&mut events, "tx").await;
        let mut line = vec![];
        tokio::time::timeout(Duration::from_secs(3), reader.read_until(b'\n', &mut line))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(line, replay);
        assert!(sent.packet_bytes.is_none());
        assert!(sent.spans.is_none());
        assert_eq!(sent.tx_bytes, 3 * 18593);
        session.cancel.cancel();
        task.await.unwrap().unwrap();
    }
    #[tokio::test]
    async fn base64_udp_enforces_encoded_size_and_raw_size_limit() {
        let mut session = make_session("udp", "127.0.0.1".into(), 9980);
        Arc::get_mut(&mut session).unwrap().config.transmit_format = TransmitFormat::Base64Line;
        let (sender, _) = tokio::sync::mpsc::unbounded_channel();
        let sink = EventSink::Test(sender);
        assert!(write(&sink, &session, &vec![0; 49131], "")
            .await
            .unwrap_err()
            .contains("65507"));
        assert!(write(&sink, &session, &vec![0; MAX_PACKET + 1], "")
            .await
            .unwrap_err()
            .contains("1 MiB"));
        assert!(write(&sink, &session, &[], "").await.is_err());
        assert_eq!(session.tx.load(Ordering::Relaxed), 0);
    }
    #[tokio::test]
    async fn tcp_loopback_framing_reply_broadcast_and_cancel() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (server, _) = listener.accept().await.unwrap();
        let session = make_session("tcp-server", "127.0.0.1".into(), 0);
        let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
        let sink = EventSink::Test(sender);
        let task = tokio::spawn(tcp_peer(sink.clone(), session.clone(), server));
        event(&mut receiver, "peer-open").await;
        client.write_all(&[0xaa]).await.unwrap();
        client.write_all(&[1, 13, 10, 3, 13, 10]).await.unwrap();
        assert_eq!(
            event(&mut receiver, "rx").await.bytes,
            vec![0xaa, 1, 13, 10]
        );
        let mut reply = [0; 2];
        tokio::time::timeout(Duration::from_secs(3), client.read_exact(&mut reply))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(reply, [0xbb, 2]);
        assert_eq!(event(&mut receiver, "rx").await.bytes, vec![3, 13, 10]);
        write(&sink, &session, &[7, 8], "").await.unwrap();
        client.read_exact(&mut reply).await.unwrap();
        assert_eq!(reply, [7, 8]);
        session.cancel.cancel();
        tokio::time::timeout(Duration::from_secs(3), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(session.writers.read().await.is_empty());
        assert!(write(&sink, &session, &[1], "").await.is_err());
        assert_eq!(session.rx.load(Ordering::Relaxed), 2);
        assert_eq!(session.tx.load(Ordering::Relaxed), 2);
    }
    #[tokio::test]
    async fn udp_loopback_reply_and_size_limit() {
        let receiver = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let socket = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let session = make_session(
            "udp",
            "127.0.0.1".into(),
            receiver.local_addr().unwrap().port(),
        );
        *session.udp.write().await = Some(socket.clone());
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        let sink = EventSink::Test(sender);
        let spans = vec![packet::Span {
            id: "signal".into(),
            name: "信号".into(),
            offset: 0,
            length: 2,
            children: vec![],
            unit_length: None,
        }];
        write_with_spans(&sink, &session, &[0xaa, 1], "", Some(&spans), None)
            .await
            .unwrap();
        let sent = event(&mut events, "tx").await;
        assert_eq!(sent.bytes, vec![0xaa, 1]);
        assert_eq!(sent.spans.unwrap()[0].id, "signal");
        let mut buffer = [0; 16];
        let (n, source) = receiver.recv_from(&mut buffer).await.unwrap();
        assert_eq!(&buffer[..n], &[0xaa, 1]);
        receiver.send_to(&[0xaa, 1], source).await.unwrap();
        let (n, peer) = socket.recv_from(&mut buffer).await.unwrap();
        receive(&sink, &session, &peer.to_string(), buffer[..n].to_vec()).await;
        let (n, _) = receiver.recv_from(&mut buffer).await.unwrap();
        assert_eq!(&buffer[..n], &[0xbb, 2]);
        assert_eq!(event(&mut events, "rx").await.bytes, vec![0xaa, 1]);
        assert!(write(&sink, &session, &vec![0; 65508], "").await.is_err());
        assert_eq!(session.tx.load(Ordering::Relaxed), 2);
    }
    #[test]
    fn sent_layout_matches_dynamic_packet_bytes() {
        let request: BuildRequest = serde_json::from_value(serde_json::json!({
            "fields": [
                {"id":"seq", "name":"序号", "kind":"string", "value":"${seq}"},
                {"id":"signal", "name":"信号", "kind":"u16", "value":"4660", "endian":"be"}
            ]
        }))
        .unwrap();
        let payload = Payload {
            mode: "builder".into(),
            value: "".into(),
            encoding: "utf-8".into(),
            escape: false,
            suffix: "0D 0A".into(),
            packet: request,
        };
        let (first, first_spans) = prepared_payload(&payload, 9).unwrap();
        let (second, second_spans) = prepared_payload(&payload, 1000).unwrap();
        assert_eq!(first, vec![b'9', 0x12, 0x34, 13, 10]);
        assert_eq!(first_spans.unwrap()[1].offset, 1);
        assert_eq!(second, vec![b'1', b'0', b'0', b'0', 0x12, 0x34, 13, 10]);
        assert_eq!(second_spans.unwrap()[1].offset, 4);
    }
    #[test]
    fn raw_payload_encoding_suffix_and_escape() {
        let mut p = Payload {
            mode: "text".into(),
            value: "Hi\\r\\n".into(),
            encoding: "utf-8".into(),
            escape: true,
            suffix: "00".into(),
            packet: BuildRequest::default(),
        };
        assert_eq!(payload_bytes(&p, 0).unwrap(), b"Hi\r\n\0");
        p.value = "\\q".into();
        assert!(payload_bytes(&p, 0).is_err());
        p.mode = "hex".into();
        p.value = "AA 55".into();
        assert_eq!(payload_bytes(&p, 0).unwrap(), vec![0xaa, 0x55, 0]);
    }
    #[tokio::test]
    async fn connection_probe_tests_tcp_udp_listener_and_kafka_validation() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accept = tokio::spawn(async move {
            let _ = listener.accept().await;
        });
        let mut tcp = make_session("tcp-client", "127.0.0.1".into(), addr.port())
            .config
            .clone();
        tcp.replies.clear();
        assert!(test_connection(tcp.clone())
            .await
            .unwrap()
            .contains("TCP 连接成功"));
        accept.await.unwrap();

        let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = closed.local_addr().unwrap();
        drop(closed);
        tcp.port = closed_addr.port();
        tcp.timeout_ms = 300;
        assert!(test_connection(tcp)
            .await
            .unwrap_err()
            .contains("TCP 连接失败"));

        let mut kafka = make_session("kafka", String::new(), 0).config.clone();
        kafka.kafka_brokers = "127.0.0.1:9092".into();
        kafka.kafka_topic = "Test".into();
        kafka.kafka_security_protocol = SecurityProtocol::SaslPlaintext;
        kafka.kafka_username = "admin".into();
        kafka.kafka_password.clear();
        assert!(test_connection(kafka)
            .await
            .unwrap_err()
            .contains("用户名和密码"));

        let mut udp = make_session("udp", "127.0.0.1".into(), 9000).config.clone();
        udp.replies.clear();
        udp.local_port = 0;
        assert!(test_connection(udp).await.unwrap().contains("UDP"));

        let mut server = make_session("tcp-server", "127.0.0.1".into(), 9000)
            .config
            .clone();
        server.replies.clear();
        server.local_port = 0;
        assert!(test_connection(server).await.unwrap().contains("监听"));
    }
    #[test]
    fn kafka_brokers_and_topic_validation_covers_cluster_ipv6_and_invalid_inputs() {
        let mut cfg = make_session("kafka", String::new(), 0).config.clone();
        cfg.kafka_brokers = "10.0.0.1:9092, 10.0.0.2:9092，[::1]:9093".into();
        cfg.kafka_topic = "train.signals_v1-a8s".into();
        assert_eq!(
            parse_kafka_brokers(&cfg).unwrap(),
            vec!["10.0.0.1:9092", "10.0.0.2:9092", "[::1]:9093"]
        );
        assert!(validate_kafka_topic(&cfg.kafka_topic).is_ok());

        cfg.kafka_brokers.clear();
        cfg.host = "127.0.0.1".into();
        cfg.port = 9092;
        assert_eq!(parse_kafka_brokers(&cfg).unwrap(), vec!["127.0.0.1:9092"]);

        for bad_broker in [
            "",
            "127.0.0.1",
            "http://127.0.0.1:9092",
            "127.0.0.1:0",
            "::1:9092",
        ] {
            cfg.kafka_brokers = bad_broker.into();
            cfg.host.clear();
            cfg.port = 0;
            assert!(parse_kafka_brokers(&cfg).is_err(), "{bad_broker}");
        }
        for bad_topic in ["", ".", "..", "topic/name", "topic space"] {
            assert!(validate_kafka_topic(bad_topic).is_err(), "{bad_topic}");
        }
    }
    #[test]
    fn kafka_signals_payload_preserves_defaults_applies_dynamic_rules_and_formats_train_and_project(
    ) {
        let initial = serde_json::json!({
            "packKey": "0",
            "signals": {
                "30000811050": "0",
                "30000404610": "0.00",
                "30001201760": "3.0.1.10",
                "33330413850": "3016"
            },
            "time": 0,
            "train_id": "00001",
            "p_id": "A8S"
        });
        let payload: Payload = serde_json::from_value(serde_json::json!({
            "mode": "kafka-signals",
            "value": initial.to_string(),
            "encoding": "utf-8",
            "escape": false,
            "suffix": "",
            "packet": {
                "fields": [],
                "variables": { "trainNumber": "39", "p_id": "A8S" },
                "generators": [{
                    "id": "33330413850",
                    "name": "动态转速",
                    "fieldId": "payload",
                    "kind": "u16",
                    "defaultValue": "3016",
                    "rule": { "mode": "function", "code": "return 3000 + index * 10;" }
                }]
            }
        }))
        .unwrap();
        let (first_bytes, first_spans) = prepared_iteration(&payload, 1, 0, 0).unwrap();
        assert!(first_spans.is_some_and(|s| s.is_empty()));
        let first: serde_json::Value = serde_json::from_slice(&first_bytes).unwrap();
        let ts = first["time"].as_i64().unwrap();
        assert!(ts > 1_700_000_000_000);
        assert_eq!(first["packKey"].as_str().unwrap(), ts.to_string());
        assert_eq!(first["train_id"], "00039");
        assert_eq!(first["p_id"], "A8S");
        assert_eq!(first["signals"]["30000811050"], "0");
        assert_eq!(first["signals"]["30000404610"], "0.00");
        assert_eq!(first["signals"]["30001201760"], "3.0.1.10");
        assert_eq!(first["signals"]["33330413850"], "3000");

        let (second_bytes, _) = prepared_iteration(&payload, 2, 3, 1500).unwrap();
        let second: serde_json::Value = serde_json::from_slice(&second_bytes).unwrap();
        assert_eq!(second["signals"]["33330413850"], "3030");
        assert_eq!(second["signals"]["30001201760"], "3.0.1.10");
    }
}
