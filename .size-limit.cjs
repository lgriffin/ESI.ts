/**
 * Size budgets for every `package.json` `exports` sub-path (`npm run size`).
 * How a check measures is described in scripts/package/size-limit-checks.cjs:
 * the entry plus every chunk it loads, minified, uncompressed, with runtime
 * and peer dependencies external.
 *
 * Budgets are the size measured on master at 81179572 (9.9.0) plus 5%,
 * rounded up to 0.1 kB (1 kB = 1000 B). The comment on each line is the
 * measured size, in bytes, that its budget was set from. `./schemas` was
 * re-measured when the 2026-08-18 compatibility date added the military
 * campaign and meta name schemas, and `.` once #419, #422 and #424 had
 * grown it past its budget. `./client` was measured when ROADMAP Phase 2
 * PR 11 added it: the generated operations and the pipeline make it the
 * largest sub-path after the root. It was re-measured when the generated
 * operations gained their opt-in Zod response schemas (zod and 213 schemas,
 * about 66 kB minified). `./testing` was re-measured when PR 12 added
 * `createMockTransport`. `.` was re-measured when #258 added the
 * `FileTokenStorage` cross-process lock (with room for #256's JWKS
 * verifier), and `./errors` (ESM) when #256 added `TokenVerificationError`
 * and when #662 gave `EsiPaginationError` its stop reason and partial result;
 * #662 re-measured `./errors` (CJS) too, which had shrunk below its stale
 * 9246 B figure, and lowered its budget to match.
 *
 * Raising a budget: run `npm run build && npm run size`, set the new
 * measurement plus 5%, update the comment, and say in the pull request body
 * what grew and why it is worth the bytes. This file is owned through
 * CODEOWNERS like the other CI configuration.
 */
'use strict';

const manifest = require('./package.json');
const { sizeLimitChecks } = require('./scripts/package/size-limit-checks.cjs');

const budgets = {
  '.': {
    // Raised when the custom clients took the supplied middleware (CacheStore
    // adapter, clock wiring), CustomEsiClient diagnostics and the
    // every-domain metadata and safe-mode views (#665), then when the endpoint
    // maps began deriving their definitions from the generated route table
    // (src/core/endpoints/esi-operations.generated.ts, 235 rows, about 22 kB
    // minified; #671), and lowered once all 39 maps used it, since the
    // definitions no longer spell out path, method and auth (#672):
    // measurement + 5%.
    import: '275.8 kB', // measured 262582 B
    require: '301.1 kB', // measured 286760 B
  },
  './schemas': {
    import: '61 kB', // measured 58083 B
    require: '75.4 kB', // measured 71736 B
  },
  './errors': {
    // Raised for the typed error family (EsiNetworkError, CircuitOpenError,
    // the EsiFaultError classes and their guards), then for
    // TokenVerificationError, then for the incomplete-pagination fields on
    // EsiPaginationError (reason, partial and the rest; #662, about 1 kB).
    import: '6.7 kB', // measured 6350 B
    require: '9.1 kB', // measured 8577 B
  },
  './testing': {
    import: '19.5 kB', // measured 18540 B
    require: '26.5 kB', // measured 25150 B
  },
  './client': {
    // Raised when the log redaction learned form and JSON bodies (#786:
    // escaped JSON names, a '?' inside a token, linear scans), which took the
    // CJS build 171 B past its budget: measurement + 5%.
    import: '247.4 kB', // measured 235530 B
    require: '262.4 kB', // measured 249874 B
  },
  './sde': {
    import: '45.4 kB', // measured 43203 B
    require: '47.9 kB', // measured 45543 B
  },
  './sde/memory': {
    import: '20.7 kB', // measured 19649 B
    require: '22.5 kB', // measured 21391 B
  },
  './mcp': {
    // Measured when the MCP server was added (ARCH-15). It reaches the
    // library through the root entry, so the measurement is the root's
    // chunks plus the tool definitions and the endpoint catalogue tools; the MCP SDK and zod are
    // external like every peer and dependency.
    import: '294.1 kB', // measured 280009 B
    require: '333.4 kB', // measured 317431 B
  },
};

module.exports = sizeLimitChecks(manifest, budgets);
