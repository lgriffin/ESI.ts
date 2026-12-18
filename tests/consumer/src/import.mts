/**
 * An ES module consumer. tsc type-checks this file under `module: nodenext`
 * (so every import resolves through the `import` condition of `exports` and
 * its `types`), emits `out/import.mjs`, and the runner executes it with node.
 *
 * Every sub-path in the package's `exports` map must be imported here; the
 * runner fails if one is missing.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
  EsiClient,
  EsiClientBuilder,
  EsiError as RootEsiError,
  identityFromToken as rootIdentityFromToken,
  isValidationError,
  schemas,
  type PublicCustomEsiClient,
  type ServerStatus,
} from '@lgriffin/esi.ts';
import {
  EsiError,
  EsiValidationError,
  isEsiError,
  isNotFound,
  isRetryable,
  isValidationError as isValidationErrorFromErrors,
} from '@lgriffin/esi.ts/errors';
import {
  CharacterInfoSchema,
  ServerStatusSchema,
} from '@lgriffin/esi.ts/schemas';
import { createMockTransport, TestDataFactory } from '@lgriffin/esi.ts/testing';
import {
  createEsi,
  identityFromToken,
  type Esi,
  type Identity,
} from '@lgriffin/esi.ts/client';
import { MemorySdeProvider, type EveType } from '@lgriffin/esi.ts/sde';
import { MemorySdeProvider as MemoryOnlyProvider } from '@lgriffin/esi.ts/sde/memory';
import { createEsiMcpServer, allEsiMcpTools } from '@lgriffin/esi.ts/mcp';
import * as rootModule from '@lgriffin/esi.ts';
import * as errorsModule from '@lgriffin/esi.ts/errors';
import * as schemasModule from '@lgriffin/esi.ts/schemas';
import * as testingModule from '@lgriffin/esi.ts/testing';
import * as clientModule from '@lgriffin/esi.ts/client';
import * as sdeModule from '@lgriffin/esi.ts/sde';
import * as sdeMemoryModule from '@lgriffin/esi.ts/sde/memory';
import * as mcpModule from '@lgriffin/esi.ts/mcp';

const require = createRequire(import.meta.url);
const pkg = require('@lgriffin/esi.ts/package.json') as { version: string };

const STATUS = {
  players: 12345,
  server_version: '2345678',
  start_time: '2026-09-16T11:00:00Z',
  vip: false,
};

function stubFetch(body: unknown, status = 200): void {
  globalThis.fetch = async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
}

/** Stubs fetch with `body` and returns a reader of the Authorization header last sent. */
function recordAuthorization(body: unknown): () => string | null | undefined {
  let sent: string | null | undefined;
  globalThis.fetch = async (_input, init) => {
    sent = new Headers(init?.headers).get('authorization');
    return new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
    });
  };
  return () => sent;
}

assert.equal(typeof pkg.version, 'string');

// esi-23g.29: the `import` condition resolves to ES module declarations
// (.d.mts), matching the .mjs it loads. Declarations TypeScript reads as
// CommonJS give every namespace a synthesised `default` (module.exports), so
// `import esi from '@lgriffin/esi.ts'` type-checks and then fails to load.
type HasDefault<M> = 'default' extends keyof M ? true : false;
const esmTyped: [
  HasDefault<typeof rootModule>,
  HasDefault<typeof errorsModule>,
  HasDefault<typeof schemasModule>,
  HasDefault<typeof testingModule>,
  HasDefault<typeof clientModule>,
  HasDefault<typeof sdeModule>,
  HasDefault<typeof sdeMemoryModule>,
  HasDefault<typeof mcpModule>,
] = [false, false, false, false, false, false, false, false];
for (const [index, namespace] of [
  rootModule,
  errorsModule,
  schemasModule,
  testingModule,
  clientModule,
  sdeModule,
  sdeMemoryModule,
  mcpModule,
].entries()) {
  assert.equal(esmTyped[index], 'default' in namespace, `sub-path ${index}`);
}

// The root entry: a real client, its pipeline and response validation.
const client = new EsiClient({
  clientId: 'consumer-contract',
  logLevel: 'error',
});
try {
  stubFetch(STATUS);
  const status: ServerStatus = await client.status.getStatus();
  const players: number = status.players;
  assert.equal(players, STATUS.players);

  stubFetch({ players: 'not a number' });
  client.clearCache();
  const failure = await client.status.getStatus().then(
    () => assert.fail('a malformed body should be rejected'),
    (err: unknown) => err,
  );
  assert.ok(isValidationError(failure), 'root isValidationError');
  assert.ok(failure instanceof RootEsiError, 'instanceof the root EsiError');
  // ./errors shares its classes and guards with the root entry, so they
  // recognise what the root client throws (esi-v2s.15).
  assert.equal(
    EsiError,
    RootEsiError,
    './errors EsiError is the root EsiError',
  );
  assert.ok(isEsiError(failure), './errors isEsiError on a client error');
  assert.ok(failure instanceof EsiError, 'instanceof the ./errors EsiError');
  assert.ok(
    isValidationErrorFromErrors(failure),
    './errors isValidationError on a client error',
  );

  stubFetch({ error: 'Not found' }, 404);
  client.clearCache();
  const notFound = await client.status.getStatus().then(
    () => assert.fail('a 404 should be rejected'),
    (err: unknown) => err,
  );
  assert.ok(isNotFound(notFound), './errors isNotFound on a client 404');
  assert.ok(!isRetryable(notFound), './errors isRetryable on a client 404');
} finally {
  client.shutdown();
}

// The root entry's identity views and public-only builder: a view sends its
// identity's token, and a public custom client sends none.
const viewed = new EsiClient({
  clientId: 'consumer-contract',
  logLevel: 'error',
});
try {
  const viewAuthorization = recordAuthorization(42.5);
  const pilot: EsiClient = viewed.as(rootIdentityFromToken('consumer-token'));
  const viewBalance: number = await pilot.wallet.getCharacterWallet(90000001);
  assert.equal(viewBalance, 42.5);
  assert.equal(viewAuthorization(), 'Bearer consumer-token');
} finally {
  viewed.shutdown();
}
const pub: PublicCustomEsiClient = new EsiClientBuilder()
  .addClients(['status'])
  .withClientId('consumer-contract')
  .withAccessToken('consumer-token')
  .buildPublic();
try {
  const publicAuthorization = recordAuthorization(STATUS);
  const pubStatus = await pub.status!.getStatus();
  assert.equal(pubStatus.players, STATUS.players);
  assert.equal(publicAuthorization(), null, 'a public client sends no token');
} finally {
  pub.shutdown();
}

// ./client: one runtime, a public view and a view for an identity, through
// the generated operations and the same pipeline.
const esi: Esi = createEsi({
  userAgent: 'consumer-contract/1.0 (ci@example.com)',
  logLevel: 'error',
});
stubFetch(STATUS);
const publicPlayers: number = (await esi.public.status.get()).players;
assert.equal(publicPlayers, STATUS.players);
const identity: Identity = identityFromToken('consumer-token');
stubFetch(42.5);
const balance: number = await esi.as(identity).character(90000001).wallet.get();
assert.equal(balance, 42.5);
assert.throws(
  () => createEsi({ userAgent: '' }),
  /VALIDATION_ERROR/,
  './client refuses an empty user agent',
);

// ./testing: a mock transport under a runtime, answering by path template
// and recording what the view sent.
const transport = createMockTransport().respond({
  method: 'GET',
  path: '/characters/{character_id}/wallet',
  body: 7.5,
});
const mocked: Esi = createEsi({
  userAgent: 'consumer-contract/1.0 (ci@example.com)',
  logLevel: 'error',
  transport,
});
const mockedBalance: number = await mocked
  .as(identity)
  .character(90000001)
  .wallet.get();
assert.equal(mockedBalance, 7.5);
assert.equal(transport.sent.length, 1);
assert.equal(
  transport.sent[0]?.headers['authorization'],
  'Bearer consumer-token',
);
assert.deepEqual(transport.unrouted, []);
mocked.shutdown();

// ./errors
const validation = new EsiValidationError('https://esi.evetech.net/status', {});
assert.ok(validation instanceof EsiError);
assert.equal(validation.direction, 'response');

// ./schemas, and the same schemas through the root namespace
const character = TestDataFactory.createCharacterInfo();
assert.ok(CharacterInfoSchema.safeParse(character).success);
assert.ok(schemas.ServerStatusSchema.safeParse(STATUS).success);
assert.ok(!ServerStatusSchema.safeParse({}).success);

// ./sde and ./sde/memory
const type = {
  typeId: 587,
  groupId: 25,
  mass: 1_067_000,
  name: 'Rifter',
  portionSize: 1,
  published: true,
  packagedVolume: 2500,
  volume: 27_289,
  radius: 31,
  description: null,
} as EveType;
assert.equal(
  new MemorySdeProvider({ types: [type] }).getType(587)?.name,
  'Rifter',
);
assert.equal(
  new MemoryOnlyProvider({ types: [type] }).getType(587)?.name,
  'Rifter',
);

// ./mcp: a server over a real client lists its tools without a request
assert.ok(allEsiMcpTools.length > 20);
assert.equal(
  typeof createEsiMcpServer({
    client: new EsiClient({
      userAgent: 'consumer-contract/1.0 (ci@example.com)',
    }),
  }).connect,
  'function',
);

console.log(`import: @lgriffin/esi.ts ${pkg.version} OK`);
