/**
 * The installed `esi-mcp` command, run the way an MCP host runs it: a child
 * process speaking JSON-RPC over stdin and stdout. Without a User-Agent it
 * must exit 1 with one line on stderr; with one it must answer `initialize`
 * and list its tools, without touching the network.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const manifest = require('@lgriffin/esi.ts/package.json');
const command = path.join(
  path.dirname(require.resolve('@lgriffin/esi.ts/package.json')),
  manifest.bin['esi-mcp'],
);

const refused = spawnSync(process.execPath, [command], {
  env: { PATH: process.env.PATH },
  input: '',
  encoding: 'utf8',
});
assert.equal(refused.status, 1, 'esi-mcp without a User-Agent exits 1');
assert.match(refused.stderr, /^\[esi-mcp\] fatal: .*ESI_MCP_USER_AGENT/);
assert.equal(refused.stdout, '', 'nothing on the protocol channel');

const server = spawn(process.execPath, [command], {
  env: {
    PATH: process.env.PATH,
    ESI_MCP_USER_AGENT: 'consumer-contract/1.0 (ci@example.com)',
  },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const replies = new Map();
let buffered = '';
server.stdout.setEncoding('utf8');
const answered = new Promise((resolve, reject) => {
  const timer = setTimeout(
    () => reject(new Error('esi-mcp did not answer within 15 s')),
    15_000,
  );
  server.stdout.on('data', (chunk) => {
    buffered += chunk;
    let newline;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffered.slice(0, newline));
      buffered = buffered.slice(newline + 1);
      if (message.id !== undefined) replies.set(message.id, message);
      if (replies.has(2)) {
        clearTimeout(timer);
        resolve();
      }
    }
  });
});
const send = (message) =>
  server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
send({
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'consumer-contract', version: '1.0.0' },
  },
});
send({ method: 'notifications/initialized' });
send({ id: 2, method: 'tools/list', params: {} });
await answered;
server.kill('SIGTERM');

assert.equal(replies.get(1).result.serverInfo.name, 'esi-ts');
assert.equal(replies.get(1).result.serverInfo.version, manifest.version);
const names = replies.get(2).result.tools.map((tool) => tool.name);
assert.ok(
  names.includes('esi_market_orders') && names.includes('esi_call_endpoint'),
  names.join(', '),
);
assert.ok(
  !names.includes('esi_wallet_balance'),
  'no character tool without a token',
);
console.log(
  `esi-mcp: exits 1 unconfigured; lists ${names.length} tools over stdio OK`,
);
