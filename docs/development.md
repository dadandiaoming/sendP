# SendP 开发文档

版本：0.1.0　日期：2026-12-01

## 1. 技术栈与环境

- 桌面容器与 IPC：Tauri 2。
- 后端：Rust 2021、Tokio、tokio-util CancellationToken、socket2、Serde、encoding_rs、time。
- 前端：React 19、TypeScript、Vite 6、Lucide 图标。
- 测试：Rust 单元/本地回环测试、Vitest 配置校验。
- 文件导出：Rust 调用 tauri-plugin-dialog 原生保存对话框；用户选定路径后写文件。
- WebSocket：tokio-tungstenite 客户端，native-tls 使用系统证书信任链；发送 JSON UTF-8 文本消息。

安装 Node.js 22+、Rust stable、对应平台的编译工具与 WebView 依赖。Rust 依赖的实际 MSRV 以 Cargo.lock 锁定版本为准，推荐直接使用当前 stable。首次安装需要访问 npm、crates.io 和相关静态下载站点。

```sh
npm install
npm run tauri dev
```

前端开发服务器固定为 127.0.0.1:1420，与 tauri.conf.json 的 devUrl 一致。`npm run dev` 可运行项目和用例界面。报文构造、桌面文件保存和网络操作需要 Tauri。

## 2. 项目结构

WebSocket 配置使用 `protocol: "websocket"` 与 `websocketUrl`，路径/查询参数随握手发送，TCP 分帧和本地绑定选项不参与 WebSocket 连接。`SendCase.jsonText` 存在时使用 JSON 模式，经语法与1 MiB上限校验后构造 `Payload { mode: "json", value }`，不会调用二进制模板构造器。JSON 格式化仅处理词法空白，不将数值转换后重新序列化。Rust 对 JSON 再次校验，保留原文并发送 WebSocket Text 帧；接收按消息边界发出网络事件，控制帧不计入消息计数。JSON TX/RX 使用有界文本缓存显示，最近发送值与历史不依赖二进制 spans。停止、发送失败和超时均可取消；有限次数任务在结束前最多等待一次配置的接收超时，避免最后一条响应因立即关连接丢失。`wss` 不跳过证书验证，当前不支持自定义认证头、证书或 WebSocket 服务端。

```text
src/
  main.tsx           React 入口
  App.tsx            页面路由、工作区、工作台、模板、连接配置与 IPC
  ProjectPicker.tsx  启动项目选择、创建与状态卡片
  ProjectSettings.tsx 项目概况、地址专用设置与完成检查
  projectWorkflow.ts 创建独立配置、旧项目隔离与配置就绪检查
  ProjectConsole.tsx 当前项目的发送菜单、用例与地址实际值
  CaseSignalCharts.tsx 用例/地址选择、数值折线、布尔阶梯图和采样明细
  signalTrace.ts     结构化 TX 快照池、按需解码、断流和数值边界
  signalCharts.css   信号图表布局、响应式和滑块样式
  multiCaseRunner.ts 多地址执行组、独立子任务与汇总状态
  sceneMotion.ts    转场方向、弹簧采样、矩阵接续与事务控制器
  useSceneTransition.ts 原生/DOM 快照、菜单轨迹、取消和焦点
  sceneMotion.css   平滑页面过渡、菜单标记、减少动态效果样式
  workflow.css      双区域布局、菜单和页面切换动画
  projectModel.ts    项目用例模型、默认载荷覆盖、实际字节解码
  caseRunner.ts      可注入 IPC 的用例生命周期与运行快照
  useCaseRuntime.ts  Tauri 事件订阅和控制台定时刷新
  PacketControls.tsx 有序字段引用和时间偏移控件
  FieldValueEditor.tsx 字段值、变量默认值和用例变量绑定
  fieldVariables.ts  变量引用识别和字段默认值更新
  Pma8tSignalEditor.tsx 全量信号筛选、分页与原始值修改
  pma8tSignals.ts     大端整数读写和共享布尔位更新
  pma8t/             由源工作簿生成的模板、信号元数据与导入摘要
  WorkbenchCharts.tsx 报文字节分布和 TX/RX 速率图
  workbenchChartData.ts 顶层字段图段和整秒流量采样
  packetEditor.ts    层级导航、字段树更新与 HEX 字节定位
  packetEditor.test.ts 字段作用域与 HEX 定位回归测试
  styles.css         设计 token、工作台布局、响应式与焦点样式
  types.ts           前端模型、默认模板、运行时导入校验
  types.test.ts      配置/模板校验测试
src-tauri/
  Cargo.toml         Rust 依赖
  tauri.conf.json    应用窗口、Vite、CSP、打包配置
  capabilities/     主窗口权限
  src/lib.rs         Tauri commands 注册、导出 JSON 或二进制报文
  src/main.rs        桌面入口
  src/packet.rs      报文构造引擎和校验算法
  src/framing.rs     TCP 接收分帧
  src/network.rs     TCP/UDP、生命周期、发送任务、自动回复、回放
  src/*              内嵌 Rust 测试模块
```

## 3. 架构

```mermaid
flowchart LR
    UI[React 工作台] -->|invoke: 配置与发送请求| IPC[Tauri Commands]
    IPC --> BUILD[Rust 报文引擎]
    IPC --> NET[Tokio 网络管理器]
    NET --> TCP[TCP 客户端 / 服务端]
    NET --> UDP[UDP Socket]
    TCP --> FRAME[按连接分帧]
    UDP --> EVENTS[network-event]
    FRAME --> EVENTS
    NET --> EVENTS
    EVENTS --> UI
    UI --> STORE[WebView localStorage]
    IPC --> DIALOG[系统保存对话框]
```

前端不直接访问 socket，也不计算一套独立 CRC。预览和发送共用 Rust 构造器。每个连接持有独立的取消令牌、TCP writer 映射、UDP socket 与累计计数；连接取消后释放 writer 和 UDP 引用。发送任务持有子取消令牌，主连接关闭会停止任务。

Rust 通过小型 JSON 事件报告连接变化和收发记录。当前面向交互式调试，不适合持续大流量；高吞吐版本应改为批量 Channel、背压和虚拟列表。Tauri 官方同样建议高频流使用 Channel，参见下方参考。

## 4. 数据模型

JSON 使用 camelCase；字段与模板引用使用 UUID。下面是完整字段示例：

```json
{
  "id": "payload",
  "name": "数据",
  "kind": "string",
  "value": "${message}",
  "enabled": true,
  "endian": "le",
  "encoding": "utf-8",
  "size": null,
  "pad": 0,
  "truncate": false,
  "repeat": "1",
  "condition": null,
  "children": [],
  "range": [],
  "offset": 0,
  "crc": null
}
```

- kind：hex/file/string、u8/u16/u32/u64、i8/i16/i32/i64、f32/f64、datetime8、length/sum8/xor8/crc16/crc32、group。
- value：字符串。整数可以十进制或 0x 十六进制；HEX 支持空白、下划线、0x 前缀；文件被转成 HEX 内容保存，避免模板依赖外部路径。
- endian：le/be。size 仅对字节类字段和 length 有意义；length 默认输出 2 字节，可设 1/2/4/8；整数宽度由 kind 决定。
- pad：十进制 0..255；当字节数组不足 size 时，padSide=start 在前面填充，padSide=end 在后面填充，缺省为 end。组前补齐会相应移动子字段预览偏移。truncate=false 时超长报错。
- repeat：字符串整数或变量引用，0 表示不输出。先编码、定长处理，再重复；length/CRC 观察到的字节包括重复后的结果。
- condition：例如 `{"variable":"mode","equals":"debug"}`；在编码前求值，未知变量报错。
- children：group 的 Field 数组；每次递归有独立同级引用空间。repeat 对整个 group 结果重复，组内动态值使用相同构造上下文。
- range：同级字段 ID 有序数组；空数组表示前面的所有字段。字段表的顺序决定报文输出顺序。计算范围列表中的顺序决定校验输入顺序，两者分别编辑。
- offset：仅 length 使用，在目标字节数上加偏移；结果仍要满足无符号输出范围。
- crc：`null` 使用预设；或 `{"polynomial":40961,"initial":65535,"xorOut":0,"reflected":true}`。JSON 数值使用十进制；反射模式的 polynomial 是反射后的值。

模板包含 id/name/description/fields/variables；variables 必须是字符串键值对象。工作区版本为 1，包含 connections/templates/activeConnection/activeTemplate，以及可选 projects。导入时校验嵌套结构和活动 ID，再整体替换；不得在活动连接存在时覆盖工作区。

### 4.1 嵌套和条件示例

可以通过界面进入 group 添加子字段，或在完整模板 JSON 中编辑 children。下面给出核心属性，Rust 反序列化时会补全缺省项。前端导入模板时要求完整的 Field 属性，可参考 examples/nested-protocol.json。

```json
[
  { "id": "channel", "name": "通道", "kind": "u8", "value": "${channel}" },
  {
    "id": "sample",
    "name": "采样值",
    "kind": "i16",
    "value": "-100",
    "endian": "be",
    "repeat": "${count}"
  }
]
```

模板变量设置 `{"channel":"1","count":"3"}`，group 最终输出 `01 FF 9C FF 9C FF 9C`。如字段 condition 为 `{"variable":"channel","equals":"2"}`，channel=1 时不输出该字段。

### 4.2 引擎执行顺序

1. 读取一次当前时刻。复制用户变量并覆盖内置 seq/timestamp/random。
2. 检查同级字段 ID 唯一性与结构限制。
3. 按输出顺序解析字段；按需递归解析 range 引用，缓存已生成结果。
4. visiting 集合检测依赖循环，携带字段名返回错误。
5. 检查 enabled/condition，展开变量，生成字段基础字节。
6. 按需固定长度填充或截断，再执行 repeat。
7. 汇总最终 bytes 与分层 spans。追加结尾后生成大写 HEX。

随机值和时间戳每次构造更新；同一次构造中的引用缓存保证校验与最终输出一致。周期任务每次重新构造；回放不重新构造。不要用 JS Number 输入超过安全整数的报文值，value 使用字符串，Rust i128 解析并验证。

### 4.3 校验预设

| 类型           | 位宽 | Polynomial |    Initial |    Xor out | 反射 |
| -------------- | ---: | ---------: | ---------: | ---------: | ---- |
| CRC16/MODBUS   |   16 |     0xA001 |     0xFFFF |          0 | 是   |
| CRC32/ISO-HDLC |   32 | 0xEDB88320 | 0xFFFFFFFF | 0xFFFFFFFF | 是   |

SUM8 按字节累加并取低 8 位；XOR8 按字节异或。CRC 结果按字段 endian 编码。自定义非反射算法使用正向多项式；reflected 控制逐位移位方向，不另外执行输出位反转。

### 4.4 字段编辑和预览定位

前端以 group ID 路径定位当前字段层级，路径中的每个 ID 只在当前层查找。更新字段时只替换对应分支。复制字段会生成新的同级 ID，组内子 ID 和相对引用保留在各自的作用域。数据结构及工作区 schema 仍为 v1。

Rust 在组的 span 中返回 children 和 unitLength。子字段的 offset 相对于一次组输出的起点。unitLength 是组经填充或截断后、重复前的字节数，组 span 的 length 是重复后的字节数。前端以 unitLength 展开预览中可见的组实例，并将子字段位置裁剪到该实例及祖先组的边界。单个字段表行展示首次实例的实际字节长度。禁用、条件未命中或截断后没有输出的字段不高亮。追加结尾不生成 span。前端最多为前 4096 字节计算定位。

### 4.6 分段日期时间字段

`kind: "datetime8"` 使用可选的 `datetime` 配置。以下片段展示字段类型和相关配置。完整模板中的通用 Field 属性与其他字段相同。

```json
{
  "kind": "datetime8",
  "datetime": { "offsetMinutes": 480, "millisEncoding": "split100" }
}
```

`datetime` 缺省或为 null 时使用示例中的默认值。偏移范围为 -1439 至 1439 分钟。毫秒编码可选 `split100`、`u16be` 和 `u16le`。前六字节按固定顺序编码年末两位、月、日、时、分、秒。字段输出宽度固定为 8 字节，重复次数和条件输出使用通用字段规则。旧模板可继续省略 `datetime`，工作区仍使用 v1。

`build_with_suffix` 每次调用采样一次 `OffsetDateTime::now_utc()`。构造器把同一时刻传到所有嵌套组，供日期时间字段和内置 Unix 毫秒变量使用。对每个字段单独应用固定 UTC 偏移，毫秒取该时刻的小数部分。编码结果进入字段缓存。CRC 和长度通过原有字段引用机制计算，预览、单次发送与周期发送复用同一构造引擎。`build_at` 支持用固定时刻验证边界和字节结果。

### 4.7 工作台图表

字节分布从 Rust 返回的顶层 spans 读取偏移和长度。组内字段仍可在原字段表和 HEX 预览中访问。图段宽度为字段字节数除以预览总字节数。预览末尾未归属字段的字节绘制为追加结尾。普通序号刷新保留上一份有效预览，编辑模板或改变发送内容后重新生成预览和图表。

前端监听现有 `network-event`，将每个连接的 tx/rx 事件按时间戳汇入 61 个循环槽位。每个槽位保存整秒时间戳和 TX/RX 字节数。控制台及用例详情以约1Hz取样，读取前 60 个完整秒。未结束秒占用额外槽位，日志行的淘汰、筛选和清空独立于速率统计。Canvas 上的实线表示 TX，虚线表示 RX，两个系列使用相同刻度。采样滑块可以按时间查看数值，无需读取 Canvas 像素。

### 4.8 PMA8T 全量模板

预留字段按用户指定样帧发送：19–22 为 `00 00 00 0B`，23 为 `0A`，24 为 `00`。模板使用大端 u32 值 11 和两个 u8 值 10、0。根属性 `pmaHeaderRevision: 1` 标记该修订。读取或导入缺少此标记的 PMA8T 模板时，修订已知包头字段并保留载荷、变量及其他配置；后续用户编辑这些字段后可正常保存。前端迁移函数为 `migratePma8tTemplate`。

项目号字段固定 6 字节，前补零字节。例如 PMA8T 为 `00 50 4D 41 38 54`。列车号字段由两个固定零字节和四个 ASCII 数字组成，数字不足四位时前补 ASCII 0（十进制补齐字节 48）。输入 3 或 0003 均输出 `00 00 30 30 30 33`。读取或导入旧 PMA8T 模板时自动修正尚未显式设置方向的项目号与列车号字段，保留已有变量和载荷。

`scripts/generate_pma8t.py` 通过 openpyxl 读取用户工作簿的「全量表」。脚本生成 `src/pma8t/template.json`、`signals.json` 和 `summary.json`。摘要包含源文件 SHA-256、初始化策略、空白或不可解析默认值的行号以及默认位冲突列表。更新模板时在安装 openpyxl 的 Python 环境中运行脚本，并核对摘要和样帧。

模板将 13904 字节载荷作为一个 HEX 字段，避免将二万多条信号全部放入通用字段列表。独立信号编辑器按整帧偏移减 35 访问载荷。整数用 DataView 大端读写。布尔位采用掩码写入，保留同一字节的其他位。类型范围验证后，修改结果写回模板的 HEX 字段。时间和长度通过 Rust 通用构造器生成。CRC 保留显式手填占位，等待参数确认。

全量信号面板使用带组件名前缀的 React key；独立模板变量面板已移除，默认值统一在字段属性编辑。信号元数据按需载入，界面每页显示 30 条。筛选和勾选使用界面局部状态，发送载荷始终保持完整。默认值由内置初始模板载荷按实际字节和位读取，发送值取当前模板载荷。逐项恢复采用与修改相同的掩码写入，全部恢复覆盖载荷前要求确认。新安装直接包含预设，已有 v1 工作区在未包含预设 ID 且模板数未达到 100 时补充预设。用户模板数据保留。模板库的「PMA8T 全量模板」按钮可生成新的独立副本。导入导出的 profile 标识 `pma8t-v08` 用于显示专用编辑器。可单独导入 examples/pma8t-full-v08.json。

## 5. IPC 接口

Tauri invoke 顶层参数名使用 camelCase，示例 `invoke('send_once', { id, peer, payload })`。错误返回字符串，界面显示通知或预览错误。

| Command          | 参数                               | 返回                                                    |
| ---------------- | ---------------------------------- | ------------------------------------------------------- |
| build_packet     | request: BuildRequest, suffix 可选 | Packet { bytes, hex, spans }，追加结尾计入 bytes 和 hex |
| preview_payload  | payload, sequence                  | number[]；包含追加结尾                                  |
| next_sequence    | 无                                 | 下一个进程级序号                                        |
| open_connection  | config: ConnectionConfig           | null；异步事件给出就绪/失败                             |
| close_connection | id                                 | null；取消任务并等待主网络任务退出                      |
| send_once        | id, peer, payload                  | null；成功表示网络写入完成                              |
| start_job        | request: JobRequest                | null；后台任务独立运行                                  |
| stop_job         | id                                 | null；发出取消信号                                      |
| export_packet    | bytes: number[]                    | 保存的 .bin 路径或 null，长度为 1 字节至 1 MiB          |
| export_document  | name, content                      | 用户保存路径或 null（取消）                             |

BuildRequest：`{ fields, variables, sequence }`。

Payload：`{ mode, value, encoding, escape, suffix, packet }`；mode=builder/text/hex/file，suffix 为 HEX。

JobRequest：`{ id, peer, payload, count, intervalMs, frames }`；frames 非空则回放，每项为 `{ bytes, delayMs }`；否则按 payload 循环构造。count=0 表示持续发送。peer 为空代表当前 UDP 配置目标或所有 TCP 客户端。

### 5.1 网络事件

```ts
{
  connectionId: string;
  kind: string;
  peer: string;
  message: string;
  bytes: number[];
  timestamp: number;
  tx: number; rx: number; txBytes: number; rxBytes: number;
  spans?: Span[]; // 结构化 TX 对应本次实际构造的位置，原始回复没有此属性
}
```

事件名 `network-event`，kind 包括 connecting/connected/listening/reconnecting/closed、peer-open/peer-close、tx/rx/error、job-start/job-stop。前端必须先完成 listen 再允许连接，组件卸载时移除监听。日志淘汰不影响后端累计计数。

### 5.2 连接配置

```json
{
  "id": "connection-1",
  "name": "设备",
  "protocol": "tcp-client",
  "host": "127.0.0.1",
  "port": 9000,
  "localHost": "0.0.0.0",
  "localPort": 0,
  "timeoutMs": 5000,
  "reconnect": false,
  "keepAlive": true,
  "framing": {
    "mode": "raw",
    "delimiter": "0D 0A",
    "fixed": 16,
    "offset": 0,
    "width": 2,
    "endian": "le",
    "adjustment": 2
  },
  "replies": [{ "contains": "AA 01", "reply": "AA 02" }]
}
```

服务端使用 localHost/localPort 监听，忽略 host/port；UDP 使用本地绑定和 host/port 目标。IPv6 请用 `::` 或具体 IPv6 本地地址。TCP keepalive 空闲时间设置 30 秒，最终探测行为由操作系统决定。自动重连间隔固定 1 秒。

TCP 分帧 buffer 由每个客户端独立持有。raw 取出当前所有字节；fixed 按固定长度取帧；delimiter 包含分隔符；length 从 offset 起按 width/endian 读值，再加 adjustment 得整帧长度。连接结束残留未完整帧时输出提示，不作为完整 RX。

## 6. 状态与持久化

WebView localStorage key：`sendp.workspace.v1`。每次工作区变更尝试自动保存。损坏配置读取失败时显示告警、加载默认值并暂停覆盖原值，用户可明确启用覆盖。存储满则提示导出。保存模板、连接、项目和用例；活动连接不自动恢复，避免启动时意外发送。

日志和累计统计保留在运行内存，发送历史另行有界持久化；刷新 WebView 会丢失前端会话展示，因此调试时应先断开连接。任务报文使用快照，与编辑状态分离。周期发送由 Rust 执行，界面“暂停显示”仅冻结当前显示记录，不暂停网络接收。

权限仅授予主窗口 core:default，没有前端 shell 或任意文件读写权限。导出路径由原生对话框选择。二进制导出写入预览快照中的原始字节，包含未显示的字节和追加结尾。二进制导入通过文件选择器读取并转换为 HEX。CSP 只允许本地资源和 Tauri IPC，禁止远程脚本。导出的配置和日志可能包含实际业务数据，应按项目数据管理要求保管。

## 7. 开发检查与打包

```sh
npm run build
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
npm run tauri build
```

Rust 测试应覆盖标准 CRC 向量、长度前向引用和循环、溢出和无效编码、重复和条件、分帧半包/粘包及无效帧长。预览定位的回归用例同时验证 Rust 返回的组信息和前端对重复组、截断和追加结尾的定位。网络回环只绑定 127.0.0.1，不依赖外部目标。

产物位于 src-tauri/target/release/bundle。macOS 发布签名和公证、Windows 签名证书、Linux 各发行版依赖需发布时单独配置；仓库不含证书。应用图标源为 assets/sendp.svg，通过 `npm run tauri icon assets/sendp.svg` 生成平台资源；正式发布前补齐平台元数据。

可导入 examples/nested-protocol.json 体验包含条件字段、重复采样、自动长度和 CRC16 的完整模板，该示例同时由前端校验测试和 Rust 构造测试覆盖。

## 8. 后续维护

新字段类型：更新 packet.rs render 分支、types.ts kinds、属性面板、JSON 校验和边界测试。新自动字段必须通过同一个依赖解析器访问引用，避免预览与发送不一致。

新协议：为会话引入 transport 抽象；HTTP/WS 使用独立响应/帧模型，不能套用 TCP 原始块语义。性能版本将事件传输改为批量 Channel，并将大字节流编码为紧凑二进制，配合虚拟列表和背压。

当前 App.tsx 集中管理工作台状态；后续新增大量功能前宜按 ConnectionPanel/PacketBuilder/FieldInspector/TrafficLog 拆分，并将 IPC 生命周期抽成 hook。当前持久化为 schema v1，新增必填字段时需要显式迁移后再校验，不能直接覆盖旧配置。

## 9. 官方参考

- [Tauri 2 安装前提](https://v2.tauri.app/start/prerequisites/)
- [前端调用 Rust Commands](https://v2.tauri.app/develop/calling-rust/)
- [Rust 发送事件与 Channels](https://v2.tauri.app/develop/calling-frontend/)
- [Capabilities 权限模型](https://v2.tauri.app/security/capabilities/)
- [Tauri 配置](https://v2.tauri.app/reference/config/)

## 10. 项目与用例控制台实现

### 10.1 持久化模型与兼容

工作区仍使用 version=1 和原有 localStorage 键，增加可选 projects。旧工作区不需要重新导入；没有项目时保持空列表，启动必须先选择或创建项目。空项目列表是有效配置。完整工作区导出和导入包含 projects，不建立另一份互相脱节的项目存储。

```ts
type Project = {
  id: string;
  name: string;
  description: string;
  templateId: string;
  connectionIds: string[];
  cases: SendCase[];
  configured?: boolean;
};
type SendCase = {
  id: string;
  name: string;
  connectionId: string; // 旧格式与首个目标，保留兼容
  connectionIds?: string[]; // 新用例选择的一个或多个项目地址
  intervalMs: number;
  count: number;
  signals: Record<string, string>;
};
```

signals 只存被勾选信号的字符串覆盖值，不复制 24595 行点表。PMA8T 键为 `pma:源行号`，普通模板键为 `field:字段ID`。projectModel.validateProjects 验证结构、重复 ID 和节奏参数；validateWorkspace 再校验模板和连接引用、用例的所有目标是否属于项目；多地址数组须非空、无重复，首项必须与兼容 connectionId 一致。最多 100 个项目，每个项目 1000 个用例，单用例最多 30000 个覆盖。原有工作区 100 个连接和 100 个模板、64 MiB 导入上限继续生效；实际可保存量受 WebView 存储配额约束，保存失败时界面通知导出备份。

模板或连接的项目引用阻止全局直接删除。解除连接关联前需先改选引用它的用例连接。动态报文编辑绑定当前项目，复制或导入报文会更新该项目的引用，不改写其他项目；删除字段后保存用例时检测遗失覆盖键。工作区导入前同时检查工作台连接和用例执行状态。

### 10.2 载荷构造和取值

`caseSignals()` 将 PMA8T 源元数据或普通模板可编辑叶子字段转换成统一 CaseSignal，按模板数组身份缓存到 React useMemo。PMA8T 元数据继续动态 import，分页渲染 30 条，不在 DOM 中一次放入全部点位。

`buildCasePayload()` 在保存和启动时检查节奏、信号存在性和覆盖取值。PMA8T 每次从 defaultPayload() 建立新 Uint8Array，通过 setSignalValue() 写入各覆盖，写入后逐一读回验证共享字节的别名一致性，再替换模板的 payload 字段。模板保留其包头、动态时间、变量、长度和 CRC 字段；绝不从其他用例或工作台临时载荷继承信号值。普通模板递归替换被选字段的 value，长度和校验字段继续由 Rust 构造器计算。

工作台和用例编辑语义不同：工作台修改的是模板载荷，用例修改的是稀疏覆盖。详情显示草稿/已保存，启动仅使用已保存数据；执行期间禁止编辑该用例。启动前调用 Rust build_packet 检查模板变量、依赖与整体构造，未成功则不打开连接。

### 10.3 生命周期和异步竞争

`CaseRunner` 负责单地址运行逻辑，通过注入 CaseInvoke 调用 Rust；`MultiCaseRunner` 将一个用例拆为多个地址子任务，`useCaseRuntime` 处理事件订阅、生命周期即时刷新与每 500 ms 的流量刷新。App 持有 hook，控制台切换页面隐藏时不销毁运行管理器。

每次启动的会话 ID 为 `case/<projectId>/<caseId>@<connectionId>/<runUuid>`；持久化 caseKey 为 `<projectId>/<caseId>`。原后端仍限制一个会话一个任务，但不同用例用不同会话，因此可并行运行。不能复用原连接配置 ID，否则一个用例停止会影响其他用例。实际地址及本地端口沿用连接快照，操作系统仍会拒绝冲突绑定。

启动过程：构造并校验快照 → 注册等待就绪动作 → open_connection → 等 connected 或 TCP 服务端 peer-open → 移除等待动作并调用 start_job。listening 仅进入等待客户端状态，不能立即发包。首个 peer-open 消费唯一启动动作，重复的 connected/peer-open 不再启动任务。启动次数和间隔从运行快照读取。

停止首先删除等待动作并标记 stopping，再 close_connection。构造返回后、建连返回后和 start_job 返回后均复查状态，连接中停止不会迟发。自然 job-stop 标记 completed 并关闭连接；手动停止标记 stopped；错误终态不被后续正常关闭覆盖。新一轮使用新 runUuid，老事件因匹配不到当前会话 ID 被忽略。构造前可根据 reconnect 重试连接，任务开始后的错误结束该轮。卸载时取消等待与活动连接，不自动恢复任务。

### 10.4 真实 TX 字节和字段位置

Rust `prepared_payload()` 在一次构造中同时获得 bytes 和 spans，使用同一个 sequence、日期时间上下文和后缀。`write_with_spans()` 在网络写入成功后的 TX 事件附带 spans；自动回复、原始文件和回放维持无 spans 事件。旧字段和事件类型不变，新增属性是可选的。

CaseRunner 仅用带 spans 的 TX 更新 lastBytes、lastTxAt 和实际字段定位，普通自动回复仍计入计数，但不会替换信号样帧。每帧字段位置均来自该帧，避免 `${seq}` 变长或条件字段导致预览偏移失效。PMA8T 从实际 payload span 截取载荷后按全量表偏移读取；普通字段按 span、类型、字节序和编码解码，重复结构展示首次实例。未输出和长度不足明确提示，无 TX 显示“—”。运行的信号索引指向启动时定义，模板后续编辑不改变旧帧解释。

### 10.5 图表存储、刷新与限制

每用例执行组按地址保存最近一次 CaseRun；各地址保留最后一帧结构化 TX 字节、受限的信号采样历史、最近 100 条不含 TX/RX 逐帧记录的生命周期事件摘要，以及 61 槽秒级 TX/RX 环形采样。首页聚合当前项目范围，绘制状态数量占比和发送次数前 8 条形图；速率复用 TrafficRateChart，采样窗口为最近 60 个完整秒，空态不生成演示数据。列表可筛状态，排行和事件可以导航到用例。多用例对照只显示所选覆盖，按 30 行分页；详情可查看默认载荷中的任意信号。

计数取真实后端事件，TCP 广播每目标各记一次写入，自动回复也计入 TX，因此 tx 不能直接作为任务迭代次数。任务完成次数见 job-stop 消息。当前不统计业务通过率、ACK 延迟或丢包率。

配置持久化，运行态仅存在内存：单用例重新开始会重置该用例统计；重新打开应用后全部恢复为未运行。没有新增 SQLite 和长期历史。信号曲线实现见下节；运行时间轴、覆盖率、周期偏差和业务应答图表的数据前提见需求文档 7.5，仍为后续规划。

### 10.5.1 按地址保存信号时间序列

CaseRunner 为每个 CaseRun 创建 signalHistory。仅在接到合法结构化 TX 时交给 SignalTracePool：原始 bytes 复制为 Uint8Array，同时保留该帧 spans。整个 CaseRunner 共享约 16 MiB 估算预算（字节、递归 span 元数据及固定对象开销），按入池顺序淘汰较早帧，并设置 truncated 提示。每地址只保留最近 60 秒、最多 600 帧，同一 100 ms 桶保留最后一帧；乱序时间戳不插入。重启用例通过 clear 释放旧历史。此池独立于日志缓存，不是长期数据库。

为避免每次 TX 解码 24595 个点位，保存原始快照，CaseSignalCharts 仅对用户正在观察的最多 8 个信号按需解码，利用 history.revision 更新 memo。actualSignalValue 接受 Uint8Array 或原有 number[]，PMA8T 使用该帧 payload span 与点表偏移，普通模板使用该帧实际 span；使用运行快照中的信号定义和配置值。MultiCaseRunner 仍聚合统计，图表始终选择一个明确子地址，不使用地址交替更新的聚合最后帧。

每信号独立 SVG 与纵轴，BOOLEAN1 用 H/V 阶梯路径，其他数值用折线。缺失点处断线。相邻采样间隔超过 max(1500 ms, 2.5 × 配置间隔, 2.5 × 实测间隔) 时也断线。实测间隔取当前目标地址保留的帧间隔的中位数（偶数取较小者），至少有两个正间隔时才参与计算。曲线结束于最后采样，不外推。超出安全整数范围的整数保留精确 display 字符串，value 为 null；非有限数同样不生成坐标。极端浮点域计算先归一化，避免溢出。

默认横轴适配已有采样，并保留 10/30/60 秒固定窗口。运行时以 now 滚动，终态以最后 TX 为基准，短用例不会被固定 60 秒压缩到边缘。ResizeObserver 依据实际宽度调整 SVG viewBox，900px 窗口采用单列图表。时间滑块共享最近帧索引，支持键盘；明细保留精确字符串且最多显示 30 行。曲线刷新沿用现有约 500 ms 的界面节奏，不增加逐帧动画。

### 10.6 回归测试入口

projectModel.test.ts 验证默认载荷独立性、未选字节保持、布尔别名冲突、越界、普通嵌套覆盖、实际 span 解码、工作区导入导出及失效引用。caseRunner.test.ts 用注入的 IPC 验证连接后启动、服务端等待、重复就绪事件、独立会话、构造期间停止、迟到事件隔离、失败终态、快照锁定和结构化 TX 与普通回复的区别。Rust 网络测试验证动态序号改变长度时 bytes/spans 一致，并通过真实 UDP 回环验证 TX 带出字段位置。

## 11. 项目入口、双区域和多地址升级

### 11.1 路由与配置作用范围

App 启动时 activeProjectId=null，显示 ProjectPicker；不自动进入上次项目。项目选择后同步 activeTemplate 和 activeConnection，未完成配置进入 project，已完成且静态检查通过进入 console。创建采用 createProjectWorkspace，克隆起始模板并生成新 ID，地址集合从空开始。项目配置页负责新增目标地址，不再从全局连接列表直接选取。

配置区路由为 project/connections/workbench/review，发送区为 console/cases/values/events/debug/comparison/history。两区共享 App 持有的网络管理器，改变页面和项目不会销毁任务。ProjectConsole 通过 projectId 和 view 属性限定数据与菜单内容，配置界面不再嵌入控制台。运行行、排行和事件点击进入 cases 详情；设置入口进入项目或指定地址设置，配置地址时通过 ws.activeConnection 恢复被选择的地址。

project.configured 为可选完成标记；资料、地址、报文字段变更标记为 false，自动保存草稿。enterConsole 先静态校验，再在桌面端通过 build_packet 检查，成功后更新标记并切换发送区域。该过程不调用 open_connection。异步检查使用项目请求代次和配置快照比对，防止检查完成后覆盖用户切换的项目或修改后的草稿。浏览器预览只做静态检查，收发按钮保持禁用。

isolateProjectOwnership 对旧项目重复引用的模板、地址做副本隔离，并更新用例目标引用；已选择信号和 caseId 不变，重复运行迁移不会再次复制。复制受原有 100 个模板、100 个地址的配额约束；达到配额的旧共享项需释放配额后再拆分。新项目始终独立，不引用其他项目的地址。导入完整工作区先验证旧格式，再执行隔离。

### 11.2 多地址执行组

caseConnectionIds 将新格式 connectionIds 或旧格式单 connectionId 统一为目标数组。新用例保存两者，connectionId 为首个目标，用于版本兼容；UI 采用复选列表，保存前至少选一个项目地址。

MultiCaseRunner 为每个目标生成 childCaseId=`caseId@connectionId`，再复用 CaseRunner 和 Rust 会话命令。每个地址应用同一份信号覆盖与节奏快照，但各自在实际构造时读取时间并分配 Rust 全局序号，因此动态报文不保证跨地址逐字节相同。每个地址连接成功后才发送，服务端仍等待客户端；单目标失败不取消其他目标。

聚合状态优先展示正在执行的子任务；停止请求覆盖整个组；全部结束后有失败即失败，否则按完成/停止汇总。targets 保留每个地址的状态、原因、计数和最后实际帧，聚合计数为和，流量按同秒相加。最近实际帧默认取 lastTxAt 最大的目标；详情选择具体地址后从该目标的 bytes/spans 与启动信号索引解码。停止期间尚未进入的地址不会继续启动，重启产生新会话 ID，旧事件不影响新执行。生命周期立即刷新，普通 TX/RX 使用定时刷新，避免逐帧重绘整个控制台。

### 11.3 页面动画

顶部workspace-topbar放置“项目配置 / 发送控制台”区域切换和主题选择。useSceneTransition按sceneIntent决定动画目标：area/project选择整个.app-shell（包含菜单与内容）或项目选择页；page只选择.page-scene，侧栏保持稳定。所有导航统一为320 ms的轻微方向位移与淡入，不创建旧页面快照、不复制Canvas或表单，也不生成任何碎片。旧破碎算法和相关CSS已移除。

SceneMotionController管理事务，先读取当前呈现矩阵再取消旧动画，flushSync立即提交目标状态；连续导航通过settleFrames接续到终态，旧事务不能覆盖最新页面。菜单选中标记独立移动，后台任务不随视图切换销毁。窗口变化、滚动或系统“减少动态效果”立即收束过渡；减少动态效果时直接切换。焦点仅在用户未转向其他控件时进入标题。

sceneMotion.test.ts覆盖方向、事务取消和矩阵接续；navigationPreferences.test.ts覆盖动画范围与主题解析。浏览器交互检查覆盖菜单、区域、项目入口/返回和快速连续切换；真实WebView帧率需目标机器验收。

### 11.4 诊断工具移除

App不再提供debug/comparison路由，菜单只保留控制台、用例、信号对照、运行事件、发送历史。删除比对组件、算法、专用测试与CSS，预览不再提供A/B入口；移除手动连接、发送、回放及专用日志队列/状态。用例网络生命周期、事件、速率和历史通过useCaseRuntime与CaseRunner保留；连接编辑锁定依据运行中的用例目标。

SendHistoryPanel保留旧debug/replay来源的读取兼容，展示为旧版记录。结构化历史恢复至当前项目报文模板，原始或动态生成历史恢复至工作台HEX模式；setPage增加preserveMode选项，防止跳转工作台时强制切回builder模式覆盖原始恢复内容。网络引擎通用收发/分帧/任务原语保留，不再有独立通信调试界面。

### 11.5 验证范围

projectWorkflow.test.ts 覆盖独立配置创建、就绪检查、旧共享项目隔离、单/多地址导入兼容及非法目标；multiCaseRunner.test.ts 覆盖多地址启动、汇总、部分失败、整体停止、启动中取消和旧事件隔离；projectViews.test.tsx 通过 React SSR 检查项目入口、独立配置页、各发送菜单和项目数据隔离。SSR 不验证真实点击、WebView 合成动画或网络 IPC；对应桌面人工验收见需求文档第 8 节。

信号曲线回归：signalTrace.test.ts 覆盖真实 TX 筛选、复制字节、分桶替换、乱序过滤、60 秒/600 帧边界、共享预算与释放、动态 span、布尔位、超大整数和断流，以及 CaseRunner 记录与重启。CaseSignalCharts.test.tsx 使用 SSR 检查空态、配置值与实际值分离、结束后采样可见、路径与时间滑块。浏览器交互通过受控 Tauri IPC 事件验证真实 React 渲染与按地址解码，范围见 verification.md，不替代真实设备联调。

## 12. 按地址的发送封装

Connection 增加可选 transmitFormat（raw / base64-line）。旧 JSON 缺省 raw；Rust 使用 serde enum 并拒绝未知值，前端工作区导入同步校验。ProjectSettings 的发送封装下拉框沿用连接运行锁定和本地保存。

network.rs 的 write_with_spans 先检查原始报文 1 MiB 限制，再调用 transport_bytes，以 base64 STANDARD 编码、不折行并追加 LF，然后由 write_wire 执行网络写入。自动回复也经过该封装。start_job 的回放分支直接调用 write_wire，因为 ReplayFrame.bytes 已是网络字节；校验上限允许最大编码帧。UDP 限制在编码之后检查。日期时间与 CRC 仍在 packet 构造阶段计算。

network-event 的 bytes、txBytes 是网络内容及计数；结构化发送保留 spans，编码导致网络字节不同于原始报文时额外携带 packetBytes。spans 指向 packetBytes（无该属性时指向 bytes）。CaseRunner 用 packetBytes ?? bytes 更新最近帧与采样池，Traffic 仍用网络 bytes。App不再保留独立调试网络日志队列。预览及.bin导出使用未封装报文，发送历史保留网络字节与对应构造配置。

本轮 Rust 回归增加标准 Base64 补位/无折行、1 MiB 边界、旧 JSON 默认、非法格式、编码后 UDP 上限、真实 TCP 两帧 PMA8T 无损解码及网络事件与原始 span、回放不重复编码。前端验证可选封装的导入持久化、实际值/图表与网络字节计数分离，并检查设置项渲染。

部署步骤、原始协议接收替代方案及 NiFi 官方参数引用见 nifi-integration.md。

## 13. 发送历史与用例列车编号

修复根因：原 App.send 只追加手动发送配置，用例独立 CaseRunner 没有写入历史，且结构化行只显示字段数。现在由 useSendHistory 统一接入真实 TX：useCaseRuntime 在事件进入 CaseRunner 后提供对应子运行的快照，App 的日志监听接入手动连接。CaseRun 保存构造后的 Payload，用于历史恢复及显示本轮列车；不是以当前编辑值伪造已发送内容。

sendHistory.ts 定义实体和有界归并，按运行会话ID/手动操作ID分组，每地址独立，保存最后网络帧为 wireBase64、发送次数、起止采样时间和可选构造快照。Base64-line 历史原始视图从网络行解码，回放保留网络格式。App 日志队列仍独立，清空日志不清历史。useSendHistory 每250ms批量归并/保存，pagehide尝试刷新；本地存储失败提示、损坏数据保护，显式清空后解除保护。最多50条，UTF-16序列化约4MiB预算，不够时先移除单条大配置，再淘汰较早记录。SendHistoryPanel 提供实际内容、搜索、导出和恢复。恢复 PMA 模板保留 profile/pmaHeaderRevision，避免重新迁移头部。

SendCase.trainNumber 与 Project.trainNumbers 均为可选属性，schema保持v1兼容旧工作区。validateProjects 和 buildCasePayload 校验1–4位数字，构造时复制 variables 并把用例编号补齐到4位；PMA train 字段绑定 ${trainNumber}。使用的模板、用例与变量随运行捕获，模板对象不被改写。项目清单在输入失焦时保存；用例提供 datalist 可选也可自由输入，启动仍使用已保存用例并在运行中锁定。

回归新增6项测试，覆盖列车变量独立、旧默认/导入校验、运行快照、实际网络与逻辑字节、归并与重启隔离、有界缓存、损坏历史、SSR入口。浏览器使用模拟IPC验证真实界面，不能替代真实设备联调。

## 14. 用例信号生成器与自定义函数

SendCase.signals继续保存原常量字符串，新增可选generators字典：键与signals一致，仅已选信号可以定义动态规则；常量模式删除对应字典项。规则为`{mode:"random",min:"0",max:"100"}`或`{mode:"function",code:"return index % 2;"}`，另有generatorOffsetMinutes固定时区偏移。保留旧schema v1及原signals读取逻辑，validateProjects校验导入和动态信号上限。

signalGenerators.ts将点位转换为GeneratorTarget（id、名称、fieldId、kind、byteOffset、bit、endian、defaultValue、rule）。PMA8T的offset为payload内偏移，即点表整帧偏移减35；在有动态规则时把同一用例选中的常量也转成Target，Rust可检查动态与常量之间的共享位冲突。普通数值字段使用字段ID定位，嵌套字段递归查找。字符串和原始HEX字段不暴露动态模式。

packet::BuildRequest增加generators、iteration、elapsedMs、generatorOffsetMinutes。packet::build_at只采样一次now，复制字段后先generator::apply，再运行原build_fields，所以长度、条件引用与CRC观察同一份已生成字节；原请求不被改写。network::prepared_iteration由后台任务每帧传入sent和Instant.elapsed，预览/单次默认index=0，回放使用已记录字节、不重算函数。原bytes/spans、Base64封装、TX统计和实际信号解码链路继续使用最终字节。

generator.rs使用Rhai 1.x，禁用模块特性、import和eval，配置操作数10000、调用深度16、语句深度限制、变量128、函数32、字符串8192、数组256、Map128。优化级别None，线程内最多128份AST缓存，防止时间函数在编译阶段折叠或缓存上一帧时刻。时间函数由本帧时刻与固定时区注册，Scope每帧重建。Rhai INT为i64；超出i64的默认整数以字符串提供，函数可返回精确数值字符串以保留u64。浮点结果写入整数时要求安全范围内精确整数，非有限数、越界及非法类型报错，不做静默回绕。

函数语法和约定：

```rhai
// 使用本地址、本轮从0开始的帧序号
return index % 100;
```

```rhai
// 自行编写函数，显式传入帧上下文
fn generate(n) {
    if n % 10 < 5 { return 1; }
    return 0;
}
return generate(index);
```

```rhai
// 当前时间；选择合适的信号位宽
return Millisecond(); // 0..999，需要至少u16
// 其他：Year()、Shortyear()、Month()、Day()、Hour()、Minute()、Second()
```

```rhai
// 整数正弦波。浮点信号可直接返回未取整结果。
return (50.0 + 20.0 * sin(index.to_float() / 10.0)).round().to_int();
```

上下文：index为本轮帧序号；seq为进程全局构造序号；elapsedMs为本地址任务启动后实际毫秒时长；timestamp为本帧Unix毫秒；defaultValue为默认整数/浮点数，不能表示为i64的整数或变量文本以字符串保留。Scope不跨帧持久化。所有时间函数默认UTC+8，可在用例中修改固定分钟偏移；这不自动修改模板日期时间字段自己的时区，若要完全一致需配置相同偏移。

ProjectConsole通过SignalGeneratorEditor提供模式、随机范围、Rhai源代码及时间函数/示例选择；预览连续调用build_packet三次，index=0/1/2，elapsedMs按配置间隔模拟，不消费网络引擎序号、不发送。预览随机和时间不保证与发送一致，代码变动使旧预览失效。保存时做一次原生构造，语法与首帧错误可在保存前提示，后续帧的运行错误仍由网络任务处理。实际值表和CaseSignalCharts配置标签与实际采样分开。动态历史恢复原始HEX，代码仍保留在用例及完整历史导出。

回归：Rust增加函数、帧上下文、时间缓存/偏移、随机类型范围、异常与执行上限、共享位冲突、u64精度、长度CRC与同帧时间、后台prepared_iteration更新与不改写快照；前端覆盖旧常量、Target偏移、随机与选择校验、保存导入、嵌套数值字段、编辑器及动态配置标签。浏览器检查范围见verification.md。

参考：[Rhai脚本引擎](https://rhai.rs/book/)、[执行上限](https://rhai.rs/book/safety/max-operations.html)、[引擎配置](https://rhai.rs/book/engine/options.html)。

## 15. 项目 Excel 点表与动态载荷来源

Template.signalTable 保存小型来源引用，profile 为 excel-points-v1；PointTable 包含 source、signals 和 defaultPayloadHex。source 记录不可变 UUID、工作表、原文件名、载荷字段ID、基准偏移、字节序、载荷长度与信号数量。数据放在 IndexedDB sendp-point-tables/tables，以 source.id 为键；localStorage 工作区只保存引用及报文构造，不重复保存全部信号。新项目复制已有点表引用时共享不可变版本，重新导入始终生成新UUID，只更新当前项目。usePointCatalog 按来源加载，检查引用布局一致性，异步过期结果不回写。内置PMA8T仍按需加载作为兼容来源。

Tauri inspect_signal_workbook 接收 Excel 字节并返回工作表尺寸与前30行；import_signal_workbook 接收 sheet/headerRow/columns/baseOffset/relativeOffsets/endian/payloadLength/fallbackDefaults/projectFilter/packageFilter，返回信号、默认载荷、前100条错误/提示及总数，以及完整 locationConflicts。每组包含 packageId/byteOffset/bitOffset 与 signals（row/vid/name/kind/defaultValue）。calamine 0.26.1 读取xlsx/xls，显式固定zip 2.4.2以匹配其ZipFile API；解析放在spawn_blocking。文件16 MiB，最多100个工作表、每表100000行/256列、30000个信号，载荷至多1 MiB（最终整帧还需满足报文引擎上限）。不支持宏执行及导入任意脚本。

SignalTableImport 按 Sheet/表头、源数据预览、目标/来源/示例映射表、编码设置、检查/应用组织。Excel 列字母由 excelColumnName 生成，重复/空白表头仍可按列序号区分。Radix Select 的未映射/新建选项使用非空哨兵值，避免空字符串 SelectItem 运行错误；忙碌/锁定时显式禁用 Select，避免门户菜单绕过 fieldset。SignalImportConflicts 每页50条冲突信号，通过既有 export_document 原生命令导出全部分组 JSON。

新增必填 package 映射，信号行包ID不能为空。location_conflicts 在类型、VID唯一性、默认值解析及非布尔位归一之前扫描所选 Sheet 的筛选范围，以修剪后的包ID字符串、数值化源字节偏移、源位偏移（未映射/空白为0）为键分组，保留所有问题行并按首次Excel行号排序；不同包ID不会合并为同一位置组。重复组计入 errorCount，即使默认值一致也阻止应用；默认字节冲突检查仍保留，具有独立布局的包应分别筛选导入。全部信号解析失败或载荷长度配置无效时仍返回报告，保留位置冲突及逐行错误。前端在禁用状态和应用处理函数中同时检查 errorCount/locationConflicts。历史真实表回归记录为此前规则结果，不代表新位置唯一性规则下自动通过。

必填映射为ID、数据类型、字节偏移和包ID，支持中英文表头自动识别；默认值、位偏移、名称、子系统、车厢、端口、描述和项目可选映射。以0为偏移起点。绝对偏移减baseOffset，载荷相对偏移直接使用；存储时归一为绝对偏移。类型支持BOOLEAN1、UNSIGNED/INTEGER 8/16/32/64及REAL32/64和常见别名，整数/浮点按选定BE/LE编码，布尔按最低位为bit0。非布尔信号的有效非零位偏移给出提示并归一为0，按完整字节处理，与原PMA8T解析行为保持一致。数值型VID超过JS安全整数范围会拒绝，要求源表使用文本。

导入检查拒绝重复VID、未知类型、无效偏移、超范围位和互相矛盾的默认位。空白、格式不符或越界默认值无条件采用0回退，给出逐行黄色表格提示，不计入错误；默认位值冲突清零且只作提示。自动载荷长度仅为最大点位末尾；协议尾部未映射预留区需手动指定。已有PMA8T模板预填13904字节，确保保留原尾部预留字节。此前规则下所供原始表回归为24595个信号、13904字节，1179个默认值回退及14个非布尔位提示，默认载荷与内置版本逐字节一致；新位置唯一性校验须另行通过。

检查结果明确展示用例迁移影响，应用前不会改写项目。应用先验证并持久化点表，再提交工作区引用；期间工作区变化则拒绝过期提交。当前项目连接或用例执行期间锁定更换。导入更新选定顶层HEX载荷字段，或在CRC/包尾前创建新字段，开启该字段并设为不定长、单次输出；外层报文头、长度范围和校验由用户核对。重新应用需完成项目检查。

导入后的信号键为point:VID，旧内置键pma:源行号继续兼容。更换点表按VID与类型迁移常量及生成器，缺失或类型改变的选中项从当前项目用例中移除，在应用前给出数量。其他项目不改动。buildCasePayload从项目点表默认载荷生成再覆盖已选值，未选择的保留默认字节；生成器Target使用来源fieldId、相对偏移和字节序。工作台编辑、恢复默认、用例筛选、实际TX值、曲线与历史恢复均携带对应来源，64位整数以BigInt保持精度，图表继续对超出安全整数的值只保留精确文本。

bundlePointTables 在工作区、模板和结构化历史JSON导出中附带去重pointTables；hydratePointTables先验证内嵌数据，为导入的来源重新分配UUID并存入IndexedDB，再更新引用，避免覆盖其他项目。导入上限64 MiB，原生文档导出128 MiB；工作区保存仍受WebView本地配额限制。只有引用但本地数据缺失时明确提示重新导入，不回退为别的项目点表。

## 16. 三种主题

theme.ts 使用useSyncExternalStore在项目选择页和顶部控件之间共享light/dark/system偏好，避免隐藏页面使用陈旧模式覆盖当前主题。偏好保存在sendp.theme.v1，与项目配置无关；初次默认system。入口在React挂载前应用data-theme与color-scheme，CSS语义变量覆盖页面、表格、菜单、表单、弹窗、日志、字节与图表。系统主题变化只影响system模式；storage事件同步其他窗口，保存失败仍保留本次会话偏好。Canvas速率图通过MutationObserver在data-theme变化时重绘；SVG沿用CSS变量自动更新。

validatePointLayout在原生预览、进入控制台检查及CaseRunner建立连接前，对比实际载荷span的offset/length与点表baseOffset/payloadLength；不匹配即阻止该配置发送，避免更换载荷字段后仍沿用错误的外层布局。

更换点表后按项目/模板/来源版本重新挂载控制台编辑视图，丢弃旧来源的未保存草稿和临时勾选；已保存用例按上述VID规则迁移，App层运行引擎不随视图挂载而销毁。

## 17. 点表批量删除

Pma8tSignalEditor复用selectedRows，新增本页复选框（含indeterminate）、合并筛选结果全选、跨页保留与内联确认；仅导入点表显示删除入口，项目任务/连接活动时锁定。App.onDelete用当前工作区和catalog.table调用removePointSignals，validateWorkspace后先写入新IndexedDB版本，再核对workspaceRef后提交；写入或并发失败保留原配置。

removePointSignals按VID过滤元数据，保留原row/offset和defaultPayloadHex，为非空结果创建新的source.id并更新signalCount，定点清理当前项目用例point:VID的signals/generators。不调用applyPointTable，防止覆盖当前工作台载荷修改。全部删除返回无table并移除profile与signalTable，保留字段结构、载荷与其他项目；旧不可变版本继续服务已有历史/其他引用。点表版本变更后编辑器与控制台草稿随既有key重置。

## 18. 单行表单控件尺寸

formControls.css在主题样式之后加载，统一文本/数字输入与单选下拉框：36px高度、12px字号、18px行高、10px左右内边距和5px圆角。下拉框移除平台原生外观，保留原生select交互，使用主题色箭头并预留30px右侧空间，避免macOS WebView对原生选择器高度的差异。同一表单网格的输入和下拉均占满各自单元格，工具栏仍按内容需要控制宽度。用例生成器移除旧135px固定输入宽度，常量输入与生成方式下拉同宽；随机上下限各占所属网格宽度且可正常收缩。复选框、单选按钮、滑块、文件选择、颜色输入和多行文本不应用单行尺寸规则。

## 19. 本地编码与进制工具

EncodingTools.tsx为独立工具页面，encodingConversions.ts提供纯转换函数，避免组件与算法模块仅大小写不同造成macOS解析冲突。App.toolsArea保留进入工具前的主区域，两处菜单共用同一工具视图，工作台/任务生命周期不受影响。页面保持挂载以保留会话输入；不保存内容到localStorage，不调用Rust或新增能力权限。

encodeBase64以TextEncoder编码UTF-8或解析HEX，按8192字节拼接二进制字符串后调用btoa，限制原始字节为1 MiB。decodeBase64规范化允许的空白和省略补位，验证格式及重新编码一致性，以TextDecoder(fatal:true,ignoreBOM:true)保留原始UTF-8内容或输出HEX；无效文本明确建议HEX。convertRadix逐位验证并通过BigInt累积，结果toString(target)保持精度，拒绝无效进制、数字和超过4096位的输入。复制结果使用现有浏览器clipboard接口，失败提示手动复制。

encodingConversions.test.ts覆盖UTF-8/emoji/BOM/空串、HEX二进制、无效与非规范Base64、输入边界、全部225组进制组合的大整数与符号、前缀和错误输入。

## 20. 工程工作台视觉系统

调色板集中于theme.css的:root和data-theme=dark。styles.css只保留字体与通用结构，workflow.css保留工作流布局，不再散布绿色主色；engineeringUI.css最后加载，统一顶部导航、侧栏、表头、编辑器、状态与响应式外观。主题切换、Canvas重绘和SVG变量沿用原实现，无Rust/IPC改动。

新版64px顶部导航只显示一份产品名，项目选择放在侧栏首位；区域采用扁平下划线选中态，菜单使用弱填色与独立标记。主要面板使用1px中性描边、不加装饰投影；标题23px，面板标题13px，表单12px，字段表12px/信号表11px，字节、代码与计数使用等宽字体和表格数字。保留36px输入和居中字段列。实际颜色与组件规范以根目录DESIGN.md及.impeccable/design.json为准。

Impeccable的concept-seed启动已尝试，但所需engine 0.1.5未安装且无法创建用户缓存；未执行随机方向分配或静态检测器。实现依据已有项目事实、Operate与craft-floor指引，方向记录在.impeccable/sendp-surface.md。截图审阅与受控浏览器结果不替代真实WebView帧率和设备联调。

## 21. 多列车与场景的执行过程

用例的 `fleet`、`schedule`、`scenario` 均为可选属性。编辑、导出和导入保留这些参数，运行中的连接、定时预约和执行快照只存在于当前会话。操作示例见[模拟和预约](simulation.md)。

1. `src/simulation.ts` 解析车号表达式、校验本地日期、计算下一次时间窗口和预览帧。场景的每个信号用一个数组记录按阶段排列的值。编译规则时检查类型和范围，整型直接按位宽用 BigInt 校验。
2. `src/projectModel.ts` 使用模板副本构造载荷。车号通过变量或本用例指定的文本字段写入。场景生成器复用普通信号的字段 ID、点表偏移、字节序和位号。替换点表时 `src/pointImport.ts` 按 VID 和类型迁移可保留的信号，移除失效列。
3. `src/multiCaseRunner.ts` 在启动或预约时保存快照，按车号与地址组合创建子任务。`src/caseRunner.ts` 为每次执行分配新会话 ID。曲线选择以地址 ID 和车号定位，不依赖重启后变化的会话 ID。历史列表仍有容量上限，活动会话的写入次数单独按载荷对象弱引用保留。
4. `src/useCaseRuntime.ts` 监听原生 `schedule-alarm`，同时由前端时钟检查到期任务。执行前先同步移除单次计划或推进到下一天，再异步启动。超过 60 秒、已过截止时间或上一轮仍在执行时记入事件并跳过。系统休眠期间没有进程级唤醒保证。
5. `src-tauri/src/network.rs` 接收绝对时间 `notBefore` 和 `stopAt`，以系统时间控制建连和截止。每个发送任务通过单调时钟独立计算 `elapsedMs`，单轮场景的 `durationMs` 到期后结束。场景任务按间隔对齐采样，不追发错过的帧。
6. `src-tauri/src/generator.rs` 在组包前对每个 `timeline` 目标计算本帧的值，布尔位只修改相应位。线性变化在末尾保留一个发送周期的目标值。随后沿用原有长度、校验和传输封装逻辑。预览使用相同的组包命令，不调用连接或发送命令。

本地执行 `npm test` 与 `cargo test --manifest-path src-tauri/Cargo.toml --offline`。有对应原始全量表时，将 `SENDP_POINT_WORKBOOK` 指向与 `src/pma8t/summary.json` 校验值匹配的文件，加上 `-- --include-ignored` 运行真实工作簿对照测试。

## 工作区恢复保护

加载本地工作区时允许点表绑定暂时缺少载荷字段的草稿，完整保留模板、项目、地址、用例及点表来源；发送就绪检查仍执行严格验证。成功加载后先保存 sendp.workspace.v1.backup-before-load，再允许自动保存。不可解析配置继续保留原始 key，并暂停自动保存，显示具体校验原因；界面不再提供使用默认配置覆盖原数据的快捷入口。备份失败时也保留可读取的项目并暂停保存。
