/**
 * The shapes the MCP module is built from: a tool definition, the context a
 * tool runs in, and the options a server is built with.
 *
 * A tool is plain data plus one `run` function. It knows nothing about the
 * MCP SDK: `server.ts` registers the definitions, and the tests run them
 * through a real MCP client, so a tool can be read, listed and checked
 * without a transport.
 */
import type { z } from 'zod';
import type { EsiClient, Identity } from '../index';

/**
 * Who may call a tool, which decides when the server registers it.
 *
 * - `public`: needs no SSO token; always registered.
 * - `character`: reads the signed-in character's or its corporation's data;
 *   registered when the server has an identity.
 * - `write`: changes something in the game client or on the account;
 *   registered only when the server has an identity and `allowWrites` is on.
 */
export type EsiMcpToolAccess = 'public' | 'character' | 'write';

/** The character a server acts for, once `createEsiMcpServer` resolved it. */
export interface EsiMcpCharacter {
  /** The character's ID, from the identity. */
  readonly characterId: number;
  /** `client.as(identity)`: the custom clients, sending as this character. */
  readonly client: EsiClient;
}

/** What a tool's `run` is given besides its arguments. */
export interface EsiMcpToolContext {
  /** The application's client, sending no token. */
  readonly client: EsiClient;
  /** The signed-in character; set for `character` and `write` tools. */
  readonly character: EsiMcpCharacter | undefined;
  /** The most list items one result may hold. */
  readonly maxItems: number;
}

/**
 * One MCP tool over the custom clients.
 *
 * `inputSchema` is a Zod object shape: every argument is named, typed and
 * described, so an agent never has to guess a parameter. `run` returns the
 * JSON object the tool answers with; it becomes the result's
 * `structuredContent` and, serialised, its text.
 */
export interface EsiMcpToolDefinition<
  Shape extends z.ZodRawShape = z.ZodRawShape,
> {
  /** The tool name agents call, `esi_` and snake case. */
  readonly name: string;
  /** A short human title. */
  readonly title: string;
  /** What the tool answers and when to use it; agents choose tools by this. */
  readonly description: string;
  readonly access: EsiMcpToolAccess;
  readonly inputSchema: Shape;
  run(
    input: z.infer<z.ZodObject<Shape>>,
    context: EsiMcpToolContext,
  ): Promise<Record<string, unknown>>;
}

/** Options for {@link createEsiMcpServer}. */
export interface EsiMcpServerOptions {
  /**
   * The application's client. Configure it as for any other use: a
   * `userAgent` naming the application and a contact, and whatever
   * middleware the application wants. The server shares its cache, rate
   * limiter and error budget across every tool call.
   */
  readonly client: EsiClient;
  /**
   * The character the `character` and `write` tools act for. It must carry
   * a `characterId` (`EsiTokenManager.identity(id)` and `identityFromToken`
   * do). Omit it for a server with public tools only.
   */
  readonly identity?: Identity | undefined;
  /**
   * Register the `write` tools (autopilot waypoints, opening windows in the
   * game client). Off by default; needs `identity`.
   */
  readonly allowWrites?: boolean | undefined;
  /** The most list items one tool result may hold, 1 to 500. Default 50. */
  readonly maxItems?: number | undefined;
  /** The server name reported to MCP clients. Default `esi-ts`. */
  readonly name?: string | undefined;
  /** The server version reported to MCP clients. Default the package version. */
  readonly version?: string | undefined;
}

/**
 * A transport the server can talk over: any transport the MCP SDK offers
 * (`StdioServerTransport`, `StreamableHTTPServerTransport`, the in-memory
 * pair) fits. Declared here rather than imported from the SDK so that the
 * `./mcp` declarations load none of the SDK's own declarations, which some
 * module settings reject (CommonJS under `moduleResolution: node16`).
 */
export interface EsiMcpTransport {
  start(): Promise<void>;
  send(message: never, options?: never): Promise<void>;
  close(): Promise<void>;
}

/**
 * The server {@link createEsiMcpServer} returns. At run time it is the SDK's
 * `McpServer`; cast it to that type to use the rest of the SDK's API, such as
 * registering tools of your own.
 */
export interface EsiMcpServer {
  /** Starts serving over the transport. */
  connect(transport: EsiMcpTransport): Promise<void>;
  /** Stops serving and closes the transport. */
  close(): Promise<void>;
  /** Whether a transport is connected. */
  isConnected(): boolean;
}
