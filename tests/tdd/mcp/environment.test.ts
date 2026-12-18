/**
 * The `esi-mcp` command's configuration: which environment variables it
 * reads, how it signs in, and the errors that name a wrong variable.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EsiConfigurationError } from '../../../src/errors';
import { EsiTokenManager } from '../../../src/index';
import type { ILogger } from '../../../src/index';
import { environmentOptions, stderrLogger } from '../../../src/mcp/environment';

const USER_AGENT = 'esi-mcp-tests/1.0 (tests@example.com)';
const CHARACTER = 2112625428;

const quiet: ILogger = stderrLogger('silent', () => undefined);

function base64Url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** An unsigned token shaped like an EVE SSO access token. */
function accessTokenFor(characterId: number): string {
  return [
    base64Url({ alg: 'RS256', typ: 'JWT' }),
    base64Url({ sub: `CHARACTER:EVE:${characterId}`, name: 'Pilot' }),
    'signature',
  ].join('.');
}

function options(env: Record<string, string | undefined>) {
  return environmentOptions(
    { ESI_MCP_USER_AGENT: USER_AGENT, ...env },
    { logger: quiet },
  );
}

async function configurationError(
  promise: Promise<unknown>,
): Promise<EsiConfigurationError> {
  const error: unknown = await promise.then(
    () => undefined,
    (rejection: unknown) => rejection,
  );
  expect(error).toBeInstanceOf(EsiConfigurationError);
  return error as EsiConfigurationError;
}

afterEach(() => jest.restoreAllMocks());

describe('environmentOptions', () => {
  it('requires ESI_MCP_USER_AGENT and says what to put in it', async () => {
    const error = await configurationError(
      environmentOptions({}, { logger: quiet }),
    );
    expect(error.message).toContain('ESI_MCP_USER_AGENT');
  });

  it('treats a blank user agent as missing', async () => {
    const error = await configurationError(
      environmentOptions({ ESI_MCP_USER_AGENT: '   ' }, { logger: quiet }),
    );
    expect(error.message).toContain('ESI_MCP_USER_AGENT');
  });

  it('defaults to a public server: no identity, no writes, no item cap of its own', async () => {
    const result = await options({});
    expect(result.identity).toBeUndefined();
    expect(result.allowWrites).toBe(false);
    expect(result).not.toHaveProperty('maxItems');
    expect(result.client).toBeDefined();
  });

  it.each([
    ['true', true],
    ['false', false],
    ['', false],
  ])('reads ESI_MCP_ALLOW_WRITES=%j as %s', async (raw, expected) => {
    const result = await options({ ESI_MCP_ALLOW_WRITES: raw });
    expect(result.allowWrites).toBe(expected);
  });

  it('refuses an ESI_MCP_ALLOW_WRITES that is neither true nor false', async () => {
    const error = await configurationError(
      options({ ESI_MCP_ALLOW_WRITES: 'yes' }),
    );
    expect(error.message).toContain('ESI_MCP_ALLOW_WRITES');
    expect(error.message).toContain('yes');
  });

  it('reads ESI_MCP_MAX_ITEMS as a whole number', async () => {
    const result = await options({ ESI_MCP_MAX_ITEMS: '120' });
    expect(result.maxItems).toBe(120);
  });

  it.each(['ten', '1.5', '-3'])('refuses ESI_MCP_MAX_ITEMS=%s', async (raw) => {
    const error = await configurationError(options({ ESI_MCP_MAX_ITEMS: raw }));
    expect(error.message).toContain('ESI_MCP_MAX_ITEMS');
  });

  it('refuses an unknown ESI_MCP_LOG_LEVEL when it builds its own logger', async () => {
    const error = await configurationError(
      environmentOptions({
        ESI_MCP_USER_AGENT: USER_AGENT,
        ESI_MCP_LOG_LEVEL: 'loud',
      }),
    );
    expect(error.message).toContain('ESI_MCP_LOG_LEVEL');
  });

  it('accepts silent as a log level', async () => {
    const result = await environmentOptions({
      ESI_MCP_USER_AGENT: USER_AGENT,
      ESI_MCP_LOG_LEVEL: 'silent',
    });
    expect(result.client).toBeDefined();
  });

  it('signs in as the character of a lone access token', async () => {
    const token = accessTokenFor(CHARACTER);
    const result = await options({ ESI_ACCESS_TOKEN: token });
    expect(result.identity?.characterId).toBe(CHARACTER);
    await expect(result.identity?.accessToken()).resolves.toBe(token);
    expect(result.identity?.refreshAccessToken).toBeUndefined();
  });

  it('imports an access and refresh token pair and signs in through the token manager', async () => {
    const importToken = jest
      .spyOn(EsiTokenManager.prototype, 'importToken')
      .mockResolvedValue({ characterId: CHARACTER } as never);
    const token = accessTokenFor(CHARACTER);
    const result = await options({
      ESI_ACCESS_TOKEN: token,
      ESI_REFRESH_TOKEN: 'refresh-token',
      ESI_SSO_CLIENT_ID: 'client-id',
    });
    expect(importToken).toHaveBeenCalledWith({
      accessToken: token,
      refreshToken: 'refresh-token',
    });
    expect(result.identity?.characterId).toBe(CHARACTER);
    expect(typeof result.identity?.refreshAccessToken).toBe('function');
  });

  it('needs ESI_SSO_CLIENT_ID to refresh', async () => {
    const error = await configurationError(
      options({
        ESI_ACCESS_TOKEN: accessTokenFor(CHARACTER),
        ESI_REFRESH_TOKEN: 'refresh-token',
      }),
    );
    expect(error.message).toContain('ESI_SSO_CLIENT_ID');
  });

  describe('with a token file', () => {
    let directory: string;
    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'esi-mcp-env-'));
    });
    afterEach(() => rmSync(directory, { recursive: true, force: true }));

    it('signs in as the stored character ESI_MCP_CHARACTER_ID names', async () => {
      const result = await options({
        ESI_MCP_TOKEN_FILE: join(directory, 'tokens.json'),
        ESI_MCP_CHARACTER_ID: String(CHARACTER),
        ESI_SSO_CLIENT_ID: 'client-id',
      });
      expect(result.identity?.characterId).toBe(CHARACTER);
      expect(typeof result.identity?.refreshAccessToken).toBe('function');
    });

    it('refuses a token file without a character to sign in as', async () => {
      const error = await configurationError(
        options({
          ESI_MCP_TOKEN_FILE: join(directory, 'tokens.json'),
          ESI_SSO_CLIENT_ID: 'client-id',
        }),
      );
      expect(error.message).toContain('ESI_MCP_CHARACTER_ID');
    });

    it('refuses a character id that is not a number', async () => {
      const error = await configurationError(
        options({
          ESI_MCP_TOKEN_FILE: join(directory, 'tokens.json'),
          ESI_MCP_CHARACTER_ID: 'Pilot',
          ESI_SSO_CLIENT_ID: 'client-id',
        }),
      );
      expect(error.message).toContain('ESI_MCP_CHARACTER_ID');
    });
  });
});

describe('stderrLogger', () => {
  it('writes the enabled levels as one tagged line each, with the context as JSON', () => {
    const lines: string[] = [];
    const logger = stderrLogger('warn', (line) => lines.push(line));
    logger.error('failed', { status: 500 });
    logger.warn('slow');
    logger.info('hidden');
    logger.debug('hidden');
    expect(lines).toEqual([
      '[esi-mcp] error: failed {"status":500}',
      '[esi-mcp] warn: slow',
    ]);
  });

  it('reports which levels are enabled', () => {
    const logger = stderrLogger('info', () => undefined);
    expect(logger.isLevelEnabled?.('info')).toBe(true);
    expect(logger.isLevelEnabled?.('debug')).toBe(false);
  });

  it('writes nothing when silent', () => {
    const lines: string[] = [];
    const logger = stderrLogger('silent', (line) => lines.push(line));
    logger.fatal('even this');
    expect(lines).toEqual([]);
  });

  it('writes to stderr by default, never stdout', () => {
    const stderr = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const stdout = jest.spyOn(process.stdout, 'write');
    stderrLogger('error').error('to stderr');
    expect(stderr).toHaveBeenCalledWith('[esi-mcp] error: to stderr\n');
    expect(stdout).not.toHaveBeenCalled();
  });
});
