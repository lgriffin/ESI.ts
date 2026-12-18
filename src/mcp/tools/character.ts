/**
 * Tools that read the signed-in character's data, or its corporation's.
 * They call the custom clients through `client.as(identity)`, so the
 * identity's token is attached only where ESI asks for a scope, the cache
 * keeps this character's entries apart, and a 401 refreshes the token once.
 */
import { z } from 'zod';
import { pageArguments, pageOf } from '../paging';
import { describeError } from '../results';
import { defineTool, ownerSchema, ownerId, signedIn } from './define';

/** Settles every promise, keeping each failure as text beside the values. */
async function sections<T extends Record<string, Promise<unknown>>>(
  parts: T,
): Promise<{
  values: Partial<{ [K in keyof T]: Awaited<T[K]> }>;
  failed: Record<string, string>;
}> {
  const names = Object.keys(parts);
  const settled = await Promise.allSettled(Object.values(parts));
  const outcomes = names.map(
    (name, index) => [name, settled.at(index)] as const,
  );
  const values = Object.fromEntries(
    outcomes.flatMap(([name, outcome]) =>
      outcome?.status === 'fulfilled' ? [[name, outcome.value]] : [],
    ),
  ) as Partial<{ [K in keyof T]: Awaited<T[K]> }>;
  const failed: Record<string, string> = Object.fromEntries(
    outcomes.flatMap(([name, outcome]) =>
      outcome?.status === 'rejected'
        ? [[name, describeError(outcome.reason).message]]
        : [],
    ),
  );
  return { values, failed };
}

const whoAmI = defineTool({
  name: 'esi_my_character',
  title: 'The signed-in character',
  description:
    'Who the signed-in character is and where: public information, current solar system and station or structure, current ship, and whether they are online. A section the token has no scope for is listed under unavailable instead of failing the call.',
  access: 'character',
  inputSchema: {},
  async run(_input, context) {
    const me = signedIn(context);
    const { values, failed } = await sections({
      character: context.client.characters.getCharacterPublicInfo(
        me.characterId,
      ),
      location: me.client.location.getCharacterLocation(me.characterId),
      ship: me.client.location.getCharacterShip(me.characterId),
      online: me.client.location.getCharacterOnline(me.characterId),
    });
    return {
      characterId: me.characterId,
      ...values,
      ...(Object.keys(failed).length > 0 ? { unavailable: failed } : {}),
    };
  },
});

const walletBalance = defineTool({
  name: 'esi_wallet_balance',
  title: 'Wallet balance',
  description:
    "The signed-in character's ISK balance, or the balance of each of its corporation's seven wallet divisions.",
  access: 'character',
  inputSchema: { owner: ownerSchema },
  async run({ owner }, context) {
    const me = signedIn(context);
    const ownerIdValue = await ownerId(owner, context);
    if (owner === 'character') {
      const balance = await me.client.wallet.getCharacterWallet(ownerIdValue);
      return { owner, ownerId: ownerIdValue, balance };
    }
    const divisions =
      await me.client.wallet.getCorporationWallets(ownerIdValue);
    return { owner, ownerId: ownerIdValue, divisions };
  },
});

const walletJournal = defineTool({
  name: 'esi_wallet_journal',
  title: 'Wallet journal',
  description:
    'Recent wallet journal entries (bounties, market transactions, taxes, transfers), newest first, for the signed-in character or one corporation wallet division.',
  access: 'character',
  inputSchema: {
    owner: ownerSchema,
    division: z
      .number()
      .int()
      .min(1)
      .max(7)
      .default(1)
      .describe(
        'Corporation wallet division, 1 to 7. Ignored for the character wallet.',
      ),
    ...pageArguments,
  },
  async run({ owner, division, offset, limit }, context) {
    const me = signedIn(context);
    const ownerIdValue = await ownerId(owner, context);
    const journal =
      owner === 'character'
        ? await me.client.wallet.getCharacterWalletJournal(ownerIdValue)
        : await me.client.wallet.getCorporationWalletJournal(
            ownerIdValue,
            division,
          );
    const newest = [...journal].sort((a, b) => b.date.localeCompare(a.date));
    const { items, page } = pageOf(newest, { offset, limit }, context.maxItems);
    return { owner, ownerId: ownerIdValue, entries: items, page };
  },
});

const skills = defineTool({
  name: 'esi_skills',
  title: 'Skills and skill queue',
  description:
    "The signed-in character's total skill points, trained skills (highest level first) and, unless turned off, the skill queue in training order.",
  access: 'character',
  inputSchema: {
    includeQueue: z
      .boolean()
      .default(true)
      .describe('Also return the skill queue.'),
    ...pageArguments,
  },
  async run({ includeQueue, offset, limit }, context) {
    const me = signedIn(context);
    const trained = await me.client.skills.getCharacterSkills(me.characterId);
    const ordered = [...trained.skills].sort(
      (a, b) => b.trained_skill_level - a.trained_skill_level,
    );
    const { items, page } = pageOf(
      ordered,
      { offset, limit },
      context.maxItems,
    );
    const queue = includeQueue
      ? await me.client.skills.getCharacterSkillQueue(me.characterId)
      : undefined;
    const queueShown = queue?.slice(0, context.maxItems);
    return {
      totalSp: trained.total_sp,
      ...(trained.unallocated_sp === undefined
        ? {}
        : { unallocatedSp: trained.unallocated_sp }),
      skills: items,
      page,
      ...(queue && queueShown
        ? { queue: queueShown, queueLength: queue.length }
        : {}),
    };
  },
});

const assets = defineTool({
  name: 'esi_assets',
  title: 'Assets',
  description:
    'Items the signed-in character or its corporation owns, optionally only one type or only at one location. Every page of the asset list is read, then filtered, then paged for the agent.',
  access: 'character',
  inputSchema: {
    owner: ownerSchema,
    typeId: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Only items of this type.'),
    locationId: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Only items directly at this station, structure, solar system or container.',
      ),
    ...pageArguments,
  },
  async run({ owner, typeId, locationId, offset, limit }, context) {
    const me = signedIn(context);
    const ownerIdValue = await ownerId(owner, context);
    const all =
      owner === 'character'
        ? await me.client.assets.fetchAllCharacterAssets(ownerIdValue)
        : await me.client.assets.fetchAllCorporationAssets(ownerIdValue);
    const selected = all.filter(
      (item) =>
        (typeId === undefined || item.type_id === typeId) &&
        (locationId === undefined || item.location_id === locationId),
    );
    const { items, page } = pageOf(
      selected,
      { offset, limit },
      context.maxItems,
    );
    return { owner, ownerId: ownerIdValue, assets: items, page };
  },
});

const myOrders = defineTool({
  name: 'esi_my_market_orders',
  title: 'Own market orders',
  description:
    'Open market orders the signed-in character or its corporation has placed.',
  access: 'character',
  inputSchema: { owner: ownerSchema, ...pageArguments },
  async run({ owner, offset, limit }, context) {
    const me = signedIn(context);
    const ownerIdValue = await ownerId(owner, context);
    const orders: readonly unknown[] =
      owner === 'character'
        ? await me.client.market.getCharacterOrders(ownerIdValue)
        : await me.client.market.getCorporationOrders(ownerIdValue);
    const { items, page } = pageOf(orders, { offset, limit }, context.maxItems);
    return { owner, ownerId: ownerIdValue, orders: items, page };
  },
});

const industryJobs = defineTool({
  name: 'esi_industry_jobs',
  title: 'Industry jobs',
  description:
    'Manufacturing, research, copying, invention and reaction jobs of the signed-in character or its corporation.',
  access: 'character',
  inputSchema: { owner: ownerSchema, ...pageArguments },
  async run({ owner, offset, limit }, context) {
    const me = signedIn(context);
    const ownerIdValue = await ownerId(owner, context);
    const jobs: readonly unknown[] =
      owner === 'character'
        ? await me.client.industry.fetchAllCharacterIndustryJobs(ownerIdValue)
        : await me.client.industry.fetchAllCorporationIndustryJobs(
            ownerIdValue,
          );
    const { items, page } = pageOf(jobs, { offset, limit }, context.maxItems);
    return { owner, ownerId: ownerIdValue, jobs: items, page };
  },
});

const recentKillmails = defineTool({
  name: 'esi_my_killmails',
  title: 'Recent killmails',
  description:
    "The signed-in character's recent kills and losses as killmail IDs and hashes. Pass one to esi_killmail for the details.",
  access: 'character',
  inputSchema: { ...pageArguments },
  async run({ offset, limit }, context) {
    const me = signedIn(context);
    const found = await me.client.killmails.getCharacterRecentKillmails(
      me.characterId,
    );
    const { items, page } = pageOf(found, { offset, limit }, context.maxItems);
    return { killmails: items, page };
  },
});

/** Every tool that reads the signed-in character's data. */
export const characterTools = [
  whoAmI,
  walletBalance,
  walletJournal,
  skills,
  assets,
  myOrders,
  industryJobs,
  recentKillmails,
] as const;
