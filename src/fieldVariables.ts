import type { Field } from "./types";
const builtins = new Set(["seq", "timestamp", "random"]);
export function fieldVariable(value: string) {
  const name = /^\$\{([^{}]+)\}$/.exec(value)?.[1];
  return name && !builtins.has(name) ? name : undefined;
}
export function fieldValuePatch(
  field: Field,
  variables: Record<string, string>,
  value: string,
) {
  const binding = fieldVariable(field.value);
  return binding
    ? { variables: { ...variables, [binding]: value } }
    : { value };
}
export function fieldVariableNames(field: Field) {
  const names = [
    ...[field.value, field.repeat, field.condition?.equals ?? ""]
      .join(" ")
      .matchAll(/\$\{([^{}]+)\}/g),
  ].map((m) => m[1]);
  if (field.condition?.variable) names.push(field.condition.variable);
  return [...new Set(names)].filter((key) => !builtins.has(key));
}
export function bindFieldValue(
  field: Field,
  variables: Record<string, string>,
  input: string,
) {
  const name = input.trim();
  if (name && (/[{}\r\n]/.test(name) || builtins.has(name)))
    throw new Error("变量名不能包含花括号、换行或使用内置变量名称。");
  const old = fieldVariable(field.value);
  const value = old ? (variables[old] ?? "") : field.value;
  return name
    ? {
        value: `\${${name}}`,
        variables: Object.hasOwn(variables, name)
          ? variables
          : { ...variables, [name]: value },
      }
    : { value, variables };
}
