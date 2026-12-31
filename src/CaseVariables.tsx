import { translate as tr } from "./language";
import type { SendCase } from "./projectModel";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";

export default function CaseVariables({
  defaults,
  item,
  onChange,
  trainNumbers = [],
  excludeKeys = [],
}: {
  defaults: Record<string, string>;
  item: SendCase;
  onChange: (item: SendCase) => void;
  trainNumbers?: string[];
  excludeKeys?: string[];
}) {
  const overrides = item.variables ?? {};
  const legacyTrain = item.trainNumber !== undefined && item.trainNumber !== "";
  const hidden = new Set(["seq", "timestamp", "random", ...excludeKeys]);
  const keys = [
    ...new Set([
      ...Object.keys(defaults),
      ...Object.keys(overrides),
      ...(legacyTrain ? ["trainNumber"] : []),
    ]),
  ].filter((key) => !hidden.has(key));
  if (!keys.length) return null;
  function update(key: string, value?: string) {
    const variables =
      value === undefined ? { ...overrides } : { ...overrides, [key]: value };
    if (value === undefined) delete variables[key];
    onChange({
      ...item,
      variables,
      ...(key === "trainNumber" ? { trainNumber: undefined } : {}),
    });
  }
  return (
    <section className="case-variables" aria-label={tr("用例报文变量")}>
      <div className="case-variable-heading">
        <h3>{tr("用例报文变量")}</h3>
        <Button
          type="button"
          variant="outline"
          disabled={!Object.keys(overrides).length && !legacyTrain}
          onClick={() =>
            onChange({ ...item, variables: {}, trainNumber: undefined })
          }
        >
          {tr("全部使用模板默认值")}
        </Button>
      </div>
      <p className="help-text">
        {tr(
          "勾选后仅覆盖本用例；未勾选时使用模板默认值。支持空字符串和多行值，运行中不可修改。内置 seq、timestamp、random 由发送引擎自动生成。",
        )}
      </p>
      {keys.map((key) => {
        if (key === "trainNumber" && item.fleet)
          return (
            <p className="help-text" key={key}>
              {tr("列车编号由多列车模拟提供，关闭批量模拟后恢复单车配置。")}
            </p>
          );
        const checked =
          Object.hasOwn(overrides, key) ||
          (key === "trainNumber" && legacyTrain);
        const value = Object.hasOwn(overrides, key)
          ? overrides[key]
          : key === "trainNumber" && legacyTrain
            ? item.trainNumber!
            : (defaults[key] ?? "");
        return (
          <div className="case-variable-row" key={key}>
            <label className="case-variable-toggle">
              <input
                type="checkbox"
                aria-label={`覆盖变量 ${key}`}
                checked={checked}
                onChange={(e) =>
                  update(key, e.target.checked ? value : undefined)
                }
              />
              <code>{key}</code>
            </label>
            <div>
              {key === "trainNumber" ? (
                <Input
                  aria-label={`用例变量 ${key}`}
                  list="case-variable-trains"
                  disabled={!checked}
                  value={value}
                  onChange={(e) => update(key, e.target.value)}
                />
              ) : (
                <Textarea
                  aria-label={`用例变量 ${key}`}
                  spellCheck={false}
                  disabled={!checked}
                  value={value}
                  onChange={(e) => update(key, e.target.value)}
                />
              )}
              <small>
                {tr("模板默认：")}
                <code>
                  {Object.hasOwn(defaults, key)
                    ? defaults[key] || "（空字符串）"
                    : tr("（变量已从模板移除）")}
                </code>
              </small>
            </div>
          </div>
        );
      })}
      <datalist id="case-variable-trains">
        {[...new Set(trainNumbers)].filter(Boolean).map((number) => (
          <option key={number} value={number} />
        ))}
      </datalist>
    </section>
  );
}
