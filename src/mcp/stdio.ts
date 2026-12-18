/**
 * Runs the MCP server as a process over stdio: what the `esi-mcp` command
 * does (bin/esi-mcp.cjs is a one-line shim over this function).
 *
 * stdout carries the protocol; everything else, logs and the fatal error
 * that stops the server, goes to stderr.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { environmentOptions } from './environment';
import type { EsiMcpEnvironment } from './environment';
import { redactTokens } from './results';
import { createEsiMcpServer } from './server';

/**
 * Reads the configuration from `env`, starts the server on stdin and stdout,
 * and stops it, shutting the client down, on SIGINT or SIGTERM. A
 * configuration error is written to stderr, with any token redacted, and
 * ends the process with exit code 1.
 */
export async function runEsiMcpServer(
  env: EsiMcpEnvironment = process.env,
): Promise<void> {
  try {
    const options = await environmentOptions(env);
    const server = createEsiMcpServer(options);
    const stop = async (): Promise<void> => {
      await server.close();
      options.client.shutdown();
      process.exit(0);
    };
    process.once('SIGINT', () => void stop());
    process.once('SIGTERM', () => void stop());
    await server.connect(new StdioServerTransport());
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[esi-mcp] fatal: ${redactTokens(message)}\n`);
    process.exit(1);
  }
}
