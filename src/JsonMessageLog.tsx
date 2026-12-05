import type { CaseRun } from "./caseRunner";

export default function JsonMessageLog({ run }: { run?: CaseRun }) {
  const messages = run?.messages ?? [];
  return (
    <section className="panel json-message-log">
      <div className="panel-heading">
        <h2>JSON 消息收发</h2>
        <span className="subtle">最近 20 条 · 单条展示前 64 KiB</span>
      </div>
      {!messages.length ? (
        <p className="console-empty">
          启动用例后，在这里查看发送内容与服务端返回的消息。
        </p>
      ) : (
        <ol>
          {[...messages].reverse().map((message, index) => (
            <li key={`${message.timestamp}/${index}`}>
              <div>
                <strong>{message.kind === "tx" ? "TX 发送" : "RX 接收"}</strong>
                <time>{new Date(message.timestamp).toLocaleTimeString()}</time>
              </div>
              <pre>{message.text}</pre>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
