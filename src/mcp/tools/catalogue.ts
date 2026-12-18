/**
 * Two tools that reach every read endpoint the custom clients wrap, for the
 * questions the task tools do not cover. `esi_find_endpoint` searches the
 * clients' own `describeEndpoints()`; `esi_call_endpoint` calls one by name
 * through the same client, so the call takes the same pipeline, cache, rate
 * limiter and token handling as every other tool. Only GET endpoints are
 * listed or called: these tools cannot change anything.
 */
import { z } from 'zod';
import { BaseEsiClient } from '../../index';
import type { EsiClient, EsiEndpointDescription } from '../../index';
import { EsiConfigurationError } from '../../errors';
import { pageArguments, pageOf } from '../paging';
import type { EsiMcpToolContext } from '../types';
import { defineTool, signedIn } from './define';

/** One read endpoint of one domain client. */
interface CatalogueEntry {
  readonly client: string;
  readonly endpoint: EsiEndpointDescription;
  readonly words: string;
}

type EndpointMethod = (...args: unknown[]) => Promise<{
  data: unknown;
  meta?: { pages?: number };
}>;

/** The domain clients of an `EsiClient`, by getter name. */
function domainClients(
  client: EsiClient,
): ReadonlyMap<string, BaseEsiClient<never>> {
  const domains = new Map<string, BaseEsiClient<never>>();
  for (const name of Object.getOwnPropertyNames(
    Object.getPrototypeOf(client) as object,
  )) {
    const descriptor = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(client) as object,
      name,
    );
    if (!descriptor?.get) continue;
    const domain: unknown = Reflect.get(client, name);
    if (domain instanceof BaseEsiClient) {
      domains.set(name, domain as BaseEsiClient<never>);
    }
  }
  return domains;
}

const catalogues = new WeakMap<EsiClient, readonly CatalogueEntry[]>();

/** Splits camelCase and path segments into lower-case search words. */
function wordsOf(...parts: string[]): string {
  return parts
    .join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[{}/_-]+/g, ' ')
    .toLowerCase();
}

function catalogueOf(client: EsiClient): readonly CatalogueEntry[] {
  const known = catalogues.get(client);
  if (known) return known;
  const entries: CatalogueEntry[] = [];
  for (const [name, domain] of domainClients(client)) {
    for (const endpoint of domain.describeEndpoints()) {
      if (endpoint.method !== 'GET') continue;
      entries.push({
        client: name,
        endpoint,
        words: wordsOf(name, endpoint.name, endpoint.path),
      });
    }
  }
  catalogues.set(client, entries);
  return entries;
}

function summary(entry: CatalogueEntry) {
  return {
    client: entry.client,
    endpoint: entry.endpoint.name,
    path: entry.endpoint.path,
    arguments: entry.endpoint.arguments,
    requiresAuth: entry.endpoint.requiresAuth,
    scopes: entry.endpoint.scopes,
    ...(entry.endpoint.deprecated ? { deprecated: true } : {}),
  };
}

const findEndpoint = defineTool({
  name: 'esi_find_endpoint',
  title: 'Find an ESI endpoint',
  description:
    'Searches every read endpoint the ESI.ts clients wrap, for questions no other esi_ tool answers (faction warfare, sovereignty, incursions, wars, loyalty stores, planets, contracts and more). Returns each match with the arguments esi_call_endpoint needs. Prefer a task tool when one fits.',
  access: 'public',
  inputSchema: {
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe(
        'Words that must all appear in the client, endpoint or path name, for example "sovereignty campaigns" or "loyalty offers".',
      ),
    ...pageArguments,
  },
  run({ query, offset, limit }, { client, character, maxItems }) {
    const words = wordsOf(query).split(/\s+/).filter(Boolean);
    const matches = catalogueOf(client)
      .filter((entry) => words.every((word) => entry.words.includes(word)))
      .map(summary);
    const { items, page } = pageOf(matches, { offset, limit }, maxItems);
    return Promise.resolve({
      signedIn: character !== undefined,
      endpoints: items,
      page,
    });
  },
});

function argumentList(
  endpoint: EsiEndpointDescription,
  given: ReadonlyMap<string, string | number | boolean>,
  context: EsiMcpToolContext,
): unknown[] {
  const unknown = [...given.keys()].filter(
    (name) => !endpoint.arguments.includes(name),
  );
  if (unknown.length > 0) {
    throw new EsiConfigurationError(
      'CONFIGURATION_ERROR',
      `${endpoint.name} takes ${endpoint.arguments.join(', ') || 'no arguments'}, not ${unknown.join(', ')}.`,
    );
  }
  const query = new Set(endpoint.arguments.slice(pathParameterCount(endpoint)));
  const missing: string[] = [];
  const values = endpoint.arguments.map((name) => {
    const value =
      given.get(name) ??
      (name === 'characterId' ? context.character?.characterId : undefined);
    if (value === undefined && !query.has(name)) missing.push(name);
    return value;
  });
  if (missing.length > 0) {
    throw new EsiConfigurationError(
      'CONFIGURATION_ERROR',
      `${endpoint.name} needs ${missing.join(', ')}.`,
    );
  }
  return values;
}

function pathParameterCount(endpoint: EsiEndpointDescription): number {
  return endpoint.path.split('/').filter((segment) => segment.startsWith('{'))
    .length;
}

const callEndpoint = defineTool({
  name: 'esi_call_endpoint',
  title: 'Call an ESI endpoint',
  description:
    'Calls one read endpoint that esi_find_endpoint returned, by its client and endpoint names, with named arguments. An endpoint that needs a token runs as the signed-in character; characterId defaults to that character. Lists come back one page at a time.',
  access: 'public',
  inputSchema: {
    client: z
      .string()
      .min(1)
      .max(60)
      .describe(
        'The client name esi_find_endpoint returned, for example "sovereignty".',
      ),
    endpoint: z
      .string()
      .min(1)
      .max(80)
      .describe(
        'The endpoint name esi_find_endpoint returned, for example "getSovereigntyCampaigns".',
      ),
    arguments: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      .default({})
      .describe(
        'The endpoint\'s arguments by name, for example { "regionId": 10000002 }.',
      ),
    ...pageArguments,
  },
  async run(input, context) {
    const entry = catalogueOf(context.client).find(
      (candidate) =>
        candidate.client === input.client &&
        candidate.endpoint.name === input.endpoint,
    );
    if (!entry) {
      throw new EsiConfigurationError(
        'CONFIGURATION_ERROR',
        `No read endpoint ${input.client}.${input.endpoint}. Search with esi_find_endpoint and use its client and endpoint names.`,
      );
    }
    const { endpoint } = entry;
    const owner = endpoint.requiresAuth
      ? signedIn(context).client
      : context.client;
    const args = argumentList(
      endpoint,
      new Map(Object.entries(input.arguments)),
      context,
    );
    const domain = domainClients(owner).get(entry.client);
    const method: unknown = domain
      ? Reflect.get(domain.withMetadata(), endpoint.name)
      : undefined;
    if (typeof method !== 'function') {
      throw new EsiConfigurationError(
        'CONFIGURATION_ERROR',
        `${input.client}.${input.endpoint} cannot be called.`,
      );
    }
    const first = await (method as EndpointMethod)(...args);
    const pages = first.meta?.pages ?? 1;
    const data =
      pages > 1 && domain
        ? await domain.fetchAllEndpoint(endpoint.name, args)
        : first.data;
    const called = { client: entry.client, endpoint: endpoint.name };
    if (!Array.isArray(data)) return { ...called, data };
    const { items, page } = pageOf(
      data as unknown[],
      { offset: input.offset, limit: input.limit },
      context.maxItems,
    );
    return { ...called, items, page };
  },
});

export const catalogueTools = [findEndpoint, callEndpoint] as const;
