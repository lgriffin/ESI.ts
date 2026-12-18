/**
 * `@lgriffin/esi.ts/mcp`: a Model Context Protocol server over the custom
 * clients, for AI agents. See guides/MCP.md.
 *
 * Needs the optional peer `@modelcontextprotocol/sdk`. The module reaches the
 * library only through its public entry points, like any consumer, and
 * nothing else in the package imports it (`npm run lint:layers`).
 */
export {
  createEsiMcpServer,
  selectEsiMcpTools,
  allEsiMcpTools,
  DEFAULT_MAX_ITEMS,
  MAX_ITEMS_CEILING,
} from './server';
export { pageOf } from './paging';
export type { Page, PageInfo } from './paging';
export {
  describeError,
  errorResult,
  redactTokens,
  successResult,
} from './results';
export type {
  EsiMcpErrorInfo,
  EsiMcpErrorKind,
  EsiMcpToolResult,
} from './results';
export { environmentOptions } from './environment';
export type { EsiMcpEnvironment } from './environment';
export { MCP_SERVER_VERSION } from './version';
export { runEsiMcpServer } from './stdio';
export type {
  EsiMcpCharacter,
  EsiMcpServer,
  EsiMcpServerOptions,
  EsiMcpTransport,
  EsiMcpToolAccess,
  EsiMcpToolContext,
  EsiMcpToolDefinition,
} from './types';
