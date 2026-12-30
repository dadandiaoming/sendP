use crate::network::ConnectionConfig;
use kafka::producer::{Producer, Record as PlainRecord, RequiredAcks};
use rskafka::{
    client::{
        partition::{Compression, PartitionClient, UnknownTopicHandling},
        Client, ClientBuilder, Credentials, SaslConfig,
    },
    record::Record,
};
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SecurityProtocol {
    #[default]
    Plaintext,
    SaslPlaintext,
}

pub struct SaslProducer {
    client: Client,
    partitions: Vec<(i32, tokio::sync::OnceCell<PartitionClient>)>,
    next: AtomicUsize,
}

#[derive(Clone)]
pub enum KafkaSender {
    Plain(Arc<Mutex<Producer>>),
    Authenticated(Arc<SaslProducer>),
}

impl KafkaSender {
    pub async fn connect(hosts: Vec<String>, config: &ConnectionConfig) -> Result<Self, String> {
        if config.kafka_security_protocol == SecurityProtocol::SaslPlaintext {
            let credentials =
                Credentials::new(config.kafka_username.clone(), config.kafka_password.clone());
            let client = ClientBuilder::new(hosts)
                .backoff_config(rskafka::BackoffConfig {
                    deadline: Some(Duration::from_millis(config.timeout_ms / 2)),
                    ..Default::default()
                })
                .sasl_config(SaslConfig::Plain(credentials))
                .build()
                .await
                .map_err(|e| format!("Kafka SASL/PLAIN 连接失败：{e}"))?;
            let topic = client
                .list_topics()
                .await
                .map_err(|e| format!("读取 Kafka Topic 失败：{e}"))?
                .into_iter()
                .find(|topic| topic.name == config.kafka_topic && !topic.partitions.is_empty())
                .ok_or("Kafka Topic 不存在或无可用分区")?;
            return Ok(Self::Authenticated(Arc::new(SaslProducer {
                client,
                partitions: topic
                    .partitions
                    .into_iter()
                    .map(|id| (id, Default::default()))
                    .collect(),
                next: AtomicUsize::new(0),
            })));
        }
        let timeout = Duration::from_millis(config.timeout_ms);
        let producer = tokio::task::spawn_blocking(move || {
            Producer::from_hosts(hosts)
                .with_required_acks(RequiredAcks::One)
                .with_ack_timeout(timeout)
                .create()
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Kafka 连接失败：{e}"))?;
        Ok(Self::Plain(Arc::new(Mutex::new(producer))))
    }

    pub async fn send(self, topic: String, value: Vec<u8>) -> Result<(), String> {
        match self {
            Self::Plain(producer) => tokio::task::spawn_blocking(move || {
                producer
                    .lock()
                    .map_err(|_| "Kafka 连接无效".to_owned())?
                    .send(&PlainRecord::from_value(&topic, value.as_slice()))
                    .map_err(|e| format!("Kafka 发送失败：{e}"))
            })
            .await
            .map_err(|e| e.to_string())?,
            Self::Authenticated(producer) => {
                let index =
                    producer.next.fetch_add(1, Ordering::Relaxed) % producer.partitions.len();
                let (id, cell) = &producer.partitions[index];
                let partition = cell
                    .get_or_try_init(|| {
                        producer
                            .client
                            .partition_client(topic, *id, UnknownTopicHandling::Error)
                    })
                    .await
                    .map_err(|e| format!("Kafka 分区连接失败：{e}"))?;
                partition
                    .produce(
                        vec![Record {
                            key: None,
                            value: Some(value),
                            headers: Default::default(),
                            timestamp: rskafka::chrono::DateTime::from_timestamp_millis(
                                time::OffsetDateTime::now_utc()
                                    .unix_timestamp_nanos()
                                    .div_euclid(1_000_000) as i64,
                            )
                            .ok_or("Kafka 时间戳超出范围")?,
                        }],
                        Compression::NoCompression,
                    )
                    .await
                    .map(|_| ())
                    .map_err(|e| format!("Kafka 发送失败：{e}"))
            }
        }
    }
}
