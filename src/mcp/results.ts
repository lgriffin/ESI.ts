/**
 * How a tool's answer, or its failure, becomes an MCP tool result.
 *
 * Success: the object the tool returned is the result's `structuredContent`,
 * and its JSON is the text, for clients that read only text.
 *
 * Failure: a result with `isError` set, never a protocol error, so the agent
 * sees what went wrong and can act on it. The text says what kind of failure
 * it was and whether trying again can help; `structuredContent.error` holds
 * the same as fields. Messages come from the library's error classes, which
 * already redact URLs (SEC-03), and any token-shaped text left in them is
 * redacted here as well, so no credential reaches the agent.
 */
import {
  isAuthError,
  isCircuitOpen,
  isConfigurationError,
  isEsiError,
  isValidationError,
} from '../errors';

/** The result a tool call answers with, as the MCP SDK expects it. */
export interface EsiMcpToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}

/** What kind of failure a tool met. */
export type EsiMcpErrorKind =
  'esi' | 'circuit-open' | 'validation' | 'configuration' | 'auth' | 'internal';

/** The `error` field of a failed tool result. */
export interface EsiMcpErrorInfo {
  readonly kind: EsiMcpErrorKind;
  readonly message: string;
  /** Whether the same call may succeed if tried again later. */
  readonly retryable: boolean;
  /** The HTTP status ESI answered with, when it answered. */
  readonly status?: number;
}

/** A JWT, a bearer header value, or a long opaque token. */
const TOKEN_PATTERN =
  /\bBearer\s+\S+|\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,}|\b[A-Za-z0-9+/_-]{40,}={0,2}/g;

/** Removes anything token-shaped from text bound for an agent. */
export function redactTokens(text: string): string {
  return text.replace(TOKEN_PATTERN, '[redacted]');
}

/** A successful result carrying `data`. */
export function successResult(data: Record<string, unknown>): EsiMcpToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

/** Classifies `error` for the agent. */
export function describeError(error: unknown): EsiMcpErrorInfo {
  if (isCircuitOpen(error)) {
    return {
      kind: 'circuit-open',
      message: redactTokens(error.message),
      retryable: true,
    };
  }
  if (isValidationError(error)) {
    return {
      kind: 'validation',
      message: redactTokens(error.message),
      retryable: false,
    };
  }
  if (isConfigurationError(error)) {
    return {
      kind: 'configuration',
      message: redactTokens(error.message),
      retryable: false,
    };
  }
  if (isEsiError(error)) {
    return {
      kind: 'esi',
      message: redactTokens(error.message),
      retryable: error.retryable,
      ...(error.statusCode > 0 ? { status: error.statusCode } : {}),
    };
  }
  if (isAuthError(error)) {
    return {
      kind: 'auth',
      message: redactTokens(error.message),
      retryable: false,
    };
  }
  return {
    kind: 'internal',
    message: 'The tool failed for a reason the library did not classify.',
    retryable: false,
  };
}

/** A failed result for `error`. */
export function errorResult(error: unknown): EsiMcpToolResult {
  const info = describeError(error);
  const status = info.status === undefined ? '' : ` (HTTP ${info.status})`;
  const advice = info.retryable
    ? 'Trying again later may succeed.'
    : 'Trying again with the same arguments will fail the same way.';
  return {
    content: [
      {
        type: 'text',
        text: `${info.kind} error${status}: ${info.message} ${advice}`,
      },
    ],
    structuredContent: { error: info },
    isError: true,
  };
}
