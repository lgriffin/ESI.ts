/**
 * esi_find_endpoint and esi_call_endpoint over a real EsiClient and the
 * mock transport: the catalogue they read (`describeEndpoints()` on every
 * domain client), how named arguments become path and query parameters,
 * and the calls they refuse before sending a request.
 */
import { EsiClient, identityFromToken } from '../../../src/index';
import { allEsiMcpTools } from '../../../src/mcp';
import type { EsiMcpToolContext } from '../../../src/mcp';
import { createMockTransport } from '../../../src/testing';

const PILOT = 2112625428;

function setup(signedIn = false) {
  const transport = createMockTransport();
  const client = new EsiClient({
    userAgent: 'catalogue-tests/1.0 (t@example.com)',
    transport,
    retryConfig: { maxRetries: 0 },
    logLevel: 'error',
  });
  const context: EsiMcpToolContext = {
    client,
    character: signedIn
      ? {
          characterId: PILOT,
          client: client.as({
            ...identityFromToken('pilot-token'),
            characterId: PILOT,
          }),
        }
      : undefined,
    maxItems: 50,
  };
  return { transport, client, context };
}

function run(
  name: string,
  input: Record<string, unknown>,
  context: EsiMcpToolContext,
): Promise<any> {
  const tool = allEsiMcpTools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool.run(input as never, context);
}

const find = (query: string, context: EsiMcpToolContext, extra = {}) =>
  run('esi_find_endpoint', { query, offset: 0, ...extra }, context);
const call = (input: Record<string, unknown>, context: EsiMcpToolContext) =>
  run('esi_call_endpoint', { arguments: {}, offset: 0, ...input }, context);

describe('describeEndpoints', () => {
  it('describes each endpoint of a domain client with its arguments in call order', () => {
    const { client } = setup();
    expect(client.market.describeEndpoints()).toContainEqual({
      name: 'getMarketOrders',
      method: 'GET',
      path: 'markets/{regionId}/orders/',
      requiresAuth: false,
      scopes: [],
      arguments: ['regionId', 'orderType', 'typeId'],
      hasBody: false,
      deprecated: false,
    });
  });

  it('names the scopes of every endpoint that needs a token', () => {
    const { client } = setup();
    const wallet = client.wallet
      .describeEndpoints()
      .find((e) => e.name === 'getCharacterWallet');
    expect(wallet?.scopes).toEqual(['esi-wallet.read_character_wallet.v1']);
    const missing = Object.values(client)
      .concat(
        Object.getOwnPropertyNames(EsiClient.prototype).map((name) =>
          Reflect.get(client, name),
        ),
      )
      .filter((domain) => typeof domain?.describeEndpoints === 'function')
      .flatMap((domain) => domain.describeEndpoints())
      .filter(
        (endpoint: { requiresAuth: boolean; scopes: string[] }) =>
          endpoint.requiresAuth && endpoint.scopes.length === 0,
      );
    expect(missing).toEqual([]);
  });

  it('marks endpoints that take a body', () => {
    const { client } = setup();
    const names = client.universe
      .describeEndpoints()
      .find((e) => e.name === 'postBulkNamesToIds');
    expect(names?.hasBody).toBe(true);
  });
});

describe('esi_find_endpoint', () => {
  it('lists only GET endpoints', async () => {
    const { context } = setup();
    const result = await find('names', context);
    expect(
      result.endpoints.map((e: { endpoint: string }) => e.endpoint),
    ).not.toContain('postBulkNamesToIds');
  });

  it('matches every word, across client, camelCase endpoint name and path', async () => {
    const { context } = setup();
    const result = await find('Sovereignty campaigns', context);
    expect(result.endpoints).toEqual([
      expect.objectContaining({
        client: 'sovereignty',
        endpoint: 'getSovereigntyCampaigns',
        path: 'sovereignty/campaigns',
      }),
    ]);
  });

  it('says whether the server is signed in, and pages the matches', async () => {
    const { context } = setup(true);
    const result = await find('character', context, { limit: 2 });
    expect(result.signedIn).toBe(true);
    expect(result.endpoints).toHaveLength(2);
    expect(result.page.nextOffset).toBe(2);
  });
});

describe('esi_call_endpoint', () => {
  it('refuses an endpoint that is not in the catalogue, naming the search tool', async () => {
    const { context, transport } = setup();
    await expect(
      call({ client: 'ui', endpoint: 'setAutopilotWaypoint' }, context),
    ).rejects.toThrow(/esi_find_endpoint/);
    expect(transport.sent).toEqual([]);
  });

  it('refuses a call missing a path argument', async () => {
    const { context, transport } = setup();
    await expect(
      call(
        {
          client: 'market',
          endpoint: 'getMarketHistory',
          arguments: { typeId: 34 },
        },
        context,
      ),
    ).rejects.toThrow('getMarketHistory needs regionId.');
    expect(transport.sent).toEqual([]);
  });

  it('leaves an optional query argument out of the URL', async () => {
    const { context, transport } = setup();
    transport.respond({ path: '/markets/10000002/orders', body: [] });
    await call(
      {
        client: 'market',
        endpoint: 'getMarketOrders',
        arguments: { regionId: 10000002, orderType: 'sell' },
      },
      context,
    );
    const url = new URL(transport.sent[0]!.url);
    expect(url.searchParams.get('order_type')).toBe('sell');
    expect(url.searchParams.has('type_id')).toBe(false);
  });

  it('returns an object answer whole', async () => {
    const { context, transport } = setup();
    transport.respond({
      path: '/alliances/99000006',
      body: {
        name: 'Everto Rex Regis',
        ticker: '666',
        creator_corporation_id: 98000001,
        creator_id: 90000001,
        date_founded: '2010-01-01T00:00:00Z',
      },
    });
    const result = await call(
      {
        client: 'alliance',
        endpoint: 'getAllianceById',
        arguments: { allianceId: 99000006 },
      },
      context,
    );
    expect(result).toEqual({
      client: 'alliance',
      endpoint: 'getAllianceById',
      data: expect.objectContaining({ name: 'Everto Rex Regis' }),
    });
  });

  it('needs a signed-in character for an endpoint that needs a token', async () => {
    const { context, transport } = setup();
    await expect(
      call({ client: 'wallet', endpoint: 'getCharacterWallet' }, context),
    ).rejects.toThrow(/signed-in character/);
    expect(transport.sent).toEqual([]);
  });

  it("runs a token endpoint as the signed-in character, defaulting characterId to the pilot's", async () => {
    const { context, transport } = setup(true);
    transport.respond({ path: `/characters/${PILOT}/wallet`, body: 1234.5 });
    const result = await call(
      { client: 'wallet', endpoint: 'getCharacterWallet' },
      context,
    );
    expect(result.data).toBe(1234.5);
    expect(transport.sent[0]!.headers['authorization']).toBe(
      'Bearer pilot-token',
    );
  });
});
