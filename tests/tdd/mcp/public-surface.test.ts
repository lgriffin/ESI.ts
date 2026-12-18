/**
 * The exported names of `./mcp` and the two root additions it rests on,
 * used the way a consumer uses them: the limits, the result and paging
 * shapes, a custom tool definition, the transport and server contract over
 * the SDK's in-memory pair, and the endpoint description and order-book
 * options on the custom clients.
 */
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { EsiClient } from '../../../src/index';
import type {
  EsiEndpointDescription,
  MarketOrdersOptions,
} from '../../../src/index';
import {
  createEsiMcpServer,
  DEFAULT_MAX_ITEMS,
  describeError,
  environmentOptions,
  errorResult,
  MAX_ITEMS_CEILING,
  pageOf,
  selectEsiMcpTools,
  successResult,
} from '../../../src/mcp';
import type {
  EsiMcpCharacter,
  EsiMcpEnvironment,
  EsiMcpErrorInfo,
  EsiMcpErrorKind,
  EsiMcpServer,
  EsiMcpToolAccess,
  EsiMcpToolDefinition,
  EsiMcpToolResult,
  EsiMcpTransport,
  Page,
  PageInfo,
} from '../../../src/mcp';
import { createMockTransport } from '../../../src/testing';

function newClient() {
  const transport = createMockTransport();
  const client = new EsiClient({
    userAgent: 'surface-tests/1.0 (t@example.com)',
    transport,
    retryConfig: { maxRetries: 0 },
    logLevel: 'error',
  });
  return { client, transport };
}

describe('./mcp limits', () => {
  it('defaults to 50 items a result and allows at most 500', () => {
    expect(DEFAULT_MAX_ITEMS).toBe(50);
    expect(MAX_ITEMS_CEILING).toBe(500);
  });

  it('accepts the ceiling and refuses one past it', () => {
    const { client } = newClient();
    expect(() =>
      createEsiMcpServer({ client, maxItems: MAX_ITEMS_CEILING }),
    ).not.toThrow();
    expect(() =>
      createEsiMcpServer({ client, maxItems: MAX_ITEMS_CEILING + 1 }),
    ).toThrow(/maxItems/);
  });
});

describe('./mcp result and paging shapes', () => {
  it('pages a list into a Page with its PageInfo', () => {
    const page: Page<number> = pageOf([1, 2, 3], { limit: 2 }, 50);
    const info: PageInfo = page.page;
    expect(page.items).toEqual([1, 2]);
    expect(info).toEqual({ total: 3, offset: 0, returned: 2, nextOffset: 2 });
  });

  it('carries the data of a success as structured content and text', () => {
    const result: EsiMcpToolResult = successResult({ players: 1 });
    expect(result.structuredContent).toEqual({ players: 1 });
    expect(result.content[0]?.text).toBe('{"players":1}');
    expect(result.isError).toBeUndefined();
  });

  it('describes a plain failure as an internal, non-retryable error', () => {
    const info: EsiMcpErrorInfo = describeError(new Error('boom'));
    const kind: EsiMcpErrorKind = info.kind;
    expect(kind).toBe('internal');
    expect(info.retryable).toBe(false);
    const result: EsiMcpToolResult = errorResult(new Error('boom'));
    expect(result.isError).toBe(true);
    expect(result.structuredContent['error']).toEqual(info);
  });

  it('reads server options from an environment record', async () => {
    const environment: EsiMcpEnvironment = {
      ESI_MCP_USER_AGENT: 'surface-tests/1.0 (t@example.com)',
      ESI_MCP_MAX_ITEMS: '20',
      ESI_MCP_LOG_LEVEL: 'silent',
    };
    const options = await environmentOptions(environment);
    expect(options.maxItems).toBe(20);
    expect(options.identity).toBeUndefined();
  });
});

describe('./mcp tool definitions', () => {
  it('lets a consumer define a tool of its own against the context', async () => {
    const access: EsiMcpToolAccess = 'public';
    const tool: EsiMcpToolDefinition = {
      name: 'esi_example',
      title: 'Example',
      description: 'Answers the most items a result may hold.',
      access,
      inputSchema: {},
      run: async (_input, context) => ({ maxItems: context.maxItems }),
    };
    const { client } = newClient();
    await expect(
      tool.run({}, { client, character: undefined, maxItems: 7 }),
    ).resolves.toEqual({ maxItems: 7 });
  });

  it('hands a tool the signed-in character through its context', async () => {
    const { client } = newClient();
    const character: EsiMcpCharacter = { characterId: 90000001, client };
    const tool: EsiMcpToolDefinition = {
      name: 'esi_example_me',
      title: 'Me',
      description: 'Answers the signed-in character ID.',
      access: 'character',
      inputSchema: {},
      run: async (_input, context) => ({
        characterId: context.character?.characterId,
      }),
    };
    await expect(
      tool.run({}, { client, character, maxItems: DEFAULT_MAX_ITEMS }),
    ).resolves.toEqual({ characterId: 90000001 });
  });

  it('offers no character tools without an identity', () => {
    const accesses = new Set<EsiMcpToolAccess>(
      selectEsiMcpTools({ identity: undefined }).map((t) => t.access),
    );
    expect([...accesses]).toEqual(['public']);
  });
});

describe('./mcp server and transport', () => {
  it('connects over any transport with start, send and close, and closes again', async () => {
    const { client } = newClient();
    const server: EsiMcpServer = createEsiMcpServer({ client });
    const [serverSide] = InMemoryTransport.createLinkedPair();
    const transport: EsiMcpTransport = serverSide as unknown as EsiMcpTransport;
    expect(server.isConnected()).toBe(false);
    await server.connect(transport);
    expect(server.isConnected()).toBe(true);
    await server.close();
    expect(server.isConnected()).toBe(false);
  });
});

describe('root additions the MCP tools rest on', () => {
  it('describes an endpoint by name, method, path and arguments', () => {
    const { client } = newClient();
    const orders: EsiEndpointDescription | undefined = client.market
      .describeEndpoints()
      .find((d) => d.name === 'getMarketOrders');
    expect(orders).toMatchObject({
      method: 'GET',
      requiresAuth: false,
      arguments: ['regionId', 'orderType', 'typeId'],
      hasBody: false,
    });
  });

  it('sends the order-book options as the type and side filters', async () => {
    const { client, transport } = newClient();
    transport.respond({ path: '/markets/10000002/orders', body: [] });
    const options: MarketOrdersOptions = { typeId: 34, orderType: 'sell' };
    await client.market.getMarketOrders(10000002, options);
    const url = new URL(transport.sent[0]!.url);
    expect(url.searchParams.get('type_id')).toBe('34');
    expect(url.searchParams.get('order_type')).toBe('sell');
  });
});
