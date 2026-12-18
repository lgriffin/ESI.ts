import {
  CircuitOpenError,
  EsiConfigurationError,
  EsiError,
  EsiValidationError,
  SsoError,
} from '../../../src/errors';
import {
  describeError,
  errorResult,
  redactTokens,
  successResult,
} from '../../../src/mcp';
import { z } from 'zod';

const JWT =
  'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJDSEFSQUNURVI6RVZFOjEyMyJ9.c2lnbmF0dXJlLWJ5dGVz';

describe('redactTokens', () => {
  it.each([
    [
      'a bearer header value',
      `Authorization: Bearer abc.def`,
      'Authorization: [redacted]',
    ],
    ['a JWT', `token ${JWT} rejected`, 'token [redacted] rejected'],
    [
      'a long opaque token',
      `refresh ${'a'.repeat(48)} expired`,
      'refresh [redacted] expired',
    ],
  ])('removes %s', (_what, text, expected) => {
    expect(redactTokens(text)).toBe(expected);
  });

  it('keeps ordinary text, IDs and short words', () => {
    const text = 'Type 34 not found in region 10000002 (HTTP 404)';
    expect(redactTokens(text)).toBe(text);
  });
});

describe('successResult', () => {
  it('carries the data as structured content and as JSON text', () => {
    const result = successResult({ status: { players: 1 } });
    expect(result.structuredContent).toEqual({ status: { players: 1 } });
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      status: { players: 1 },
    });
    expect(result.isError).toBeUndefined();
  });
});

describe('describeError', () => {
  it('names an ESI status and its retryability', () => {
    expect(describeError(new EsiError(404, 'Type not found'))).toEqual({
      kind: 'esi',
      message: 'Type not found',
      retryable: false,
      status: 404,
    });
    expect(describeError(new EsiError(503, 'Unavailable'))).toMatchObject({
      kind: 'esi',
      status: 503,
      retryable: true,
    });
  });

  it('leaves out a status of 0', () => {
    expect(describeError(new EsiError(0, 'network'))).not.toHaveProperty(
      'status',
    );
  });

  it('reports an open circuit as retryable', () => {
    const error = new CircuitOpenError('/status/', 5, 30_000);
    expect(describeError(error)).toMatchObject({
      kind: 'circuit-open',
      retryable: true,
    });
  });

  it('reports a validation failure as not retryable', () => {
    const parsed = z.object({ a: z.string() }).safeParse({});
    const error = new EsiValidationError(
      'https://esi.evetech.net/status',
      parsed.success ? undefined : parsed.error,
    );
    expect(describeError(error)).toMatchObject({
      kind: 'validation',
      retryable: false,
    });
  });

  it('reports a configuration fault', () => {
    expect(
      describeError(new EsiConfigurationError('NO_AUTH_TOKEN', 'no token')),
    ).toMatchObject({ kind: 'configuration', retryable: false });
  });

  it('reports an SSO failure as an auth error', () => {
    expect(
      describeError(new SsoError(400, 'invalid_grant', 'refresh failed')),
    ).toMatchObject({
      kind: 'auth',
      retryable: false,
    });
  });

  it('hides the message of an error the library did not raise', () => {
    const info = describeError(new Error(`secret ${JWT}`));
    expect(info).toEqual({
      kind: 'internal',
      message: 'The tool failed for a reason the library did not classify.',
      retryable: false,
    });
  });

  it('redacts a token from an ESI error message', () => {
    expect(describeError(new EsiError(400, `bad ${JWT}`)).message).toBe(
      'bad [redacted]',
    );
  });
});

describe('errorResult', () => {
  it('marks the result as an error and advises against a retry that cannot help', () => {
    const result = errorResult(new EsiError(404, 'Type not found'));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(
      'esi error (HTTP 404): Type not found Trying again with the same arguments will fail the same way.',
    );
    expect(result.structuredContent).toEqual({
      error: {
        kind: 'esi',
        message: 'Type not found',
        retryable: false,
        status: 404,
      },
    });
  });

  it('advises a later retry when one can help', () => {
    expect(
      errorResult(new EsiError(502, 'Bad gateway')).content[0]!.text,
    ).toContain('Trying again later may succeed.');
  });
});
