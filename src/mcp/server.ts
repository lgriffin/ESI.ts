/**
 * Builds the ESI.ts MCP server: one `McpServer` whose tools call the custom
 * clients of one `EsiClient`.
 *
 * Which tools a server offers follows from its options, and is decided once,
 * at construction (see {@link selectEsiMcpTools}): public tools always,
 * character tools when it has an identity, write tools when it also has
 * `allowWrites`. An agent therefore never sees a tool it cannot use.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { EsiConfigurationError } from '../errors';
import { errorResult, successResult } from './results';
import { catalogueTools } from './tools/catalogue';
import { characterTools } from './tools/character';
import { publicTools } from './tools/public';
import { writeTools } from './tools/write';
import type {
  EsiMcpCharacter,
  EsiMcpServer,
  EsiMcpServerOptions,
  EsiMcpToolContext,
  EsiMcpToolDefinition,
} from './types';
import { MCP_SERVER_VERSION } from './version';

/** Default and ceiling of `maxItems`. */
export const DEFAULT_MAX_ITEMS = 50;
export const MAX_ITEMS_CEILING = 500;

/** Every tool the module defines, whatever the options. */
export const allEsiMcpTools: readonly EsiMcpToolDefinition[] = [
  ...publicTools,
  ...catalogueTools,
  ...characterTools,
  ...writeTools,
] as readonly EsiMcpToolDefinition[];

/**
 * The tools a server built with these options offers, in the order it
 * lists them.
 */
export function selectEsiMcpTools(
  options: Pick<EsiMcpServerOptions, 'identity' | 'allowWrites'>,
): readonly EsiMcpToolDefinition[] {
  const signedIn = options.identity !== undefined;
  const writes = signedIn && options.allowWrites === true;
  return allEsiMcpTools.filter(
    (tool) =>
      tool.access === 'public' ||
      (tool.access === 'character' && signedIn) ||
      (tool.access === 'write' && writes),
  );
}

function resolveMaxItems(maxItems: number | undefined): number {
  if (maxItems === undefined) return DEFAULT_MAX_ITEMS;
  if (
    !Number.isInteger(maxItems) ||
    maxItems < 1 ||
    maxItems > MAX_ITEMS_CEILING
  ) {
    throw new EsiConfigurationError(
      'CONFIGURATION_ERROR',
      `maxItems must be a whole number from 1 to ${MAX_ITEMS_CEILING}, not ${String(maxItems)}.`,
    );
  }
  return maxItems;
}

function resolveCharacter(
  options: EsiMcpServerOptions,
): EsiMcpCharacter | undefined {
  const { identity, client } = options;
  if (identity === undefined) {
    if (options.allowWrites === true) {
      throw new EsiConfigurationError(
        'CONFIGURATION_ERROR',
        'allowWrites needs an identity: write tools act for a signed-in character.',
      );
    }
    return undefined;
  }
  const { characterId } = identity;
  if (
    characterId === undefined ||
    !Number.isInteger(characterId) ||
    characterId <= 0
  ) {
    throw new EsiConfigurationError(
      'CONFIGURATION_ERROR',
      'The identity has no characterId. Use EsiTokenManager.identity(characterId), identityFromToken with an SSO access token, or identityFromProvider with a characterId.',
    );
  }
  return Object.freeze({ characterId, client: client.as(identity) });
}

function annotationsFor(tool: EsiMcpToolDefinition): ToolAnnotations {
  const readOnly = tool.access !== 'write';
  return {
    title: tool.title,
    readOnlyHint: readOnly,
    destructiveHint: false,
    idempotentHint: readOnly,
    openWorldHint: true,
  };
}

/**
 * Builds an MCP server over the custom clients. Connect it to a transport
 * (`StdioServerTransport` for a local agent) with `server.connect(transport)`.
 *
 * @throws EsiConfigurationError when `maxItems` is out of range, the identity
 *   has no `characterId`, or `allowWrites` is on without an identity.
 */
export function createEsiMcpServer(options: EsiMcpServerOptions): EsiMcpServer {
  const maxItems = resolveMaxItems(options.maxItems);
  const character = resolveCharacter(options);
  const context: EsiMcpToolContext = Object.freeze({
    client: options.client,
    character,
    maxItems,
  });
  const server = new McpServer(
    {
      name: options.name ?? 'esi-ts',
      version: options.version ?? MCP_SERVER_VERSION,
    },
    {
      instructions:
        'EVE Online data from ESI through ESI.ts. Resolve names with esi_resolve_names before calling tools that take IDs. List tools return one page and a nextOffset; read on only when needed.',
    },
  );
  for (const tool of selectEsiMcpTools(options)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: annotationsFor(tool),
      },
      async (input: Record<string, unknown>) => {
        try {
          return successResult(await tool.run(input, context));
        } catch (error) {
          return errorResult(error);
        }
      },
    );
  }
  return server;
}
