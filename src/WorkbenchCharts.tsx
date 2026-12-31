import { translate as tr, locale } from "./language";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Packet } from "./types";
import { conductorColor, conductorTint } from "./conductor";
import {
  formatRate,
  packetByteSegments,
  rateMaximum,
} from "./workbenchChartData";
import type { ByteSegment, TrafficSample } from "./workbenchChartData";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

function segmentLabel(segment: ByteSegment) {
  return `${segment.name}${tr(" · 偏移 ")}${segment.offset}–${segment.offset + segment.length - 1} · ${segment.length} B`;
}

export const PacketByteChart = memo(function PacketByteChart({
  packet,
  selected,
  selectField,
}: {
  packet: Packet;
  selected: string;
  selectField: (id: string) => void;
}) {
  const segments = useMemo(() => packetByteSegments(packet), [packet]);
  const active = segments.find(({ id }) => id === selected);
  const suffix = segments.find(({ id }) => id === null);
  const size = packet.bytes.length;
  if (!size) return null;

  return (
    <figure className="packet-byte-chart" aria-label={tr("报文字节分布")}>
      <figcaption>
        <strong>{tr("报文字节分布")}</strong>
        <Select
          disabled={!segments.some(({ id }) => id !== null)}
          value={active?.id ?? "none"}
          onValueChange={(v) => selectField(v === "none" ? "" : v)}
        >
          <SelectTrigger aria-label={tr("选择图中的报文字段")}>
            <SelectValue placeholder={tr("选择字段")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{tr("选择字段")}</SelectItem>
            {segments.map(
              (segment) =>
                segment.id !== null && (
                  <SelectItem key={segment.offset} value={segment.id}>
                    {segmentLabel(segment)}
                  </SelectItem>
                ),
            )}
          </SelectContent>
        </Select>
      </figcaption>
      <div className="packet-byte-track">
        {segments.map((segment) => {
          const label = segmentLabel(segment);
          const isSuffix = segment.id === null;
          const color = isSuffix ? null : conductorColor(segment.id);
          const style = {
            width: `${(segment.length / size) * 100}%`,
            ...(color
              ? {
                  background: color,
                  boxShadow: "inset 0 0 0 1px rgba(0,0,0,0.08)",
                }
              : null),
          };
          return isSuffix ? (
            <span
              key={segment.offset}
              className="packet-byte-segment suffix"
              title={label}
              style={style}
            />
          ) : (
            <button
              key={segment.offset}
              type="button"
              className="packet-byte-segment"
              title={label}
              aria-label={label}
              aria-pressed={segment.id === selected}
              tabIndex={-1}
              style={style}
              onClick={() => selectField(segment.id!)}
            />
          );
        })}
      </div>
      <div className="packet-byte-caption">
        <span title={active ? segmentLabel(active) : undefined}>
          {active ? segmentLabel(active) : tr("点击图段选择顶层字段")}
        </span>
        <span className="mono">
          {tr("总长")} {size} B{suffix && ` · 追加结尾 ${suffix.length} B`}
        </span>
      </div>
    </figure>
  );
});

type RateChartProps = { samples: TrafficSample[] };

function RatePlot({
  samples,
  maximum,
  inspected,
  inspect,
}: RateChartProps & {
  maximum: number;
  inspected: number | null;
  inspect: (offset: number | null) => void;
}) {
  const plot = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = plot.current;
    if (!canvas) return;

    function draw() {
      if (!canvas) return;
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(ratio, ratio);
      const css = getComputedStyle(canvas);
      const color = (name: string) => css.getPropertyValue(name).trim();
      const gutter = 3;
      const bottom = height - gutter;
      const x = (index: number) =>
        gutter + (index / (samples.length - 1)) * (width - 2 * gutter);
      const y = (value: number) =>
        bottom - (value / maximum) * (height - 2 * gutter);
      const lineColor = color("--border");
      ctx.lineWidth = 1;
      ctx.strokeStyle = lineColor;
      for (const level of [0, maximum / 2, maximum]) {
        ctx.beginPath();
        ctx.moveTo(0, y(level));
        ctx.lineTo(width, y(level));
        ctx.stroke();
      }

      for (const direction of ["tx", "rx"] as const) {
        const order = direction === "tx" ? 0 : 1;
        ctx.strokeStyle = color(order === 0 ? "--accent" : "--rx-ink");
        ctx.lineWidth = 1.75;
        ctx.lineJoin = "round";
        ctx.setLineDash(order === 0 ? [] : [5, 3]);
        ctx.beginPath();
        samples.forEach((sample, index) => {
          const position = x(index);
          const value = y(sample[direction]);
          if (index === 0) ctx.moveTo(position, value);
          else ctx.lineTo(position, value);
        });
        ctx.stroke();
      }

      if (inspected !== null) {
        const cursor = x(inspected);
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = color("--muted");
        ctx.beginPath();
        ctx.moveTo(cursor, gutter);
        ctx.lineTo(cursor, bottom);
        ctx.stroke();
      }
    }
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      observer.disconnect();
      theme.disconnect();
    };
  }, [samples, maximum, inspected]);

  return (
    <canvas
      ref={plot}
      className="traffic-rate-canvas"
      aria-label={tr("收发速率折线图")}
      role="img"
      onPointerMove={(e) => {
        const bounds = e.currentTarget.getBoundingClientRect();
        const point = Math.round(
          ((e.clientX - bounds.left - 3) / (bounds.width - 6)) *
            (samples.length - 1),
        );
        if (Number.isFinite(point))
          inspect(Math.min(samples.length - 1, Math.max(0, point)));
      }}
      onPointerLeave={() => inspect(null)}
    />
  );
}

export const TrafficRateChart = memo(function TrafficRateChart({
  samples,
}: RateChartProps) {
  const [hoveredPoint, setHoveredPoint] = useState<number | null>(null);
  const [pinnedSecond, setPinnedSecond] = useState<number | null>(null);
  const pinnedPoint = samples.findIndex(
    (sample) => sample.second === pinnedSecond,
  );
  const point = hoveredPoint ?? (pinnedPoint >= 0 ? pinnedPoint : null);
  const maximum = rateMaximum(samples);
  const sample = point === null ? samples.at(-1) : samples[point];

  return (
    <figure className="traffic-rate-chart" aria-label={tr("通信速率")}>
      <figcaption>
        <strong>{tr("通信速率")}</strong>
        <span className="subtle">{tr("最近 60 秒")}</span>
      </figcaption>
      {sample ? (
        <>
          <div className="rate-legend">
            <span>
              <i className="tx" />
              TX <b>{formatRate(sample.tx)}</b>
            </span>
            <span>
              <i className="rx" />
              RX <b>{formatRate(sample.rx)}</b>
            </span>
            <time
              className="mono"
              dateTime={new Date(sample.second * 1000).toISOString()}
            >
              {new Date(sample.second * 1000).toLocaleTimeString(locale(), {
                hour12: false,
              })}
            </time>
          </div>
          <div className="rate-plot-frame">
            <div className="rate-y-axis" aria-hidden="true">
              <span>{formatRate(maximum)}</span>
              <span>{formatRate(maximum / 2)}</span>
              <span>0</span>
            </div>
            <div>
              <RatePlot
                samples={samples}
                maximum={maximum}
                inspected={point}
                inspect={setHoveredPoint}
              />
              <div className="rate-x-axis" aria-hidden="true">
                <span>{tr("−60 秒")}</span>
                <span>{tr("−30 秒")}</span>
                <span>{tr("最近一秒")}</span>
              </div>
            </div>
          </div>
          <div className="rate-inspect">
            <label>
              {tr("查看采样")}
              <input
                type="range"
                min="0"
                max={samples.length - 1}
                value={point ?? samples.length - 1}
                aria-valuetext={`${new Date(sample.second * 1000).toLocaleTimeString(locale())}, TX ${formatRate(sample.tx)}, RX ${formatRate(sample.rx)}`}
                onChange={(e) =>
                  setPinnedSecond(samples[Number(e.currentTarget.value)].second)
                }
              />
            </label>
            {pinnedPoint >= 0 && (
              <button type="button" onClick={() => setPinnedSecond(null)}>
                {tr("回到最新")}
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="rate-empty">{tr("最近 60 秒没有收发数据。")}</p>
      )}
    </figure>
  );
});
