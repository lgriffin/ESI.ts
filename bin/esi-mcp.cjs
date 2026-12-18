#!/usr/bin/env node
// The esi-mcp command: the ESI.ts MCP server over stdio (guides/MCP.md).
'use strict';

let mcp;
try {
  mcp = require('../dist/mcp/index.js');
} catch (error) {
  const missing =
    error &&
    error.code === 'MODULE_NOT_FOUND' &&
    String(error.message).includes('@modelcontextprotocol/sdk');
  process.stderr.write(
    missing
      ? '[esi-mcp] fatal: the MCP SDK is not installed. esi-mcp needs the optional peer: npm install @modelcontextprotocol/sdk\n'
      : `[esi-mcp] fatal: ${error && error.message ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
mcp.runEsiMcpServer();
