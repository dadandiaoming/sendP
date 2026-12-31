import { translate as tr } from "./language";
import { useState } from "react";
import { ChevronDown, ChevronUp, Trash2 } from "lucide-react";
import type { Field } from "./types";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

export function DateTimeOffsetInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (offsetMinutes: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  const offset = Number(draft);
  const valid = /^[+-]?\d+$/.test(draft) && Math.abs(offset) <= 1439;

  return (
    <>
      <Input
        aria-invalid={!valid}
        value={draft}
        onChange={(e) => {
          const input = e.currentTarget.value;
          const next = Number(input);
          setDraft(input);
          if (/^[+-]?\d+$/.test(input) && Math.abs(next) <= 1439)
            onChange(next);
        }}
      />
      {!valid && (
        <small className="error-text">
          {tr("请输入 −1439 到 1439 之间的整数。报文暂用")} {value}{" "}
          {tr("分钟。")}
        </small>
      )}
    </>
  );
}

export function FieldRange({
  active,
  siblings,
  onChange,
}: {
  active: Field;
  siblings: Field[];
  onChange: (range: string[]) => void;
}) {
  const names = new Map(siblings.map((field) => [field.id, field.name]));
  const available = siblings.filter(
    (field) => field.id !== active.id && !active.range.includes(field.id),
  );
  function move(index: number, delta: number) {
    const next = [...active.range];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    onChange(next);
  }

  return (
    <section aria-label={tr("计算范围")}>
      <p className="field-control-label">{tr("计算范围")}</p>
      <p className="help-text">
        {active.range.length
          ? tr("按列表顺序拼接字段。")
          : tr("自动使用当前字段前面的所有同级字段。")}
      </p>
      {!!active.range.length && (
        <ol className="range-list">
          {active.range.map((id, index) => (
            <li key={index}>
              <span title={id}>
                {index + 1}. {names.get(id) ?? `缺失字段 ${id}`}
              </span>
              <div className="row">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`引用 ${index + 1} 上移`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ChevronUp size={13} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`引用 ${index + 1} 下移`}
                  disabled={index === active.range.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ChevronDown size={13} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`移除引用 ${index + 1}`}
                  onClick={() =>
                    onChange(
                      active.range.filter((_, position) => position !== index),
                    )
                  }
                >
                  <Trash2 size={13} />
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}
      <Select
        disabled={!available.length}
        onValueChange={(id) => onChange([...active.range, id])}
      >
        <SelectTrigger aria-label={tr("添加计算字段")} className="w-full">
          {tr("选择要引用的字段")}
        </SelectTrigger>
        <SelectContent>
          {available.map((field) => (
            <SelectItem key={field.id} value={field.id}>
              {field.name} · {field.id.slice(0, 8)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </section>
  );
}
