/**
 * Field keys we own — callers MUST NOT clobber these via the `fields` arg.
 * If they try (e.g. `log.fail('comment', err, { phase: 'postCommentReply' })`),
 * the caller-supplied value is renamed to `_<key>` so the info isn't lost
 * but `grep '"phase":"comment"'` still finds the entry.
 */
export const RESERVED_KEYS = new Set(['ts', 'level', 'phase', 'event', 'traceId', 'chatId', 'msgId']);

const RAW_PAYLOAD_KEYS = new Set(['prompt', 'stdout', 'stderr', 'env', 'environment', 'proxy']);

const RESOURCE_ID_KEYS = new Set(['fileKey', 'sourceFileKey']);

const ID_KEYS = new Set([
  'chatId',
  'senderId',
  'sender',
  'openId',
  'operatorId',
  'userId',
  'msgId',
  'messageId',
  'sourceMessageId',
  'sessionId',
  'threadId',
  'docToken',
  'fileToken',
  'fileKey',
  'sourceFileKey',
  'commentId',
  'rootCommentId',
  'replyId',
  'reactionId',
  'scope',
  'appId',
]);

const MAX_LOG_STRING_CHARS = 4096;
const CREDENTIAL_JSON_FIELD_RE =
  /("(?:secret|app_secret|appSecret|token|access_token|tenant_access_token|app_access_token|authorization)"\s*:\s*")[^"]*(")/gi;
const ESCAPED_CREDENTIAL_JSON_FIELD_RE =
  /(\\\"(?:secret|app_secret|appSecret|token|access_token|tenant_access_token|app_access_token|authorization)\\\"\s*:\s*\\\")[^\\]*(\\\")/gi;
const RESOURCE_JSON_FIELD_RE =
  /("(?:fileKey|sourceFileKey|file_key|source_file_key|imageKey|image_key|mediaKey|media_key)"\s*:\s*")[^"]*(")/gi;
const ESCAPED_RESOURCE_JSON_FIELD_RE =
  /(\\\"(?:fileKey|sourceFileKey|file_key|source_file_key|imageKey|image_key|mediaKey|media_key)\\\"\s*:\s*\\\")[^\\]*(\\\")/gi;

interface SanitizeOptions {
  redactIds: boolean;
  redactPayloads?: boolean;
}

export const LOCAL_LOG_SANITIZE: SanitizeOptions = { redactIds: false };
export const EXTERNAL_SANITIZE: SanitizeOptions = { redactIds: true };

export function sanitizeLogEntry(
  entry: Record<string, unknown>,
  options: SanitizeOptions = EXTERNAL_SANITIZE,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    out[key] = sanitizeLogValue(key, value, options);
  }
  return out;
}

export function sanitizeLogValue(
  key: string,
  value: unknown,
  options: SanitizeOptions = EXTERNAL_SANITIZE,
): unknown {
  const normalizedKey = key.startsWith('_') ? key.slice(1) : key;
  if (value === undefined) return undefined;
  if (RAW_PAYLOAD_KEYS.has(normalizedKey)) return '[REDACTED]';
  if (options.redactPayloads &&
      /^(preview|inputPreview|content|body|args|apiData|headers|password|api[_-]?key|cookie)$/i.test(normalizedKey)) {
    return '[REDACTED]';
  }
  // 只有协议上报的数值计数可以通过，字符串、对象及其他 token 字段仍按凭据脱敏。
  if ((key === 'inputTokens' || key === 'outputTokens') &&
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (/token|secret|authorization/i.test(normalizedKey)) return '[REDACTED]';
  if (/attachment.*path|media.*path|^(cwd|cwdRealpath|path|absPath)$/i.test(normalizedKey)) {
    return '[REDACTED_PATH]';
  }
  if (RESOURCE_ID_KEYS.has(normalizedKey)) return '[REDACTED_RESOURCE]';
  if (options.redactIds && ID_KEYS.has(normalizedKey)) return redactId(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue(key, item, options));
  }
  if (value && typeof value === 'object') {
    const nested: Record<string, unknown> = {};
    for (const [nestedKey, nestedValue] of Object.entries(value)) {
      nested[nestedKey] = sanitizeLogValue(nestedKey, nestedValue, options);
    }
    return nested;
  }
  if (typeof value === 'string') {
    const redacted = redactDiagnosticText(value);
    if (redacted.length > MAX_LOG_STRING_CHARS) {
      return `${redacted.slice(0, MAX_LOG_STRING_CHARS)}...[truncated]`;
    }
    return redacted;
  }
  return value;
}

function redactId(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (value.length <= 6) return value;
  return `...${value.slice(-6)}`;
}

/**
 * Scrub a log buffer of identifying / credential material before it leaves
 * the local machine — specifically, before /doctor feeds it to Claude (the
 * Anthropic API will see it) and before the analysis card lands in a
 * Feishu chat (the Lark server may cache card contents).
 *
 * Conservative: keeps log structure intact so Claude can still correlate by
 * traceId / phase / event. Only the *values* of identifying fields shrink
 * to a last-6-char suffix, and known credential fields become [REDACTED].
 *
 * Pattern-based on purpose — parsing each line as JSON would skip lines the
 * scrubber doesn't fully understand and is much slower for ~60KB of input.
 */
export function sanitizeLogsForDoctor(logs: string): string {
  let out = logs;
  // ID-like JSON fields → last 6 chars only. The 8-char minimum on the
  // value avoids matching short metadata that happens to share a key name.
  out = out.replace(
    /"(chatId|senderId|sender|openId|operatorId|userId|msgId|messageId)":"([^"]{8,})"/g,
    (_, key: string, val: string) => `"${key}":"…${val.slice(-6)}"`,
  );
  // Credential fields → fully redacted. Case-insensitive on the key.
  out = out.replace(
    /"(secret|app_secret|appSecret|token|access_token|tenant_access_token|app_access_token|authorization)":"[^"]*"/gi,
    (_, key: string) => `"${key}":"[REDACTED]"`,
  );
  out = redactJsonCredentialText(out);
  // URL-style tokens in error messages: `?access_token=t-xxx`.
  out = out.replace(
    /\b(access_token|tenant_access_token|app_access_token)=[A-Za-z0-9._\-+/=]+/g,
    '$1=[REDACTED]',
  );
  // HTTP Authorization headers embedded in stringified errors.
  out = out.replace(/\bBearer\s+[A-Za-z0-9._\-+/=]+/g, 'Bearer [REDACTED]');
  out = out.replace(/\bAuthorization\s*[:=]\s*\S+/gi, 'Authorization=[REDACTED]');
  out = out.replace(
    /"(prompt|stdout|stderr|env|proxy|attachmentPath|mediaPath|path|cwd|cwdRealpath|absPath)":[^,\n}]*/gi,
    (_, key: string) => `"${key}":"[REDACTED]"`,
  );
  return redactDiagnosticText(out);
}

export function redactDiagnosticText(text: string): string {
  let out = redactJsonCredentialText(text);
  out = redactResourceText(out);
  out = out.replace(/\b(Authorization\s*[:=]\s*Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, '$1[REDACTED]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._\-+/=]+/g, '$1[REDACTED]');
  out = out.replace(
    /\b(access_token|tenant_access_token|app_access_token|app_secret|appSecret|secret|token|doc_token|file_token|authorization)=([^&\s"',}]+)/gi,
    '$1=[REDACTED]',
  );
  out = out.replace(
    /(^|[\s"'=])((?:\/(?:Users|home|tmp|var|private|Volumes|opt|workspace|workspaces|mnt|app|srv|root|data)\/[^\s"',)]+))/g,
    '$1[REDACTED_PATH]',
  );
  out = out.replace(/(^|[\s"'=])(~\/[^\s"',)]+)/g, '$1[REDACTED_PATH]');
  out = out.replace(/[A-Za-z]:\\[^\s"',)]+/g, '[REDACTED_PATH]');
  return out;
}

function redactJsonCredentialText(text: string): string {
  return text
    .replace(CREDENTIAL_JSON_FIELD_RE, '$1[REDACTED]$2')
    .replace(ESCAPED_CREDENTIAL_JSON_FIELD_RE, '$1[REDACTED]$2');
}

function redactResourceText(text: string): string {
  return text
    .replace(RESOURCE_JSON_FIELD_RE, '$1[REDACTED_RESOURCE]$2')
    .replace(ESCAPED_RESOURCE_JSON_FIELD_RE, '$1[REDACTED_RESOURCE]$2')
    .replace(
      /<\s*(?:file|image|img|audio|video|media|folder)\b[^>]*\bkey\s*=\s*["'][^"']+["'][^>]*>/gi,
      '[REDACTED_RESOURCE]',
    )
    .replace(/!?\[[^\]]*]\((?:file|img|image|media)_[^)]+\)/gi, '[REDACTED_RESOURCE]')
    .replace(
      /\b(?:file|img|image|media)_(?:v\d+_)?[A-Za-z0-9][A-Za-z0-9._-]{8,}\b/g,
      '[REDACTED_RESOURCE]',
    );
}
