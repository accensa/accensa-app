/**
 * Structured logger with environment-variable-based log level filtering
 * and sensitive data redaction.
 *
 * Environment variable:
 * - LOG_LEVEL: The minimum log level to emit.
 *   Accepted values: 'debug', 'info', 'warn', 'error' (case-insensitive).
 *   Default: 'info'.
 *   An empty string or unset variable defaults to 'info' without a warning.
 *   Unrecognised values trigger a one-time console.warn warning and default to 'info'.
 */

/**
 * Single source of truth for sensitive keys and the environment variable that
 * holds each secret value. Object keys are matched case-insensitively; the
 * values are used for string replacement.
 */
const SENSITIVE_KEY_ENV_VARS = {
  database_url: 'DATABASE_URL',
  cron_secret: 'CRON_SECRET',
  merchant_public_key: 'MERCHANT_PUBLIC_KEY',
  webhook_url: 'WEBHOOK_URL',
  'x-signature': 'WEBHOOK_SIGNING_KEY',
} as const;

const SENSITIVE_KEYS = new Set(Object.keys(SENSITIVE_KEY_ENV_VARS));

/**
 * Single predicate for redaction: exact sensitive names plus common suffixes.
 * Used for both object key checks and selecting secrets for string replacement.
 */
export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return (
    SENSITIVE_KEYS.has(normalized) ||
    normalized === 'authorization' ||
    normalized === 'cookie' ||
    normalized === 'token' ||
    normalized === 'password' ||
    normalized === 'secret' ||
    normalized.endsWith('_key') ||
    normalized.endsWith('_secret')
  );
}

export const LOG_LEVELS = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
} as const);

export type LogLevel = keyof typeof LOG_LEVELS;

export const ACCEPTED_LOG_LEVELS: readonly LogLevel[] = Object.freeze(
  Object.keys(LOG_LEVELS) as LogLevel[],
);

let hasWarnedInvalidLogLevel = false;

export function getLogLevel(): number {
  const raw = process.env.LOG_LEVEL;
  if (raw === undefined || raw === '') {
    return LOG_LEVELS.info;
  }

  const level = raw.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(LOG_LEVELS, level)) {
    return LOG_LEVELS[level as LogLevel];
  }

  if (!hasWarnedInvalidLogLevel) {
    hasWarnedInvalidLogLevel = true;
    console.warn(
      `Unrecognised LOG_LEVEL ${JSON.stringify(raw)}; accepted levels are ${ACCEPTED_LOG_LEVELS.join(', ')}; defaulting to info`,
    );
  }

  return LOG_LEVELS.info;
}

export interface RedactOptions {
  /** Whether to include `Error.stack` when serialising Error instances. */
  includeStack?: boolean;
}

export function redact(obj: unknown, options: RedactOptions = {}): unknown {
  if (obj === null || obj === undefined) return obj;

  if (typeof obj === 'string') {
    // Also redact string values if they look like known sensitive environment variables
    const secrets = Object.entries(SENSITIVE_KEY_ENV_VARS)
      .filter(([key]) => isSensitiveKey(key))
      .map(([, envVar]) => process.env[envVar])
      .filter(Boolean) as string[];

    let redactedString = obj;
    for (const secret of secrets) {
      if (secret && redactedString.includes(secret)) {
        redactedString = redactedString.replaceAll(secret, '[REDACTED]');
      }
    }
    return redactedString;
  }

  if (typeof obj !== 'object') return obj;

  if (obj instanceof Error) {
    const serialized: Record<string, unknown> = {
      name: obj.name,
      message: obj.message,
    };
    if (options.includeStack && obj.stack !== undefined) {
      serialized.stack = obj.stack;
    }
    for (const [key, value] of Object.entries(obj)) {
      if (!(key in serialized)) {
        serialized[key] = value;
      }
    }
    return redact(serialized, options);
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => redact(item, options));
  }

  const redactedObj: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (isSensitiveKey(key)) {
      redactedObj[key] = '[REDACTED]';
    } else {
      redactedObj[key] =
        typeof value === 'object' || typeof value === 'string' ? redact(value, options) : value;
    }
  }
  return redactedObj;
}

function logMessage(level: string, message: string, meta?: Record<string, unknown>) {
  if (LOG_LEVELS[level as LogLevel] < getLogLevel()) return;

  const includeStack = level === 'debug';
  const entry = {
    level,
    message,
    timestamp: new Date().toISOString(),
    ...((redact(meta || {}, { includeStack }) as object) || {}),
  };

  console.log(JSON.stringify(entry));
}

export const logger = {
  debug: (message: string, meta?: Record<string, unknown>) => logMessage('debug', message, meta),
  info: (message: string, meta?: Record<string, unknown>) => logMessage('info', message, meta),
  warn: (message: string, meta?: Record<string, unknown>) => logMessage('warn', message, meta),
  error: (message: string, meta?: Record<string, unknown>) => logMessage('error', message, meta),
};
