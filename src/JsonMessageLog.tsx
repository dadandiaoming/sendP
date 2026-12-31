import { translate as tr } from "./language";
import { ChevronDown } from "lucide-react";
import type { CaseRun } from "./caseRunner";

export default function JsonMessageLog({ run }: { run?: CaseRun }) {
  const messages = run?.messages ?? [];
  return (
    <details className="panel json-message-log">
      <summary className="panel-heading">
        <div>
          <ChevronDown size={16} className="accordion-chevron" />
          <h2>{tr("JSON 消息收发")}</h2>
        </div>
        <span className="subtle">
          {messages.length ? `最近 ${messages.length} 条` : tr("点击展开")}{" "}
          {tr("· 单条展示前 64 KiB")}
        </span>
      </summary>
      {!messages.length ? (
        <p className="console-empty">
          {tr("启动用例后，在这里查看发送内容与服务端返回的消息。")}
        </p>
      ) : (
        <ol>
          {[...messages].reverse().map((message, index) => (
            <li key={`${message.timestamp}/${index}`}>
              <div>
                <strong>
                  {message.kind === "tx" ? tr("TX 发送") : tr("RX 接收")}
                </strong>
                <time>{new Date(message.timestamp).toLocaleTimeString()}</time>
              </div>
              <pre>{message.text}</pre>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
