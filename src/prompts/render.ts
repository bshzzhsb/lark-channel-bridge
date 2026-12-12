// 单次替换，避免把用户内容里的占位符或 $& 等字符再次解释成模板语法。
export function renderPrompt(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = values[key];
    if (!Object.hasOwn(values, key) || typeof value !== 'string') {
      throw new Error(`Missing prompt variable: ${key}`);
    }
    return value;
  });
}
