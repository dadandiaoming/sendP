# NiFi ListenTCP 接入：Base64 单行发送

## 1. 发送格式

SendP 在通信地址中选择“NiFi · Base64 单行 + LF”。一个项目内可以为不同地址选择不同封装；已有地址缺少该属性时继续使用原始字节。地址正在运行时不能修改，先停止对应任务并关闭连接。

发送顺序：构造完整原始报文（包含动态时间、长度、CRC、包尾及用户配置的报文后缀）→ 标准 Base64 编码（使用 +/ 字母表和 = 补位，无中间折行）→ 仅在编码结果末尾追加一个 LF 字节 0A → TCP 写入。每轮发送重新构造、重新编码，广播向各客户端写同一行。

```text
原始：AA AB AC … 00 00 00 0B 0A 00 … CRC BA BB BC
网络：Base64(上述完整字节) + 0A
```

Base64 文本本身不会包含 CR/LF，原始报文内部的 0A 不再被 ListenTCP 识别成分隔符。内置 PMA8T 默认报文长度 13944 B，编码后为 18592 个 ASCII 字节，加 LF 为 18593 B。一般计算式为 `4 × ceil(原始长度 / 3) + 1`。

不需要在报文模板中再追加换行来实现此封装。手动发送界面的“追加结尾”属于原始报文，会在 Base64 内部，独立于外层自动追加的 LF。CRC 和长度只针对原协议字节，不包含 Base64 文本和外层 LF。

## 2. SendP 操作

1. 打开项目 → 设置 → 通信地址，选择对应地址。
2. 通信协议选择 TCP 客户端，目标主机填写 NiFi 主机，端口填写 9980（以实际 ListenTCP 为准）。
3. “发送封装”选择“NiFi · Base64 单行 + LF”。配置自动保存，工作区导出/导入保留该属性。
4. 回到控制台，用例选择此地址并启动。手动单次、周期发送及自动回复也使用该地址封装。
5. 动态报文预览和导出 .bin 保持原始字节。控制台的信号表、曲线和“最近实际报文（封装前）”解读实际发送的原始字节；通信日志和 TX 字节/速率计数为真正写入网络的 Base64 加 LF。
6. 回放通信日志时重发已记录的网络字节，不重复 Base64 编码；回放不生成新的动态时间或结构化信号样帧。

该选项只封装发送，不自动解码接收内容。UDP 也可封装，但当前 NiFi ListenTCP 必须使用 TCP 客户端地址；UDP 的 65507 B 上限按编码后长度检查。

## 3. NiFi 流程

```text
ListenTCP → EncodeContent → 原有处理链（例如 PublishKafka → Flink）
```

ListenTCP 保持当前按行接收：

| 属性                       | 设置                                                               |
| -------------------------- | ------------------------------------------------------------------ |
| Port                       | 9980，与 SendP 目标端口一致                                        |
| Receive Buffer Size        | 当前 65507 B 可容纳默认 18593 B 单行；若报文变大，须大于最长编码行 |
| Max Batch Size             | 1，确保每个 FlowFile 对应一帧编码数据                              |
| Character Set              | UTF-8，Base64 为 ASCII 字符子集                                    |
| Batching Message Delimiter | 保持默认；它用于批量合并，不用于识别二进制协议                     |

新增 EncodeContent：Mode 选择 **Decode**，Encoding 选择 **Base64**。将 success 连至原来的下游，将 failure 连至错误记录或隔离队列。不要将 Base64 文本直接交给现有 Java 二进制解析器，也不要将解码后的二进制内容转换成 UTF-8 文本再编码。

此流程使后续接收到的内容恢复为原始的 `AA AB AC ... BA BB BC`，原字段偏移、列车号、车厢号、时间和信号定义保持不变。若当前下游还做其他拆分或编码转换，需要移除与此一帧一 FlowFile 约定冲突的步骤。

参考：[ListenTCP 官方说明](https://nifi.apache.org/components/org.apache.nifi.processors.standard.ListenTCP/)、[EncodeContent 官方说明](https://nifi.apache.org/components/org.apache.nifi.processors.standard.EncodeContent/)。官方组件页随版本更新；以部署版本显示的 Mode/Encoding 选项为准。

## 4. 联调检查

- 先发送一帧：ListenTCP 输出长度应为编码文本长度（处理器是否保留行终止符以实际内容为准）；EncodeContent success 输出应为 13944 B，首三字节 AA AB AC，末三字节 BA BB BC。
- 比较解码后完整字节与该次发送的原始报文；不要用不同时刻的动态预览做全字节相等比较。
- 连续发送多帧，检查每个 FlowFile 恢复一帧，并确认原始偏移 23 的 0A、时间与信号中的 0A 都保留。
- 查看 NiFi failure 队列与后端解析日志，确认没有把编码文本当作原始报文读取。

当前已通过真实本机 TCP 回环验证单行边界、整帧无损解码、连续帧、事件字节/信号位置和回放；尚未连接实际 NiFi 实例及用户的 Kafka/Flink 链路。

## 5. 若保持原始 TCP 二进制

标准 ListenTCP 的按行接收与此二进制协议不匹配。可开发自定义 NiFi 接收 Processor，或在 NiFi 前增加二进制组帧网关。两者均需每个 TCP 连接独立缓存：定位 AA AB AC → 等待至少 35 B → 读取偏移 33–34 的大端载荷长度 L → 等待 L+40 B → 校验指定位置的 BA BB BC 和已确认的 CRC → 输出一帧并继续处理剩余字节。不要仅扫描包尾，因为载荷也可能包含该序列。

半包继续等待；多帧一次读到时循环提取；异常长度、超时残帧、包尾或校验失败需要有界缓存、错误记录及重新同步。当前 CRC 仍为手填占位，未确认算法前不能假定其校验正确。

网关组好帧后可将完整二进制作为 HTTP 请求体或 Kafka 消息交给 NiFi。这样发送端保持原始 TCP 协议，网关到 NiFi 的传输边界由 HTTP/Kafka 提供，报文内容保持不变。仅在现有 ListenTCP 后追加 SplitContent 等处理器不能可靠恢复已经按换行切开的原始流。
