export function validateJsonMessage(text: string) {
  if (!text.trim()) throw new Error("请填写 JSON 消息。");
  if (new TextEncoder().encode(text).length > 1048576)
    throw new Error("JSON 消息不能超过 1 MiB。");
  try {
    JSON.parse(text);
  } catch (error) {
    throw new Error(
      `JSON 格式错误：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// Format tokens without converting numeric literals through JavaScript Number.
export function formatJsonMessage(text: string) {
  validateJsonMessage(text);
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[^\s]/gs) ?? [];
  let result = "",
    depth = 0;
  const newline = () => "\n" + "  ".repeat(depth);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "{" || token === "[") {
      result += token;
      depth++;
      if (tokens[i + 1] !== "}" && tokens[i + 1] !== "]") result += newline();
    } else if (token === "}" || token === "]") {
      depth--;
      if (tokens[i - 1] !== "{" && tokens[i - 1] !== "[") result += newline();
      result += token;
    } else if (token === ",") result += "," + newline();
    else if (token === ":") result += ": ";
    else result += token;
  }
  return result;
}
