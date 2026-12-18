/**
 * The version the MCP server reports to clients: the package version,
 * kept in step by release-please (`extra-files` in release-please-config.json).
 * `tests/tdd/mcp/version.test.ts` fails if it drifts from package.json.
 */
export const MCP_SERVER_VERSION = '12.5.0'; // x-release-please-version
