/**
 * Tools that need no SSO token. Each wraps one or two custom-client calls,
 * names its arguments the way EVE players and ESI's documentation do, and
 * answers with what an agent needs to reason, not a raw page.
 */
import { z } from 'zod';
import { pageArguments, pageOf } from '../paging';
import { defineTool, id } from './define';

const serverStatus = defineTool({
  name: 'esi_server_status',
  title: 'Tranquility server status',
  description:
    'Whether the EVE Online server (Tranquility) is up: players online, server version, start time and VIP mode. Check this first when other calls fail.',
  access: 'public',
  inputSchema: {},
  async run(_input, { client }) {
    const status = await client.status.getStatus();
    return { status };
  },
});

const resolveNames = defineTool({
  name: 'esi_resolve_names',
  title: 'Names to IDs',
  description:
    'Turns exact EVE names (characters, corporations, alliances, items, solar systems, regions, stations and more) into their IDs. Most other tools take IDs, so call this first with every name the user gave. Matching is exact and case-insensitive.',
  access: 'public',
  inputSchema: {
    names: z
      .array(z.string().min(1).max(100))
      .min(1)
      .max(500)
      .describe('Exact names, for example ["Jita", "Tritanium", "The Forge"].'),
  },
  async run({ names }, { client }) {
    const ids = await client.universe.postBulkNamesToIds(names);
    return { ids };
  },
});

const resolveIds = defineTool({
  name: 'esi_resolve_ids',
  title: 'IDs to names',
  description:
    'Turns EVE IDs into names and categories (character, corporation, alliance, inventory_type, solar_system, region, station, faction, constellation). Use it to make results readable.',
  access: 'public',
  inputSchema: {
    ids: z
      .array(z.number().int().positive())
      .min(1)
      .max(1000)
      .describe('IDs to name, for example [30000142, 34].'),
  },
  async run({ ids }, { client }) {
    const names = await client.universe.postNamesAndCategories(ids);
    return { names };
  },
});

const typeInfo = defineTool({
  name: 'esi_type_info',
  title: 'Item type',
  description:
    'An item type (ship, module, ore, blueprint and so on): name, description, group, volume, mass and dogma attributes.',
  access: 'public',
  inputSchema: { typeId: id('The type ID, for example 34 for Tritanium.') },
  async run({ typeId }, { client }) {
    const type = await client.universe.getTypeById(typeId);
    return { type };
  },
});

const solarSystem = defineTool({
  name: 'esi_solar_system',
  title: 'Solar system',
  description:
    'A solar system: name, security status, constellation, star, planets and stargates. With includeActivity, also the jumps and kills in it over the last hour.',
  access: 'public',
  inputSchema: {
    systemId: id('The solar system ID, for example 30000142 for Jita.'),
    includeActivity: z
      .boolean()
      .default(false)
      .describe(
        'Also report ship jumps, ship kills, pod kills and NPC kills in the last hour.',
      ),
  },
  async run({ systemId, includeActivity }, { client }) {
    const system = await client.universe.getSystemById(systemId);
    if (!includeActivity) return { system };
    const [jumps, kills] = await Promise.all([
      client.universe.getSystemJumps(),
      client.universe.getSystemKills(),
    ]);
    const jumped = jumps.find((entry) => entry.system_id === systemId);
    const killed = kills.find((entry) => entry.system_id === systemId);
    return {
      system,
      activity: {
        shipJumps: jumped?.ship_jumps ?? 0,
        shipKills: killed?.ship_kills ?? 0,
        podKills: killed?.pod_kills ?? 0,
        npcKills: killed?.npc_kills ?? 0,
      },
    };
  },
});

const marketPrices = defineTool({
  name: 'esi_market_prices',
  title: 'Average market prices',
  description:
    "CCP's universe-wide average and adjusted prices per item type. Good for rough valuation; use esi_market_orders for what an item sells for at a hub right now.",
  access: 'public',
  inputSchema: {
    typeIds: z
      .array(z.number().int().positive())
      .max(1000)
      .optional()
      .describe('Only these types. Omit to page through every priced type.'),
    ...pageArguments,
  },
  async run({ typeIds, offset, limit }, { client, maxItems }) {
    const prices = await client.market.getMarketPrices();
    const wanted = typeIds ? new Set(typeIds) : undefined;
    const selected = wanted
      ? prices.filter((price) => wanted.has(price.type_id))
      : prices;
    const { items, page } = pageOf(selected, { offset, limit }, maxItems);
    return { prices: items, page };
  },
});

const marketOrders = defineTool({
  name: 'esi_market_orders',
  title: 'Market orders for one item in a region',
  description:
    'Open buy and sell orders for one item type in one region, best price first (lowest sell, highest buy), with the best buy and sell prices summarised. The Forge (10000002) holds Jita, the main trade hub.',
  access: 'public',
  inputSchema: {
    regionId: id('The region ID, for example 10000002 for The Forge.'),
    typeId: id('The item type ID, for example 34 for Tritanium.'),
    side: z
      .enum(['buy', 'sell', 'all'])
      .default('all')
      .describe('Which side of the book: buy orders, sell orders, or both.'),
    ...pageArguments,
  },
  async run({ regionId, typeId, side, offset, limit }, { client, maxItems }) {
    const orders = await client.market.getMarketOrders(regionId, {
      typeId,
      orderType: side,
    });
    const sells = orders
      .filter((order) => !order.is_buy_order)
      .sort((a, b) => a.price - b.price);
    const buys = orders
      .filter((order) => order.is_buy_order)
      .sort((a, b) => b.price - a.price);
    const { items, page } = pageOf(
      [...sells, ...buys],
      { offset, limit },
      maxItems,
    );
    return {
      summary: {
        sellOrders: sells.length,
        buyOrders: buys.length,
        ...(sells[0] ? { bestSell: sells[0].price } : {}),
        ...(buys[0] ? { bestBuy: buys[0].price } : {}),
      },
      orders: items,
      page,
    };
  },
});

const marketHistory = defineTool({
  name: 'esi_market_history',
  title: 'Daily market history',
  description:
    'Daily average, highest and lowest price, volume and order count for one item type in one region, newest day first.',
  access: 'public',
  inputSchema: {
    regionId: id('The region ID, for example 10000002 for The Forge.'),
    typeId: id('The item type ID.'),
    days: z
      .number()
      .int()
      .min(1)
      .max(400)
      .default(30)
      .describe(
        "How many of the most recent days to return; at most the server's item cap.",
      ),
  },
  async run({ regionId, typeId, days }, { client, maxItems }) {
    const history = await client.market.getMarketHistory(regionId, typeId);
    const recent = [...history]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, Math.min(days, maxItems));
    return { history: recent, daysAvailable: history.length };
  },
});

const planRoute = defineTool({
  name: 'esi_plan_route',
  title: 'Route between two systems',
  description:
    'The stargate route between two solar systems as a list of system IDs, and the number of jumps. Prefer "Safer" to stay in high-sec.',
  access: 'public',
  inputSchema: {
    originId: id('The starting solar system ID.'),
    destinationId: id('The destination solar system ID.'),
    preference: z
      .enum(['Shorter', 'Safer', 'LessSecure'])
      .default('Shorter')
      .describe(
        'Shortest path, safest (high-sec) path, or a path through low and null-sec.',
      ),
    avoidSystemIds: z
      .array(z.number().int().positive())
      .max(100)
      .optional()
      .describe('Solar systems the route must not pass through.'),
  },
  async run(
    { originId, destinationId, preference, avoidSystemIds },
    { client },
  ) {
    const route = await client.route.getRoute(originId, destinationId, {
      preference,
      ...(avoidSystemIds ? { avoid_systems: avoidSystemIds } : {}),
    });
    return { route, jumps: Math.max(route.length - 1, 0) };
  },
});

const characterInfo = defineTool({
  name: 'esi_character_info',
  title: 'Public character information',
  description:
    "Any character's public information: name, corporation, alliance, birthday, security status and description.",
  access: 'public',
  inputSchema: { characterId: id('The character ID.') },
  async run({ characterId }, { client }) {
    const character =
      await client.characters.getCharacterPublicInfo(characterId);
    return { character };
  },
});

const corporationInfo = defineTool({
  name: 'esi_corporation_info',
  title: 'Public corporation information',
  description:
    "A corporation's public information: name, ticker, CEO, member count, alliance, tax rate and home station.",
  access: 'public',
  inputSchema: { corporationId: id('The corporation ID.') },
  async run({ corporationId }, { client }) {
    const corporation =
      await client.corporations.getCorporationInfo(corporationId);
    return { corporation };
  },
});

const allianceInfo = defineTool({
  name: 'esi_alliance_info',
  title: 'Public alliance information',
  description:
    "An alliance's public information: name, ticker, executor corporation, founder and founding date.",
  access: 'public',
  inputSchema: { allianceId: id('The alliance ID.') },
  async run({ allianceId }, { client }) {
    const alliance = await client.alliance.getAllianceById(allianceId);
    return { alliance };
  },
});

const killmail = defineTool({
  name: 'esi_killmail',
  title: 'One killmail',
  description:
    'A killmail: the victim, the ship lost, the attackers, the items dropped and destroyed, where and when. Needs the killmail ID and its hash, which killmail lists and zKillboard links carry.',
  access: 'public',
  inputSchema: {
    killmailId: id('The killmail ID.'),
    killmailHash: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .describe('The 40-character hexadecimal killmail hash.'),
  },
  async run({ killmailId, killmailHash }, { client }) {
    const found = await client.killmails.getKillmail(killmailId, killmailHash);
    return { killmail: found };
  },
});

/** Every public tool, in the order the server lists them. */
export const publicTools = [
  serverStatus,
  resolveNames,
  resolveIds,
  typeInfo,
  solarSystem,
  marketPrices,
  marketOrders,
  marketHistory,
  planRoute,
  characterInfo,
  corporationInfo,
  allianceInfo,
  killmail,
] as const;
