/**
 * Layers: imports in src/ point inward only.
 *
 * - src/core/ports holds the ports: interfaces that import nothing outside
 *   src/core/ports, packages included.
 * - src/generated holds the generated operations: they import the ports and
 *   nothing else, so a regenerated file cannot reach into the pipeline.
 * - src/core is the pipeline. It must not import the layers built on top of
 *   it: the domain clients, the entry points, the generated operations, auth,
 *   the SDE, the testing helpers, or the new client and adapter trees.
 * - src/client and src/adapters (the builder tree and the port
 *   implementations) must not import the legacy domain clients or entry
 *   points they are replacing.
 * - src/sde is a side module (CHARTER ARCH-10). It imports Node built-ins,
 *   its own files, its peer packages and src/core/ports only, and nothing
 *   under src/ outside src/sde imports it. The rule holds in both directions,
 *   so the SDE can neither reach the pipeline nor be reached by it.
 * - src/mcp is the MCP server (CHARTER ARCH-15), an application of the
 *   custom clients rather than a layer of the library. It reaches the
 *   library through its public entry points only (src/index.ts and
 *   src/errors.ts), the way a consumer would, and imports zod, the MCP SDK
 *   (its optional peer) and Node built-ins. Nothing outside src/mcp imports
 *   it, so the clients never depend on the server.
 * - Inside src/sde the layers point inward as well (Track S Run 12):
 *   domain/ (entity types and schemas) imports only itself and zod; ports/
 *   imports domain/ and the root support files; ingestion/ imports itself and
 *   the root support files, never a port or a provider; providers/ imports
 *   the ports, the domain, the ingestion and the root files; testing/ is
 *   imported by the entry points only; the root support files (errors,
 *   version, clock, optionalPeers) import one another only; index.ts and
 *   memory.ts, the entry points, are imported by nothing in the module.
 *
 * The rule resolves every module specifier against the importing file, so a
 * redundant segment (`.././clients`) or a detour (`./../ApiClient`) is judged
 * by where it lands, at any directory depth. It reads static imports,
 * re-exports, `import x = require()`, `import('...')` types and expressions,
 * and `require()` calls.
 *
 * BASELINE once listed the files exempt from the core rule; it is empty and
 * tests/tdd/layers/layers-lint.test.ts keeps it so. Run with
 * --no-inline-config (npm run lint:layers), so nothing gets round the rule.
 */
const path = require('node:path');

/**
 * Files that break the core rule, with the reason. Empty since Phase 3 of
 * the Road to Done (ClientRegistry moved to src/clients, EsiClientConfig to
 * src/core): tests/tdd/layers/layers-lint.test.ts fails if an entry is added.
 */
const BASELINE = {};

/** Top-level entries of src/ that src/core may not import. */
const ABOVE_CORE = [
  'clients',
  'EsiClient',
  'EsiClientBuilder',
  'index',
  'generated',
  'auth',
  'sde',
  'testing',
  'client',
  'adapters',
  'mcp',
];

/** Top-level entries of src/ that src/client and src/adapters may not import. */
const LEGACY = ['clients', 'EsiClient', 'EsiClientBuilder', 'index'];

const PORTS = 'src/core/ports';

/** The MCP server (ARCH-15): a consumer of the entry points, imported by nothing. */
const MCP = 'src/mcp';

/** The entry points src/mcp may import, as repo-relative paths without extension. */
const MCP_ENTRIES = ['src/index', 'src/errors'];

/** Packages src/mcp may import: zod and the MCP SDK, its optional peer. */
const mcpPackage = (specifier) =>
  specifier === 'zod' ||
  specifier === '@modelcontextprotocol/sdk' ||
  specifier.startsWith('@modelcontextprotocol/sdk/') ||
  specifier.startsWith('node:');

/** Whether a bare specifier is this package's own MCP sub-path. */
const selfMcp = (specifier) =>
  specifier === `${SELF}/mcp` || specifier.startsWith(`${SELF}/mcp/`);

/** The side module that shares no code with the pipeline (ARCH-10). */
const SDE = 'src/sde';

/**
 * The package's own name: `@lgriffin/esi.ts/sde` and `@lgriffin/esi.ts/sde/memory`
 * are the SDE reached through the package's exports, and count as the SDE.
 */
const SELF = require('../../package.json').name;

/** Whether a bare specifier is one of this package's own SDE sub-paths. */
const selfSde = (specifier) =>
  specifier === `${SELF}/sde` || specifier.startsWith(`${SELF}/sde/`);

/**
 * Packages src/sde may import: its runtime dependency and the optional peers
 * it loads lazily (see src/sde/optionalPeers.ts). Node built-ins are allowed
 * by their `node:` prefix.
 */
const SDE_PACKAGES = ['zod', 'js-yaml', 'adm-zip'];

/** The SDE's entry points, the only files that may import src/sde/testing. */
const SDE_ENTRIES = ['src/sde/index.ts', 'src/sde/memory.ts'];

/**
 * The layers inside src/sde and, for each, the layers it may import
 * (`root` is the module's support files: errors, version, clock,
 * optionalPeers; `entry` is index.ts and memory.ts).
 */
const SDE_LAYERS = {
  entry: ['ports', 'domain', 'providers', 'ingestion', 'testing', 'root'],
  testing: ['ports', 'domain', 'providers', 'root'],
  providers: ['ports', 'domain', 'providers', 'ingestion', 'root'],
  ingestion: ['ingestion', 'root'],
  ports: ['domain', 'root'],
  domain: ['domain'],
  root: ['root'],
};

/** The package a domain file may import; a schema needs nothing else. */
const SDE_DOMAIN_PACKAGES = ['zod'];

/** The layer of a file under src/sde, as a key of SDE_LAYERS. */
function sdeLayerOf(file) {
  if (SDE_ENTRIES.includes(file)) return 'entry';
  const [sub] = file.slice(`${SDE}/`.length).split('/');
  const layer = sub.replace(/\.(?:[cm]?[jt]s|d\.ts)$/, '');
  return layer in SDE_LAYERS && layer !== 'entry' ? layer : 'root';
}

const messages = {
  core:
    '[layers:core] src/core must not import {{target}}, a layer built on top of it. ' +
    'Depend on a port in src/core/ports instead. See guides/DESIGN-RULES.md#7--layers.',
  ports:
    '[layers:ports] A port imports nothing outside src/core/ports, and {{target}} is outside it. ' +
    'See guides/DESIGN-RULES.md#7--layers.',
  generated:
    '[layers:generated] Generated operations import only the ports in src/core/ports, not {{target}}. ' +
    'Change the generator, not the output. See guides/DESIGN-RULES.md#7--layers.',
  legacy:
    '[layers:legacy] The new client tree must not import {{target}}, a legacy client or entry point. ' +
    'See guides/DESIGN-RULES.md#7--layers.',
  sde:
    '[layers:sde] src/sde is a side module: it imports Node built-ins, its own files, its peer packages ' +
    'and src/core/ports only, not {{target}}. See guides/DESIGN-RULES.md#7--layers.',
  sideModule:
    '[layers:sideModule] Nothing outside src/sde may import {{target}}: the SDE shares no code with ' +
    'the pipeline. A bridge belongs in a separate package. See guides/DESIGN-RULES.md#7--layers.',
  mcp:
    '[layers:mcp] src/mcp is an application of the custom clients: it imports src/index.ts, ' +
    'src/errors.ts, its own files, zod, the MCP SDK and Node built-ins only, not {{target}}. ' +
    'See guides/MCP.md#architecture.',
  mcpSideModule:
    '[layers:mcpSideModule] Nothing outside src/mcp may import {{target}}: the library never ' +
    'depends on its MCP server. See guides/MCP.md#architecture.',
  sdeLayer:
    '[layers:sdeLayer] Inside src/sde, {{layer}} imports {{allowed}} only, not {{target}}. ' +
    'See guides/SDE.md#layers-inside-the-module.',
};

const within = (file, dir) => file === dir || file.startsWith(`${dir}/`);

/** The first path segment under src/, without a file extension. */
function topOfSrc(target) {
  if (!within(target, 'src')) return null;
  const [top] = target.slice('src/'.length).split('/');
  return top.replace(/\.(?:[cm]?[jt]s|d\.ts)$/, '');
}

/**
 * The violation, if any, for an import of `specifier` from `importer`
 * (a repo-relative posix path), as `{ messageId, target }`.
 */
function check(importer, specifier, baseline) {
  const relative = specifier.startsWith('.');
  const target = relative
    ? path.posix.normalize(
        path.posix.join(path.posix.dirname(importer), specifier),
      )
    : specifier;
  const shown = relative ? target : `the package ${specifier}`;

  if (within(importer, PORTS)) {
    return relative && within(target, PORTS)
      ? null
      : { messageId: 'ports', target: shown };
  }
  if (within(importer, 'src/generated')) {
    return relative && within(target, PORTS)
      ? null
      : { messageId: 'generated', target: shown };
  }
  if (within(importer, MCP)) {
    const allowed = relative
      ? within(target, MCP) ||
        MCP_ENTRIES.includes(target.replace(/\.(?:[cm]?[jt]s|d\.ts)$/, ''))
      : mcpPackage(specifier);
    return allowed ? null : { messageId: 'mcp', target: shown };
  }
  if (relative ? within(target, MCP) : selfMcp(specifier)) {
    return { messageId: 'mcpSideModule', target: shown };
  }
  if (within(importer, SDE)) {
    const allowed = relative
      ? within(target, SDE) || within(target, PORTS)
      : specifier.startsWith('node:') || SDE_PACKAGES.includes(specifier);
    if (!allowed) return { messageId: 'sde', target: shown };
    return checkSdeLayer(importer, specifier, target, relative);
  }
  if (!relative) {
    return selfSde(specifier)
      ? { messageId: 'sideModule', target: shown }
      : null;
  }
  const top = topOfSrc(target);
  if (within(importer, 'src/core') && !baseline.includes(importer)) {
    return ABOVE_CORE.includes(top) ? { messageId: 'core', target } : null;
  }
  if (top === 'sde') return { messageId: 'sideModule', target };
  if (within(importer, 'src/client') || within(importer, 'src/adapters')) {
    return LEGACY.includes(top) ? { messageId: 'legacy', target } : null;
  }
  return null;
}

/**
 * The violation, if any, of the layers inside src/sde for an import the
 * side-module rule already allows.
 */
function checkSdeLayer(importer, specifier, target, relative) {
  const layer = sdeLayerOf(importer);
  const allowed = SDE_LAYERS[layer];
  const data = (shown) => ({
    messageId: 'sdeLayer',
    target: shown,
    layer: layer === 'entry' ? 'an entry point' : `src/sde/${layer}`,
    allowed: allowed.map((l) => `src/sde/${l}`).join(', '),
  });
  if (!relative) {
    return layer === 'domain' && !SDE_DOMAIN_PACKAGES.includes(specifier)
      ? data(`the package ${specifier}`)
      : null;
  }
  if (!within(target, SDE)) return null;
  // `../../index.js` under bundler resolution is `index.ts`: strip any
  // extension before naming the source file, so no spelling reaches an
  // entry point unchecked.
  const targetFile = `${target.replace(/\.(?:[cm]?[jt]s|d\.ts)$/, '')}.ts`;
  const targetLayer =
    target === SDE || SDE_ENTRIES.includes(targetFile)
      ? 'entry'
      : sdeLayerOf(targetFile);
  if (targetLayer === 'entry' || !allowed.includes(targetLayer)) {
    return data(target);
  }
  return null;
}

/** The string literal a module-specifier node holds, or null. */
function literal(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node;
  if (node.type === 'TSLiteralType') return literal(node.literal);
  return null;
}

const inwardImports = {
  meta: {
    type: 'problem',
    docs: { description: 'Imports in src/ point inward only.' },
    schema: [
      {
        type: 'object',
        properties: { baseline: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
    messages,
  },
  create(context) {
    const importer = path
      .relative(context.cwd, context.filename)
      .split(path.sep)
      .join('/');
    const baseline = context.options[0]?.baseline ?? [];

    function report(specifierNode) {
      const source = literal(specifierNode);
      if (!source) return;
      const violation = check(importer, source.value, baseline);
      if (violation) {
        context.report({
          node: source,
          messageId: violation.messageId,
          data: violation,
        });
      }
    }

    return {
      ImportDeclaration: (node) => report(node.source),
      ExportNamedDeclaration: (node) => report(node.source),
      ExportAllDeclaration: (node) => report(node.source),
      ImportExpression: (node) => report(node.source),
      // import('x').T: `argument` before typescript-eslint 9, `source` after.
      TSImportType: (node) => report(node.source ?? node.argument),
      TSExternalModuleReference: (node) => report(node.expression),
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require')
          report(node.arguments[0]);
      },
    };
  },
};

/** The flat config, given the TypeScript parser. */
function layersConfig(parser, { baseline = BASELINE } = {}) {
  return [
    {
      files: ['src/**/*.ts'],
      languageOptions: { parser },
      plugins: { layers: { rules: { 'inward-imports': inwardImports } } },
      rules: {
        'layers/inward-imports': ['error', { baseline: Object.keys(baseline) }],
      },
    },
  ];
}

module.exports = { BASELINE, layersConfig };
