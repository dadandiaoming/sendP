import { translate as tr } from "./language";
import { useMemo, useState } from "react";
import { ChevronDown, Grid2X2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { PointTable } from "./pointTables";
import type { Pma8tSignal } from "./pma8tSignals";
import {
  buildSignalByteMap,
  signalOwners,
  signalPosition,
} from "./signalOccupancy";
import "./signalByteMap.css";

const PAGE_SIZE = 16;
const BITS = [7, 6, 5, 4, 3, 2, 1, 0];

export default function SignalByteMap({ table }: { table: PointTable }) {
  const map = useMemo(() => buildSignalByteMap(table), [table]);
  const { baseOffset, payloadLength } = table.source;
  const end = baseOffset + payloadLength - 1;
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [jump, setJump] = useState("");
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [detailPage, setDetailPage] = useState(0);
  const [position, setPosition] = useState<{ offset: number; bit?: number }>({
    offset: baseOffset,
  });
  const matches = useMemo(() => {
    const text = query.trim().toLowerCase();
    return text
      ? table.signals.filter((s) =>
          `${s.id} ${s.name} ${s.description}`.toLowerCase().includes(text),
        )
      : [];
  }, [query, table]);
  const start = baseOffset + page * PAGE_SIZE;
  const stop = Math.min(end, start + PAGE_SIZE - 1);
  const owners = signalOwners(map, position.offset, position.bit);
  function locate(offset: number, bit?: number) {
    setPage(Math.floor((offset - baseOffset) / PAGE_SIZE));
    setPosition({ offset, bit });
    setDetailPage(0);
    setError("");
  }
  function choose(signal: Pma8tSignal) {
    setSelected(signal.id);
    locate(signal.offset, signal.kind === "BOOLEAN1" ? signal.bit : undefined);
  }
  return (
    <section
      className="panel signal-byte-map"
      aria-label={tr("字节／位占用图")}
    >
      <button
        type="button"
        className="signal-map-heading"
        aria-expanded={open}
        aria-controls="signal-map-content"
        onClick={() => setOpen(!open)}
      >
        <span>
          <Grid2X2 size={17} />
          <strong>{tr("字节／位占用图")}</strong>
        </span>
        <span className="signal-map-summary">
          {payloadLength.toLocaleString()} B ·{" "}
          {table.signals.length.toLocaleString()} {tr("个信号")}
          {map.conflictBits > 0 && (
            <em>
              {map.conflicts.length} {tr("个字节有重叠")}
            </em>
          )}
          <ChevronDown size={16} className={open ? "is-open" : ""} />
          {open ? tr("收起") : tr("展开")}
        </span>
      </button>
      {open && (
        <div id="signal-map-content" className="signal-map-content">
          <p className="signal-map-help">
            {tr("按导入点表的字节偏移展示")} {baseOffset}–{end}
            {tr(
              "；载荷内偏移从 0 开始。整数与浮点数占完整字节，布尔信号仅占指定位。此图展示配置占用，不表示实时值或实际报文头位置。",
            )}
          </p>
          <div className="signal-map-tools">
            <label className="signal-map-search">
              {tr("查找信号")}
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr("输入 VID、信号名称或描述")}
              />
            </label>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const n = Number(jump);
                if (
                  !jump.trim() ||
                  !Number.isSafeInteger(n) ||
                  n < baseOffset ||
                  n > end
                ) {
                  setError(`请输入 ${baseOffset}–${end} 之间的整数字节偏移。`);
                  return;
                }
                setSelected("");
                locate(n);
              }}
            >
              <label>
                {tr("点表字节偏移")}
                <Input
                  value={jump}
                  onChange={(e) => setJump(e.target.value)}
                  inputMode="numeric"
                  placeholder={`${baseOffset}–${end}`}
                />
              </label>
              <Button type="submit" variant="outline">
                {tr("定位字节")}
              </Button>
            </form>
          </div>
          {error && (
            <p className="signal-map-error" role="alert">
              {error}
            </p>
          )}
          {query.trim() && (
            <div className="signal-map-results" aria-label={tr("信号查找结果")}>
              <p role="status">
                {matches.length
                  ? `找到 ${matches.length} 个信号${matches.length > 20 ? "，显示前 20 个，请缩小查询范围" : ""}`
                  : tr("没有匹配的信号，请更换 VID 或名称。")}
              </p>
              {matches.slice(0, 20).map((s) => (
                <button
                  type="button"
                  key={s.id}
                  aria-pressed={selected === s.id}
                  onClick={() => choose(s)}
                >
                  <strong>{s.name || s.id}</strong>
                  <span>
                    VID {s.id} · {s.kind} · {signalPosition(s)}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="signal-map-legend">
            <span>{tr("— 未占用")}</span>
            <span className="occupied">
              {tr("占用：")}
              {map.occupiedBits.toLocaleString()} {tr("位")}
            </span>
            <span className="selected">{tr("已选信号")}</span>
            <span className="conflict">
              {tr("重叠：")}
              {map.conflictBits.toLocaleString()} {tr("位")}
            </span>
            {map.conflicts.length > 0 && (
              <Button
                variant="outline"
                onClick={() => {
                  const next =
                    map.conflicts.find((n) => n > position.offset) ??
                    map.conflicts[0];
                  setSelected("");
                  locate(next);
                }}
              >
                {tr("定位下一处重叠")}
              </Button>
            )}
          </div>
          <div className="signal-map-layout">
            <div
              className="signal-map-grid-wrap"
              tabIndex={0}
              aria-label={tr("位占用表，可横向滚动")}
            >
              <table className="signal-map-grid">
                <thead>
                  <tr>
                    <th scope="col">
                      {tr("点表偏移")}
                      <small>{tr("载荷内偏移")}</small>
                    </th>
                    {BITS.map((bit) => (
                      <th scope="col" key={bit}>
                        bit {bit}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Array.from(
                    { length: stop - start + 1 },
                    (_, i) => start + i,
                  ).map((offset) => (
                    <tr key={offset}>
                      <th scope="row">
                        <button
                          type="button"
                          aria-pressed={
                            position.offset === offset &&
                            position.bit === undefined
                          }
                          onClick={() => {
                            setSelected("");
                            setPosition({ offset });
                            setDetailPage(0);
                          }}
                          aria-label={`查看字节 ${offset} 的全部信号`}
                        >
                          {offset}
                          <small>+{offset - baseOffset}</small>
                        </button>
                      </th>
                      {BITS.map((bit) => {
                        const cellOwners = signalOwners(map, offset, bit);
                        const active = selected
                          ? cellOwners.some((s) => s.id === selected)
                          : position.offset === offset && position.bit === bit;
                        const state =
                          cellOwners.length > 1
                            ? "conflict"
                            : cellOwners.length
                              ? "occupied"
                              : "free";
                        const label =
                          cellOwners.length > 1
                            ? `重叠 ${cellOwners.length}`
                            : cellOwners.length
                              ? "占用"
                              : "—";
                        const title = `字节 ${offset} / bit ${bit}：${
                          cellOwners
                            .slice(0, 3)
                            .map((s) => `${s.name}（VID ${s.id}）`)
                            .join("；") || "未占用"
                        }${cellOwners.length > 3 ? `；共 ${cellOwners.length} 个信号，点击查看全部` : ""}`;
                        return (
                          <td key={bit}>
                            <button
                              type="button"
                              className={`${state}${active ? " selected" : ""}`}
                              aria-pressed={active}
                              aria-label={title}
                              title={title}
                              onClick={() => {
                                setSelected("");
                                setPosition({ offset, bit });
                                setDetailPage(0);
                              }}
                            >
                              {label}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <aside
              className="signal-map-detail"
              aria-label={tr("占用信号详情")}
              aria-live="polite"
            >
              <h3>
                {tr("字节")} {position.offset}
                {position.bit !== undefined
                  ? ` / bit ${position.bit}`
                  : tr(" · 全部位")}
              </h3>
              <p>
                {tr("载荷内偏移 +")}
                {position.offset - baseOffset} · {owners.length} {tr("个信号")}
              </p>
              {owners.length === 0 ? (
                <p>{tr("此位置未被点表信号占用。")}</p>
              ) : (
                owners
                  .slice(detailPage * 50, (detailPage + 1) * 50)
                  .map((s) => (
                    <button
                      type="button"
                      key={s.id}
                      aria-pressed={selected === s.id}
                      onClick={() => choose(s)}
                    >
                      <strong>{s.name || "未命名信号"}</strong>
                      <span>VID {s.id}</span>
                      <span>
                        {s.kind} · {signalPosition(s)}
                      </span>
                      {s.description && <span>{s.description}</span>}
                      <small>
                        {tr("Excel 第")} {s.row}{" "}
                        {tr("行 · 点击高亮完整占用范围")}
                      </small>
                    </button>
                  ))
              )}
              {owners.length > 50 && (
                <div className="signal-map-detail-pager">
                  <span>
                    {tr("第")} {detailPage * 50 + 1}–
                    {Math.min((detailPage + 1) * 50, owners.length)}{" "}
                    {tr("个 / 共")} {owners.length} {tr("个")}
                  </span>
                  <Button
                    variant="outline"
                    disabled={detailPage === 0}
                    onClick={() => setDetailPage(detailPage - 1)}
                  >
                    {tr("上一页信号")}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={(detailPage + 1) * 50 >= owners.length}
                    onClick={() => setDetailPage(detailPage + 1)}
                  >
                    {tr("下一页信号")}
                  </Button>
                </div>
              )}
            </aside>
          </div>
          <div className="signal-map-pager">
            <span aria-live="polite">
              {tr("点表字节")} {start}–{stop} / {baseOffset}–{end}
            </span>
            <div>
              <Button
                variant="outline"
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >
                {tr("上一页字节")}
              </Button>
              <Button
                variant="outline"
                disabled={stop === end}
                onClick={() => setPage(page + 1)}
              >
                {tr("下一页字节")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
