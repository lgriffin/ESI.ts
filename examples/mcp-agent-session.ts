/**
 * ESI.ts Example: MCP Agent Session
 *
 * Plays the part of an AI agent talking to the ESI.ts MCP server: lists the
 * tools, resolves names to IDs, and reads the Tritanium order book in Jita's
 * region, the way an agent following the esi-ts-mcp skill would. The server
 * and the client are linked in memory; a real host starts `esi-mcp` over
 * stdio instead (guides/MCP.md).
 *
 * Needs the optional peer: npm install @modelcontextprotocol/sdk
 * Usage: npm run example:mcp
 *
 * @nightly public
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { EsiClient, createConsoleLogger } from '../src';
import { createEsiMcpServer } from '../src/mcp';

// The program's own output. The client logs through the same console sink
// at ESI_LOG_LEVEL (default warn), so its diagnostics stay out of the way.
const log = createConsoleLogger('info');
const esiLog = createConsoleLogger();

/** The JSON a tool answered with, or the error text it returned. */
async function call(
  agent: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<any> {
  const result = await agent.callTool({ name, arguments: args });
  if (result.isError) {
    const [first] = result.content as Array<{ text: string }>;
    throw new Error(`${name} failed: ${first?.text}`);
  }
  return result.structuredContent;
}

async function main() {
  const client = new EsiClient({ logger: esiLog });
  const server = createEsiMcpServer({ client });
  const agent = new Client({ name: 'example-agent', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();

  try {
    await server.connect(serverSide);
    await agent.connect(clientSide);

    const { tools } = await agent.listTools();
    log.info(`The server offers ${tools.length} tools without a token:`);
    log.info(`  ${tools.map((tool) => tool.name).join(', ')}\n`);

    // The skill's first rule: resolve every name once.
    const { ids } = await call(agent, 'esi_resolve_names', {
      names: ['Tritanium', 'The Forge'],
    });
    const tritanium = ids.inventory_types?.[0];
    const forge = ids.regions?.[0];
    log.info(
      `Tritanium is type ${tritanium.id}; The Forge is region ${forge.id}\n`,
    );

    const book = await call(agent, 'esi_market_orders', {
      regionId: forge.id,
      typeId: tritanium.id,
      side: 'sell',
      limit: 5,
    });
    log.info(
      `Cheapest Tritanium in The Forge: ${book.summary.bestSell} ISK (${book.summary.sellOrders} sell orders)`,
    );
    for (const order of book.orders) {
      log.info(
        `  ${String(order.price).padStart(8)} ISK  x ${String(order.volume_remain).padStart(12)}  at ${order.location_id}`,
      );
    }
  } finally {
    await agent.close();
    await server.close();
    client.shutdown();
  }
}

main().catch((error: unknown) => {
  log.error('Example failed', { error });
  process.exitCode = 1;
});
