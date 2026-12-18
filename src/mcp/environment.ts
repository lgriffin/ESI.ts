/**
 * Server options from environment variables, for the `esi-mcp` command.
 *
 * MCP clients start a local server as a child process and pass it settings
 * as environment variables, so this is the command's whole configuration.
 * The token variables are the ones `npm run token:create` writes to `.env`.
 *
 * | Variable                 | Meaning                                                                 |
 * | ------------------------ | ----------------------------------------------------------------------- |
 * | `ESI_MCP_USER_AGENT`     | Required. Names the application and a contact, as CCP asks.            |
 * | `ESI_ACCESS_TOKEN`       | An SSO access token: sign in as its character.                          |
 * | `ESI_REFRESH_TOKEN`      | With `ESI_SSO_CLIENT_ID`, keeps the access token fresh.                  |
 * | `ESI_SSO_CLIENT_ID`      | The SSO application the tokens were issued to.                          |
 * | `ESI_SSO_CLIENT_SECRET`  | Its secret, for a confidential application.                              |
 * | `ESI_MCP_TOKEN_FILE`     | Keep refreshed tokens in this file (`FileTokenStorage`, locked).        |
 * | `ESI_MCP_CHARACTER_ID`   | With a token file: sign in as this stored character.                    |
 * | `ESI_MCP_ALLOW_WRITES`   | `true` registers the write tools. Default `false`.                       |
 * | `ESI_MCP_MAX_ITEMS`      | Most list items per result, 1 to 500. Default 50.                        |
 * | `ESI_MCP_LOG_LEVEL`      | Log level for stderr: `fatal` to `trace`, or `silent`. Default `warn`.   |
 */
import {
  EsiClient,
  EsiTokenManager,
  FileTokenStorage,
  identityFromToken,
} from '../index';
import type { ILogger, Identity, LoggerLevel } from '../index';
import { EsiConfigurationError } from '../errors';
import type { EsiMcpServerOptions } from './types';

/** The environment variables the command reads. */
export type EsiMcpEnvironment = Readonly<Record<string, string | undefined>>;

/** What a caller can supply besides the environment. */
export interface EnvironmentOverrides {
  /** Where log lines go. Default a logger writing to stderr. */
  readonly logger?: ILogger | undefined;
}

const LEVELS: readonly LoggerLevel[] = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
];

function value(env: EsiMcpEnvironment, name: string): string | undefined {
  const raw = new Map(Object.entries(env)).get(name)?.trim();
  return raw === undefined || raw === '' ? undefined : raw;
}

function fail(message: string): never {
  throw new EsiConfigurationError('CONFIGURATION_ERROR', message);
}

function booleanValue(env: EsiMcpEnvironment, name: string): boolean {
  const raw = value(env, name);
  if (raw === undefined || raw === 'false') return false;
  if (raw === 'true') return true;
  return fail(`${name} must be true or false, not ${raw}.`);
}

function integerValue(
  env: EsiMcpEnvironment,
  name: string,
): number | undefined {
  const raw = value(env, name);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw))
    return fail(`${name} must be a whole number, not ${raw}.`);
  return Number(raw);
}

/**
 * A logger that writes to stderr. stdout carries the MCP protocol, so a log
 * line there would corrupt it.
 */
export function stderrLogger(
  level: LoggerLevel | 'silent',
  write: (line: string) => void = (line) => process.stderr.write(`${line}\n`),
): ILogger {
  const threshold = level === 'silent' ? -1 : LEVELS.indexOf(level);
  const enabled = (at: LoggerLevel): boolean => LEVELS.indexOf(at) <= threshold;
  const line =
    (at: LoggerLevel) =>
    (message: string, context?: Record<string, unknown>): void => {
      if (!enabled(at)) return;
      const fields = context ? ` ${JSON.stringify(context)}` : '';
      write(`[esi-mcp] ${at}: ${message}${fields}`);
    };
  return {
    fatal: line('fatal'),
    error: line('error'),
    warn: line('warn'),
    info: line('info'),
    debug: line('debug'),
    trace: line('trace'),
    isLevelEnabled: enabled,
  };
}

function logLevel(env: EsiMcpEnvironment): LoggerLevel | 'silent' {
  const raw = value(env, 'ESI_MCP_LOG_LEVEL') ?? 'warn';
  if (raw === 'silent' || (LEVELS as readonly string[]).includes(raw)) {
    return raw as LoggerLevel | 'silent';
  }
  return fail(
    `ESI_MCP_LOG_LEVEL must be one of ${LEVELS.join(', ')} or silent, not ${raw}.`,
  );
}

async function signIn(
  env: EsiMcpEnvironment,
  logger: ILogger,
): Promise<Identity | undefined> {
  const accessToken = value(env, 'ESI_ACCESS_TOKEN');
  const refreshToken = value(env, 'ESI_REFRESH_TOKEN');
  const clientId = value(env, 'ESI_SSO_CLIENT_ID');
  const tokenFile = value(env, 'ESI_MCP_TOKEN_FILE');
  const storedCharacter = integerValue(env, 'ESI_MCP_CHARACTER_ID');

  const refreshing = refreshToken !== undefined || tokenFile !== undefined;
  if (!refreshing) {
    return accessToken === undefined
      ? undefined
      : identityFromToken(accessToken);
  }
  if (clientId === undefined) {
    return fail(
      'ESI_SSO_CLIENT_ID is needed to refresh tokens (ESI_REFRESH_TOKEN or ESI_MCP_TOKEN_FILE).',
    );
  }
  const tokens = new EsiTokenManager({
    clientId,
    clientSecret: value(env, 'ESI_SSO_CLIENT_SECRET'),
    logger,
    ...(tokenFile === undefined
      ? {}
      : { storage: new FileTokenStorage(tokenFile, { lock: true }) }),
  });
  if (accessToken !== undefined && refreshToken !== undefined) {
    const stored = await tokens.importToken({ accessToken, refreshToken });
    return tokens.identity(stored.characterId);
  }
  if (storedCharacter !== undefined) {
    return tokens.identity(storedCharacter);
  }
  return fail(
    'Set ESI_ACCESS_TOKEN and ESI_REFRESH_TOKEN, or ESI_MCP_TOKEN_FILE and ESI_MCP_CHARACTER_ID, to sign in.',
  );
}

/**
 * Reads the server's options from `env`.
 *
 * @throws EsiConfigurationError naming the variable that is missing or wrong.
 */
export async function environmentOptions(
  env: EsiMcpEnvironment,
  overrides: EnvironmentOverrides = {},
): Promise<EsiMcpServerOptions> {
  const userAgent = value(env, 'ESI_MCP_USER_AGENT');
  if (userAgent === undefined) {
    return fail(
      'ESI_MCP_USER_AGENT is required: name your application and a contact, for example "my-agent/1.0 (me@example.com)".',
    );
  }
  const logger = overrides.logger ?? stderrLogger(logLevel(env));
  const client = new EsiClient({ userAgent, logger });
  const identity = await signIn(env, logger);
  const maxItems = integerValue(env, 'ESI_MCP_MAX_ITEMS');
  return {
    client,
    ...(identity === undefined ? {} : { identity }),
    allowWrites: booleanValue(env, 'ESI_MCP_ALLOW_WRITES'),
    ...(maxItems === undefined ? {} : { maxItems }),
  };
}
