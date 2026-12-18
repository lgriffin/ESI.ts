/**
 * Each tool's `run`, against a stand-in for the custom clients: which client
 * method it calls with which arguments, and how it shapes the answer. The
 * BDD feature (features/mcp/0001-mcp-server.feature) runs the server whole
 * through the protocol and the pipeline; these cover every tool's own logic.
 */
import { EsiConfigurationError, EsiError } from '../../../src/errors';
import type { EsiClient } from '../../../src/index';
import { allEsiMcpTools } from '../../../src/mcp';
import type { EsiMcpToolContext } from '../../../src/mcp';

const ME = 90000001;
const CORP = 98000002;

type Fake = Record<string, Record<string, jest.Mock>>;

function fakeClient(): Fake {
  return {
    status: { getStatus: jest.fn().mockResolvedValue({ players: 1 }) },
    universe: {
      postBulkNamesToIds: jest
        .fn()
        .mockResolvedValue({ systems: [{ id: 1, name: 'Jita' }] }),
      postNamesAndCategories: jest
        .fn()
        .mockResolvedValue([
          { id: 34, name: 'Tritanium', category: 'inventory_type' },
        ]),
      getTypeById: jest
        .fn()
        .mockResolvedValue({ type_id: 34, name: 'Tritanium' }),
      getSystemById: jest
        .fn()
        .mockResolvedValue({ system_id: 30000142, name: 'Jita' }),
      getSystemJumps: jest
        .fn()
        .mockResolvedValue([{ system_id: 30000142, ship_jumps: 900 }]),
      getSystemKills: jest
        .fn()
        .mockResolvedValue([
          { system_id: 30000142, ship_kills: 3, pod_kills: 1, npc_kills: 0 },
        ]),
    },
    market: {
      getMarketPrices: jest
        .fn()
        .mockResolvedValue([{ type_id: 34 }, { type_id: 35 }, { type_id: 36 }]),
      getMarketOrders: jest.fn().mockResolvedValue([]),
      getMarketHistory: jest
        .fn()
        .mockResolvedValue([
          { date: '2026-12-15' },
          { date: '2026-12-17' },
          { date: '2026-12-16' },
        ]),
      getCharacterOrders: jest.fn().mockResolvedValue([{ order_id: 1 }]),
      getCorporationOrders: jest
        .fn()
        .mockResolvedValue([{ order_id: 2 }, { order_id: 3 }]),
    },
    route: { getRoute: jest.fn().mockResolvedValue([1, 2, 3]) },
    characters: {
      getCharacterPublicInfo: jest
        .fn()
        .mockResolvedValue({ name: 'Pilot', corporation_id: CORP }),
    },
    corporations: {
      getCorporationInfo: jest.fn().mockResolvedValue({ name: 'Corp' }),
    },
    alliance: {
      getAllianceById: jest.fn().mockResolvedValue({ name: 'Alliance' }),
    },
    killmails: {
      getKillmail: jest.fn().mockResolvedValue({ killmail_id: 7 }),
      getCharacterRecentKillmails: jest
        .fn()
        .mockResolvedValue([{ killmail_id: 7, killmail_hash: 'h' }]),
    },
    location: {
      getCharacterLocation: jest
        .fn()
        .mockResolvedValue({ solar_system_id: 30000142 }),
      getCharacterShip: jest.fn().mockResolvedValue({ ship_type_id: 587 }),
      getCharacterOnline: jest.fn().mockResolvedValue({ online: false }),
    },
    wallet: {
      getCharacterWallet: jest.fn().mockResolvedValue(42.5),
      getCorporationWallets: jest
        .fn()
        .mockResolvedValue([{ division: 1, balance: 9 }]),
      getCharacterWalletJournal: jest.fn().mockResolvedValue([
        { id: 1, date: '2026-12-01T00:00:00Z' },
        { id: 2, date: '2026-12-03T00:00:00Z' },
      ]),
      getCorporationWalletJournal: jest
        .fn()
        .mockResolvedValue([{ id: 3, date: '2026-12-02T00:00:00Z' }]),
    },
    skills: {
      getCharacterSkills: jest.fn().mockResolvedValue({
        total_sp: 5_000_000,
        unallocated_sp: 1000,
        skills: [
          { skill_id: 1, trained_skill_level: 3 },
          { skill_id: 2, trained_skill_level: 5 },
        ],
      }),
      getCharacterSkillQueue: jest.fn().mockResolvedValue([{ skill_id: 3 }]),
    },
    assets: {
      fetchAllCharacterAssets: jest.fn().mockResolvedValue([
        { item_id: 1, type_id: 34, location_id: 60003760 },
        { item_id: 2, type_id: 35, location_id: 60003760 },
        { item_id: 3, type_id: 34, location_id: 60008494 },
      ]),
      fetchAllCorporationAssets: jest.fn().mockResolvedValue([]),
    },
    industry: {
      fetchAllCharacterIndustryJobs: jest
        .fn()
        .mockResolvedValue([{ job_id: 1 }]),
      fetchAllCorporationIndustryJobs: jest
        .fn()
        .mockResolvedValue([{ job_id: 2 }]),
    },
    ui: {
      setAutopilotWaypoint: jest.fn().mockResolvedValue(undefined),
      openMarketDetailsWindow: jest.fn().mockResolvedValue(undefined),
    },
  };
}

function contextFor(fake: Fake, signedIn = true): EsiMcpToolContext {
  const client = fake as unknown as EsiClient;
  return {
    client,
    character: signedIn ? { characterId: ME, client } : undefined,
    maxItems: 50,
  };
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

describe('the tool catalogue', () => {
  it('names every tool once, with the esi_ prefix and snake case', () => {
    const names = allEsiMcpTools.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^esi_[a-z_]+$/);
  });

  it('describes every argument of every tool', () => {
    for (const tool of allEsiMcpTools) {
      for (const [argument, schema] of Object.entries(tool.inputSchema)) {
        expect({
          tool: tool.name,
          argument,
          described: Boolean((schema as { description?: string }).description),
        }).toEqual({
          tool: tool.name,
          argument,
          described: true,
        });
      }
    }
  });
});

describe('public tools', () => {
  let fake: Fake;
  let context: EsiMcpToolContext;
  beforeEach(() => {
    fake = fakeClient();
    context = contextFor(fake, false);
  });

  it('esi_server_status answers with the status', async () => {
    expect(await run('esi_server_status', {}, context)).toEqual({
      status: { players: 1 },
    });
  });

  it('esi_resolve_names posts the names', async () => {
    const result = await run('esi_resolve_names', { names: ['Jita'] }, context);
    expect(fake.universe!.postBulkNamesToIds).toHaveBeenCalledWith(['Jita']);
    expect(result).toEqual({ ids: { systems: [{ id: 1, name: 'Jita' }] } });
  });

  it('esi_resolve_ids posts the IDs', async () => {
    await run('esi_resolve_ids', { ids: [34] }, context);
    expect(fake.universe!.postNamesAndCategories).toHaveBeenCalledWith([34]);
  });

  it('esi_type_info reads the type', async () => {
    expect(await run('esi_type_info', { typeId: 34 }, context)).toEqual({
      type: { type_id: 34, name: 'Tritanium' },
    });
  });

  it('esi_solar_system reads the system alone by default', async () => {
    const result = await run(
      'esi_solar_system',
      { systemId: 30000142, includeActivity: false },
      context,
    );
    expect(result).toEqual({ system: { system_id: 30000142, name: 'Jita' } });
    expect(fake.universe!.getSystemJumps).not.toHaveBeenCalled();
  });

  it('esi_solar_system adds the last hour of activity on request', async () => {
    const result = await run(
      'esi_solar_system',
      { systemId: 30000142, includeActivity: true },
      context,
    );
    expect(result.activity).toEqual({
      shipJumps: 900,
      shipKills: 3,
      podKills: 1,
      npcKills: 0,
    });
  });

  it('esi_solar_system reports no activity as zeros', async () => {
    const result = await run(
      'esi_solar_system',
      { systemId: 30000001, includeActivity: true },
      context,
    );
    expect(result.activity).toEqual({
      shipJumps: 0,
      shipKills: 0,
      podKills: 0,
      npcKills: 0,
    });
  });

  it('esi_market_prices filters by type', async () => {
    const result = await run(
      'esi_market_prices',
      { typeIds: [35], offset: 0 },
      context,
    );
    expect(result.prices).toEqual([{ type_id: 35 }]);
  });

  it('esi_market_orders asks for one type and side and leaves out absent best prices', async () => {
    const result = await run(
      'esi_market_orders',
      { regionId: 10000002, typeId: 34, side: 'buy', offset: 0 },
      context,
    );
    expect(fake.market!.getMarketOrders).toHaveBeenCalledWith(10000002, {
      typeId: 34,
      orderType: 'buy',
    });
    expect(result.summary).toEqual({ sellOrders: 0, buyOrders: 0 });
  });

  it('esi_market_history returns the newest days first', async () => {
    const result = await run(
      'esi_market_history',
      { regionId: 10000002, typeId: 34, days: 2 },
      context,
    );
    expect(result).toEqual({
      history: [{ date: '2026-12-17' }, { date: '2026-12-16' }],
      daysAvailable: 3,
    });
  });

  it('esi_market_history returns no more days than the item cap', async () => {
    const result = await run(
      'esi_market_history',
      { regionId: 10000002, typeId: 34, days: 30 },
      { ...context, maxItems: 1 },
    );
    expect(result.history).toEqual([{ date: '2026-12-17' }]);
  });

  it('esi_plan_route passes the preference and systems to avoid, and counts jumps', async () => {
    const result = await run(
      'esi_plan_route',
      {
        originId: 1,
        destinationId: 3,
        preference: 'Safer',
        avoidSystemIds: [9],
      },
      context,
    );
    expect(fake.route!.getRoute).toHaveBeenCalledWith(1, 3, {
      preference: 'Safer',
      avoid_systems: [9],
    });
    expect(result).toEqual({ route: [1, 2, 3], jumps: 2 });
  });

  it('esi_plan_route sends no avoid list when none is given', async () => {
    fake.route!.getRoute!.mockResolvedValue([]);
    const result = await run(
      'esi_plan_route',
      { originId: 1, destinationId: 1, preference: 'Shorter' },
      context,
    );
    expect(fake.route!.getRoute).toHaveBeenCalledWith(1, 1, {
      preference: 'Shorter',
    });
    expect(result.jumps).toBe(0);
  });

  it.each([
    [
      'esi_character_info',
      { characterId: 1 },
      'character',
      'characters',
      'getCharacterPublicInfo',
    ],
    [
      'esi_corporation_info',
      { corporationId: 1 },
      'corporation',
      'corporations',
      'getCorporationInfo',
    ],
    [
      'esi_alliance_info',
      { allianceId: 1 },
      'alliance',
      'alliance',
      'getAllianceById',
    ],
  ])('%s reads the public record', async (name, input, key, domain, method) => {
    const result = await run(name, input, context);
    expect(fake[domain]![method]).toHaveBeenCalledWith(1);
    expect(Object.keys(result)).toEqual([key]);
  });

  it('esi_killmail reads one killmail by ID and hash', async () => {
    const hash = 'a'.repeat(40);
    expect(
      await run('esi_killmail', { killmailId: 7, killmailHash: hash }, context),
    ).toEqual({
      killmail: { killmail_id: 7 },
    });
    expect(fake.killmails!.getKillmail).toHaveBeenCalledWith(7, hash);
  });
});

describe('character tools', () => {
  let fake: Fake;
  let context: EsiMcpToolContext;
  beforeEach(() => {
    fake = fakeClient();
    context = contextFor(fake);
  });

  it('refuse to run without a signed-in character', async () => {
    await expect(
      run(
        'esi_wallet_balance',
        { owner: 'character' },
        contextFor(fake, false),
      ),
    ).rejects.toBeInstanceOf(EsiConfigurationError);
  });

  it('esi_my_character answers with every section when all succeed', async () => {
    const result = await run('esi_my_character', {}, context);
    expect(result).toEqual({
      characterId: ME,
      character: { name: 'Pilot', corporation_id: CORP },
      location: { solar_system_id: 30000142 },
      ship: { ship_type_id: 587 },
      online: { online: false },
    });
  });

  it('esi_my_character names a section that failed with a non-Error reason', async () => {
    fake.location!.getCharacterOnline!.mockRejectedValue('nope');
    const result = await run('esi_my_character', {}, context);
    expect(result.unavailable).toEqual({
      online: 'The tool failed for a reason the library did not classify.',
    });
  });

  it('esi_my_character redacts a token quoted by a failed section', async () => {
    // A low-entropy fake, joined at run time so secret scanners see no token.
    const token = ['fake', 'pilot', 'token', 'for', 'tests'].join('-');
    fake.location!.getCharacterOnline!.mockRejectedValue(
      new EsiError(
        401,
        `Unauthorized: ${'Bearer'} ${token}`,
        'https://esi.evetech.net/characters/1/online',
      ),
    );
    const result = await run('esi_my_character', {}, context);
    expect(result.unavailable.online).toContain('[redacted]');
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it('esi_wallet_balance reads the corporation divisions for the corporation', async () => {
    const result = await run(
      'esi_wallet_balance',
      { owner: 'corporation' },
      context,
    );
    expect(fake.wallet!.getCorporationWallets).toHaveBeenCalledWith(CORP);
    expect(result).toEqual({
      owner: 'corporation',
      ownerId: CORP,
      divisions: [{ division: 1, balance: 9 }],
    });
  });

  it('esi_wallet_journal returns the newest entries first', async () => {
    const result = await run(
      'esi_wallet_journal',
      { owner: 'character', division: 1, offset: 0 },
      context,
    );
    expect(result.entries.map((entry: { id: number }) => entry.id)).toEqual([
      2, 1,
    ]);
  });

  it('esi_wallet_journal reads the corporation division asked for', async () => {
    await run(
      'esi_wallet_journal',
      { owner: 'corporation', division: 3, offset: 0 },
      context,
    );
    expect(fake.wallet!.getCorporationWalletJournal).toHaveBeenCalledWith(
      CORP,
      3,
    );
  });

  it('esi_skills orders skills by level and includes the queue', async () => {
    const result = await run(
      'esi_skills',
      { includeQueue: true, offset: 0 },
      context,
    );
    expect(
      result.skills.map((skill: { skill_id: number }) => skill.skill_id),
    ).toEqual([2, 1]);
    expect(result).toMatchObject({
      totalSp: 5_000_000,
      unallocatedSp: 1000,
      queue: [{ skill_id: 3 }],
    });
  });

  it('esi_skills holds the queue to the item cap and reports its length', async () => {
    fake.skills!.getCharacterSkillQueue!.mockResolvedValue([
      { skill_id: 3 },
      { skill_id: 4 },
      { skill_id: 5 },
    ]);
    const result = await run(
      'esi_skills',
      { includeQueue: true, offset: 0 },
      { ...context, maxItems: 2 },
    );
    expect(result.queue).toEqual([{ skill_id: 3 }, { skill_id: 4 }]);
    expect(result.queueLength).toBe(3);
  });

  it('esi_skills leaves out the queue and an absent unallocated pool', async () => {
    fake.skills!.getCharacterSkills!.mockResolvedValue({
      total_sp: 1,
      skills: [],
    });
    const result = await run(
      'esi_skills',
      { includeQueue: false, offset: 0 },
      context,
    );
    expect(result).not.toHaveProperty('queue');
    expect(result).not.toHaveProperty('unallocatedSp');
    expect(fake.skills!.getCharacterSkillQueue).not.toHaveBeenCalled();
  });

  it('esi_assets filters by type and location', async () => {
    const byType = await run(
      'esi_assets',
      { owner: 'character', typeId: 34, offset: 0 },
      context,
    );
    expect(
      byType.assets.map((item: { item_id: number }) => item.item_id),
    ).toEqual([1, 3]);
    const both = await run(
      'esi_assets',
      { owner: 'character', typeId: 34, locationId: 60008494, offset: 0 },
      context,
    );
    expect(
      both.assets.map((item: { item_id: number }) => item.item_id),
    ).toEqual([3]);
  });

  it('esi_assets reads the corporation assets for the corporation', async () => {
    await run('esi_assets', { owner: 'corporation', offset: 0 }, context);
    expect(fake.assets!.fetchAllCorporationAssets).toHaveBeenCalledWith(CORP);
  });

  it.each([
    ['character', 'getCharacterOrders', ME, 1],
    ['corporation', 'getCorporationOrders', CORP, 2],
  ])(
    'esi_my_market_orders reads the %s orders',
    async (owner, method, id, count) => {
      const result = await run(
        'esi_my_market_orders',
        { owner, offset: 0 },
        context,
      );
      expect(fake.market![method]).toHaveBeenCalledWith(id);
      expect(result.orders).toHaveLength(count);
    },
  );

  it.each([
    ['character', 'fetchAllCharacterIndustryJobs', ME],
    ['corporation', 'fetchAllCorporationIndustryJobs', CORP],
  ])('esi_industry_jobs reads the %s jobs', async (owner, method, id) => {
    await run('esi_industry_jobs', { owner, offset: 0 }, context);
    expect(fake.industry![method]).toHaveBeenCalledWith(id);
  });

  it('esi_my_killmails reads the signed-in character', async () => {
    const result = await run('esi_my_killmails', { offset: 0 }, context);
    expect(fake.killmails!.getCharacterRecentKillmails).toHaveBeenCalledWith(
      ME,
    );
    expect(result.killmails).toHaveLength(1);
  });
});

describe('write tools', () => {
  it('esi_set_waypoint passes the order flags in the client method order', async () => {
    const fake = fakeClient();
    const result = await run(
      'esi_set_waypoint',
      {
        destinationId: 30000142,
        clearOtherWaypoints: true,
        addToBeginning: false,
      },
      contextFor(fake),
    );
    expect(fake.ui!.setAutopilotWaypoint).toHaveBeenCalledWith(
      30000142,
      false,
      true,
    );
    expect(result).toEqual({ done: true, destinationId: 30000142 });
  });

  it('esi_open_market_window opens the type', async () => {
    const fake = fakeClient();
    await run('esi_open_market_window', { typeId: 34 }, contextFor(fake));
    expect(fake.ui!.openMarketDetailsWindow).toHaveBeenCalledWith(34);
  });
});
