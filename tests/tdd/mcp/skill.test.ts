/**
 * The agent skill shipped with the package (skills/esi-ts-mcp/SKILL.md) must
 * keep up with the server: it names every tool, names no tool that does not
 * exist, and every scope it tells a user to grant is one ESI defines.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { esiEndpointScopes } from '../../../src/core/endpoints/esi-scopes.generated';
import { allEsiMcpTools } from '../../../src/mcp';

const SKILL = join(__dirname, '../../../skills/esi-ts-mcp/SKILL.md');
const text = readFileSync(SKILL, 'utf8');
const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
const body = text.slice(frontmatter.length);

describe('the esi-ts-mcp agent skill', () => {
  it('opens with frontmatter naming the skill and saying when to use it', () => {
    expect(frontmatter).toMatch(/^name: esi-ts-mcp$/m);
    const description = /^description:([\s\S]*)$/m.exec(frontmatter)?.[1] ?? '';
    expect(description.replace(/\s+/g, ' ').trim().length).toBeGreaterThan(80);
    expect(description).toMatch(/Use whenever/);
  });

  it('names every tool the server can register', () => {
    const missing = allEsiMcpTools
      .map((tool) => tool.name)
      .filter((name) => !body.includes(`\`${name}\``));
    expect(missing).toEqual([]);
  });

  it('names no tool the server lacks', () => {
    const known = new Set(allEsiMcpTools.map((tool) => tool.name));
    const named = new Set(body.match(/\besi_[a-z_]+\b/g) ?? []);
    expect([...named].filter((name) => !known.has(name))).toEqual([]);
  });

  it('asks only for scopes ESI defines', () => {
    const defined = new Set(Object.values(esiEndpointScopes).flat());
    const named = new Set(body.match(/\besi-[a-z]+\.[a-z_]+\.v\d+\b/g) ?? []);
    expect(named.size).toBeGreaterThan(10);
    expect([...named].filter((scope) => !defined.has(scope as never))).toEqual(
      [],
    );
  });

  it('names every argument it tells an agent to pass', () => {
    const argumentsOfTools = new Set(
      allEsiMcpTools.flatMap((tool) => Object.keys(tool.inputSchema)),
    );
    const named = [...body.matchAll(/`([a-z][A-Za-z]+):/g)].map(
      (match) => match[1],
    );
    expect(named.length).toBeGreaterThan(3);
    expect(
      named.filter((name) => !argumentsOfTools.has(name as string)),
    ).toEqual([]);
  });

  it('ships in the package', () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, '../../../package.json'), 'utf8'),
    ) as {
      files: string[];
    };
    expect(manifest.files).toContain('skills');
  });
});
