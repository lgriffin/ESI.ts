import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MCP_SERVER_VERSION } from '../../../src/mcp';

describe('MCP_SERVER_VERSION', () => {
  it('is the package version', () => {
    const manifest = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8'),
    ) as { version: string };
    expect(MCP_SERVER_VERSION).toBe(manifest.version);
  });

  it('is kept in step by release-please', () => {
    const config = readFileSync(
      path.resolve(__dirname, '../../../release-please-config.json'),
      'utf8',
    );
    expect(config).toContain('"src/mcp/version.ts"');
  });
});
