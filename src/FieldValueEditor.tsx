import { translate as tr } from "./language";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Field } from "./types";
import {
  bindFieldValue,
  fieldValuePatch,
  fieldVariable,
  fieldVariableNames,
} from "./fieldVariables";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export default function FieldValueEditor({
  field,
  variables,
  onChange,
  children,
}: {
  field: Field;
  variables: Record<string, string>;
  onChange: (patch: {
    value?: string;
    variables?: Record<string, string>;
  }) => void;
  children?: ReactNode;
}) {
  const binding = fieldVariable(field.value);
  const editable = ![
    "length",
    "crc16",
    "crc32",
    "sum8",
    "xor8",
    "group",
    "datetime8",
  ].includes(field.kind);
  const [name, setName] = useState(binding ?? "");
  const [error, setError] = useState("");
  useEffect(() => {
    setName(binding ?? "");
    setError("");
  }, [field.id, binding]);
  return (
    <>
      {editable && (
        <>
          <label className="form-label">
            <span>{binding ? tr("字段默认值") : tr("字段值")}</span>
            <Textarea
              aria-label={binding ? tr("字段默认值") : tr("字段值")}
              value={binding ? (variables[binding] ?? "") : field.value}
              onChange={(e) =>
                onChange(fieldValuePatch(field, variables, e.target.value))
              }
            />
            {children}
            <small>
              {binding
                ? `对应变量：${binding}。未覆盖此变量的发送用例使用这里的默认值。`
                : tr("支持 ${变量名} 表达式；整数支持 0x 前缀。")}
            </small>
          </label>
          <label className="form-label">
            <span>{tr("用例变量名（可选）")}</span>
            <Input
              aria-label={tr("用例变量名")}
              value={name}
              placeholder={tr("例如 carriage；留空作为固定字段值")}
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
              onBlur={() => {
                if (name.trim() === (binding ?? "")) return;
                try {
                  onChange(bindFieldValue(field, variables, name));
                  setError("");
                } catch (e) {
                  setError(String(e));
                }
              }}
            />
            <small>
              {tr(
                "填写名称后，发送用例可单独覆盖。多个字段使用同名变量时共用默认值。",
              )}
            </small>
          </label>
        </>
      )}
      {fieldVariableNames(field)
        .filter((key) => !editable || key !== binding)
        .map((key) => (
          <label className="form-label" key={key}>
            <span>
              {tr("变量默认值 ·")} {key}
            </span>
            <Textarea
              aria-label={`字段变量 ${key} 默认值`}
              value={variables[key] ?? ""}
              onChange={(e) =>
                onChange({ variables: { ...variables, [key]: e.target.value } })
              }
            />
          </label>
        ))}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
