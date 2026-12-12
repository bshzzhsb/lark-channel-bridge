export function parseJson(text: string): unknown | undefined {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

// lark-cli 可能在 JSON 前后输出配置路径或更新提示，兼容对象和数组两种响应。
export function parseCliJson(text: string): unknown {
  const parsed = parseJson(text);
  if (parsed !== undefined) return parsed;

  // 跳过日志前缀（如 [INFO] 或时间戳），保留数组的外层括号。
  const body = text.replace(/^\s*\[(?:[A-Z]+|\d{4}-[^\]]+)\]\s*/gm, '');
  const start = body.search(/[[{]/);
  if (start < 0) return undefined;

  const end = body.lastIndexOf(body[start] === '[' ? ']' : '}');
  return parseJson(body.slice(start, end + 1));
}
