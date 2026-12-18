/**
 * The MCP server under test in features/mcp, and what the scenarios send it.
 *
 * A scenario builds the server over a seam client (support/transport.ts) and
 * talks to it through a real MCP client over the SDK's in-memory transport,
 * so every call goes through the protocol, argument validation, the tool,
 * the custom client and the request pipeline down to the HTTP seam. Nothing
 * between the MCP client and `fetch` is stubbed.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { identityFromProvider } from '../../../src/index';
import type { Identity } from '../../../src/index';
import { createEsiMcpServer } from '../../../src/mcp';
import type { EsiMcpServerOptions } from '../../../src/mcp';
import { createSeamClient } from './transport';
import type { World } from './world';

/** The character the signed-in server acts for. */
export const PILOT_ID = 2112625428;
/** The corporation the pilot belongs to. */
export const PILOT_CORPORATION_ID = 98000001;
/**
 * The pilot's access token: a fake, low-entropy value a step can look for in
 * output (a random-looking one trips secret scanners).
 */
export const PILOT_TOKEN = 'mcp-pilot-access-token-for-the-bdd-scenarios';

/** An identity for the pilot that hands out {@link PILOT_TOKEN}. */
export function pilotIdentity(): Identity {
  return identityFromProvider(() => Promise.resolve(PILOT_TOKEN), {
    characterId: PILOT_ID,
  });
}

/** The tools each kind of server lists, as the feature names them. */
export const TOOL_NAMES = {
  public: [
    'esi_server_status',
    'esi_resolve_names',
    'esi_resolve_ids',
    'esi_type_info',
    'esi_solar_system',
    'esi_market_prices',
    'esi_market_orders',
    'esi_market_history',
    'esi_plan_route',
    'esi_character_info',
    'esi_corporation_info',
    'esi_alliance_info',
    'esi_killmail',
    'esi_find_endpoint',
    'esi_call_endpoint',
  ],
  character: [
    'esi_my_character',
    'esi_wallet_balance',
    'esi_wallet_journal',
    'esi_skills',
    'esi_assets',
    'esi_my_market_orders',
    'esi_industry_jobs',
    'esi_my_killmails',
  ],
  write: ['esi_set_waypoint', 'esi_open_market_window'],
} as const;

/**
 * Builds the server over a seam client holding no token, connects an MCP
 * client to it, and keeps the client on the World; the After hook closes it.
 */
export async function connectMcp(
  world: World,
  options: Omit<EsiMcpServerOptions, 'client'> = {},
): Promise<Client> {
  const esi = createSeamClient({ accessToken: undefined });
  world.cleanups.push(() => esi.shutdown());
  const server = createEsiMcpServer({ client: esi, ...options });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'bdd', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  world.mcp = client;
  world.cleanups.push(() => void client.close());
  return client;
}

/** The connected MCP client; fails the step when no Given connected one. */
export function mcpOf(world: World): Client {
  if (!world.mcp) throw new Error('No MCP server was built in this scenario');
  return world.mcp;
}

/** A tool result as the MCP client receives it. */
export interface CallResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, any>;
  isError?: boolean;
}

/** Calls a tool and keeps its result on the World. */
export async function callTool(
  world: World,
  name: string,
  args: Record<string, unknown> = {},
): Promise<CallResult> {
  const result = (await mcpOf(world).callTool({
    name,
    arguments: args,
  })) as CallResult;
  world.result = result;
  return result;
}

/** The text of a result, joined. */
export function textOf(result: CallResult): string {
  return result.content.map((part) => part.text ?? '').join('\n');
}

/** Matches a request for `path` on ESI, with or without a trailing slash and query. */
export function esiPath(path: string): RegExp {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${escaped}/?(?:\\?|$)`);
}
