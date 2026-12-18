# ESI.ts Architecture

**Implements:** `ARCH-01` · `ARCH-02` · `ARCH-03` · `ARCH-04` · `ARCH-05` · `ARCH-06` · `ARCH-07` · `ARCH-08` · `ARCH-09` — see [CHARTER.md](CHARTER.md) Part 2.

How ESI.ts is layered, the route every request takes, and how each piece of middleware behaves. The charter states the requirements; this guide explains how the code meets them. Where the two disagree, the code is the fact and the difference is called out.

This guide describes the code on `master` in the 12.x line, after the custom-client plan in [CLIENT-ARCHITECTURE.md](CLIENT-ARCHITECTURE.md) landed. The custom clients (`EsiClient`, `EsiClientBuilder`, `EsiApiFactory` and the 39 domain clients) are the product; the ports, `PipelineTransport`, the generated operations and the scope tree sit underneath and also reach consumers through the `./client` entry ([MULTI-CHARACTER.md](MULTI-CHARACTER.md)). `createMockTransport` in `./testing` implements the `HttpTransport` port for consumers' tests and plugs into every construction surface through `transport`. [§1a](#1a-ports-adapters-and-the-layer-rule) describes the seams.

Topics with their own guide are summarised here and linked:

| Topic                                                | Canonical guide                                |
| ---------------------------------------------------- | ---------------------------------------------- |
| Naming, endpoint definitions, adding a client        | [DESIGN-RULES.md](DESIGN-RULES.md)             |
| Error classes, guards, retryability, safe mode       | [ERRORS.md](ERRORS.md)                         |
| `ILogger`, per-client loggers, levels                | [LOGGING.md](LOGGING.md)                       |
| Offset and cursor pagination, `stream*`, `fetchAll*` | [PAGINATION.md](PAGINATION.md)                 |
| Zod schemas and validation options                   | [RUNTIME-VALIDATION.md](RUNTIME-VALIDATION.md) |
| Runtime defences and supply chain                    | [SECURITY.md](SECURITY.md)                     |
| Test tiers                                           | [TESTING.md](TESTING.md)                       |
| The SDE module and how it complements the client     | [SDE.md](SDE.md)                               |
| CI workflows and gates                               | [QUALITY-GATES.md](QUALITY-GATES.md)           |
| Releases                                             | [RELEASE.md](RELEASE.md)                       |
| The 11.0 plan, phase by phase                        | [ROADMAP.md](ROADMAP.md)                       |
| Major, minor or patch; breaking-change markers       | [SEMVER.md](SEMVER.md)                         |

---

## C4 Model

### C4 Level 1 — System Context

System context showing ESI.ts in its operating environment.

| Element                  | Description                                                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Consumer Application** | Node.js application that needs EVE Online data: Node 22 or newer from 11.0.0 (`engines`, `REL-05`); 10.x supports Node 18 and 20                                                                                                           |
| **ESI.ts**               | TypeScript SDK — auth, caching, rate limiting, circuit breaking, pagination, validation                                                                                                                                                    |
| **EVE Online ESI API**   | CCP's REST API at `esi.evetech.net`, secured by EVE SSO (OAuth2)                                                                                                                                                                           |
| **EVE SSO**              | OAuth2 authorisation server — issues and refreshes access tokens                                                                                                                                                                           |
| **ESI OpenAPI Spec**     | Machine-readable API spec used at build time for code generation. The generated operations read a copy vendored at the compatibility date (`tests/contract/snapshots/esi-openapi.snapshot.json`); `generate:types` reads the live document |

```mermaid
flowchart TB
    consumer(["Consumer App"])

    subgraph boundary [" "]
        esits["ESI.ts SDK"]
    end

    esi[/"ESI API"/]
    sso[/"EVE SSO"/]
    spec[/"OpenAPI Spec"/]

    consumer -- "TypeScript API" --> esits
    esits -- "HTTPS + JSON" --> esi
    esits -- "OAuth2: PKCE code exchange, refresh, revoke" --> sso
    spec -. "Build-time codegen" .-> esits

    style consumer fill:#08427b,color:#fff,stroke:#073b6f
    style esits fill:#1168bd,color:#fff,stroke:#0e5aa7
    style esi fill:#999,color:#fff,stroke:#888
    style sso fill:#999,color:#fff,stroke:#888
    style spec fill:#999,color:#fff,stroke:#888
    style boundary fill:none,stroke:#1168bd,stroke-width:2px,stroke-dasharray:5
```

### C4 Level 2 — Container Diagram

The custom clients are the product: construction surfaces and domain clients over endpoint maps and schemas, on one request pipeline. Generation serves them from beneath (the route table under the endpoint maps, the schema baselines beside the hand-written schemas, TTLs and rate-limit groups under the pipeline). `createEsi()` from `./client` is a second, spec-shaped way onto the same pipeline, through the generated operations and `PipelineTransport`. Auth sits beside them, and side modules share nothing with the HTTP pipeline.

| Container                 | Where                                                                                                     | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Construction**          | `src/EsiClient.ts`, `src/EsiClientBuilder.ts`                                                             | The product's entry: `EsiClient`, `EsiClientBuilder` → `CustomEsiClient` (or `buildPublic()` → `PublicCustomEsiClient`), `EsiApiFactory.createClient(type)`. All call `configureApiClient()`; `as(identity)` returns a view over the same middleware (§9). `ApiClientBuilder` (`src/core/ApiClientBuilder.ts`) builds a bare `ApiClient` and does not                                                                                                                    |
| **Domain clients**        | `src/clients/` (one class per ESI domain + `BaseEsiClient`)                                               | The product: named methods, `stream*` and `fetchAll*` wrappers, `withMetadata()` and `withSafeMode()` views, `diagnostics` and `shutdown()`. No HTTP knowledge                                                                                                                                                                                                                                                                                                           |
| **Endpoint definitions**  | `src/core/endpoints/*Endpoints.ts`                                                                        | Each definition is `fromOperation(operationId, custom)`: method, path and token requirement from the generated route table, the hand-written part (argument order, body builder, pagination, schemas, wire fixes) beside it. `createClient()` turns a map into typed methods                                                                                                                                                                                             |
| **Generated route table** | `src/core/endpoints/esi-operations.generated.ts`                                                          | One row per operation (method, path, needs a token, text or empty responses), imports nothing, read by `fromOperation`. Written by `spec:generate`                                                                                                                                                                                                                                                                                                                       |
| **Schemas**               | `src/schemas/`, `src/schemas/generated/`                                                                  | Hand-written Zod schemas for runtime validation; return types are inferred from them. Beside them, `spec:generate` writes one tree-shakable baseline per operation (`<operationId>Schema`) that a map may import explicitly; no map imports one yet                                                                                                                                                                                                                      |
| **Request pipeline**      | `src/core/ApiRequestHandler.ts`, `src/core/requestPipeline/`                                              | Pure functions: cache policy, headers, fetch execution, status handling, pagination, middleware bridge, dependency resolution                                                                                                                                                                                                                                                                                                                                            |
| **Resilience**            | `src/core/` (`RetryStrategy`, `RateLimiter`, `CircuitBreaker`, `RequestDeduplicator`, `ETagCacheManager`) | Each behind an interface with a setter on `ApiClient`. A supplied `CacheStore` is adapted by `CacheStoreCache` (§4)                                                                                                                                                                                                                                                                                                                                                      |
| **Transport**             | `ApiClient.getFetch()`                                                                                    | `globalThis.fetch` unless replaced with `setFetch()`. Timeout by `AbortController`                                                                                                                                                                                                                                                                                                                                                                                       |
| **Generated metadata**    | `src/types/generated/`, `src/core/endpoints/esi-{cache-ttls,rate-limit-groups,scopes}.generated.ts`       | Types, cache TTLs, rate-limit groups and scopes generated from the live ESI OpenAPI spec by `generate:types`; CI verifies freshness                                                                                                                                                                                                                                                                                                                                      |
| **Spec-shaped runtime**   | `src/client/` (`./client`)                                                                                | `createEsi()` builds one `ApiClient` through `configureApiClient` and hands out `esi.public` and `esi.as(identity)` scope trees over `PipelineTransport` (§1a)                                                                                                                                                                                                                                                                                                           |
| **Generated operations**  | `src/generated/operations.generated.ts`                                                                   | <!-- metric:operations -->235<!-- /metric --> typed operations (one `*Meta` and one function each), `ScopeTree`, `PublicScopeTree` and `createScopeTree(transport)`, generated from the vendored spec by `spec:generate`. Imports only the ports. `ScopeTree` and `PublicScopeTree` are exported from `./client` (§1a)                                                                                                                                                   |
| **Ports**                 | `src/core/ports/`                                                                                         | Seven type-only interfaces: `CacheStore`, `Clock`, `HttpTransport`, `Identity`, `Logger`, `OperationTransport`, `TokenProvider`. They import nothing. Exported from `./client` (§1a)                                                                                                                                                                                                                                                                                     |
| **Adapters**              | `src/adapters/`                                                                                           | `PipelineTransport` implements `OperationTransport` over `handleRequest` and `fetchPages`, so a generated operation shares the `ApiClient`'s budgets and cache, and validates against `responseSchemas.generated.ts` when `createEsi` is given `validateResponse: true`. Internal; `./client` wraps it (§1a)                                                                                                                                                             |
| **Auth**                  | `src/auth/`                                                                                               | `EveSsoClient` (authorisation URL with PKCE, code exchange, refresh, revoke), `EsiTokenManager` (per-character tokens, refresh, `identity`, `tokenProviderFor`, `createClient`), `MemoryTokenStorage` and `FileTokenStorage`, the `AuthError` subtree. Exported from the root and `./errors`                                                                                                                                                                             |
| **Side modules**          | `./schemas`, `./errors`, `./testing`, `./client`, `./sde`, `./sde/memory`, `./mcp`                        | Subpath entry points. The SDE module is an offline lookup layer with its own error hierarchy and shares no code with the pipeline; `lint:layers` enforces that in both directions and a bundle test keeps `./sde/memory` free of file-system, YAML, ZIP and SQLite code (ARCH-10). `./mcp` is the MCP server for AI agents, an application of the custom clients that reaches them through the root and `./errors` entries only (ARCH-15, [MCP.md](MCP.md#architecture)) |

```mermaid
flowchart TB
    consumer(["Consumer App"])

    subgraph esits ["ESI.ts Library"]
        direction TB
        subgraph product ["Custom clients: the product"]
            publicApi["Construction"]
            domainClients["Domain Clients"]
        end
        runtime["createEsi runtime<br/>(./client)"]
        endpointDefs["Endpoint maps"]
        schemas["Schemas<br/>(hand-written + baselines)"]
        genOps["Generated operations"]
        adapters["PipelineTransport"]
        pipeline["Request Pipeline"]
        resilience["Resilience"]
        transport["Transport"]
        auth["Auth (SSO, tokens)"]
        ports["Ports"]
        subgraph gen ["Generated from the spec"]
            routes["Route table"]
            respSchemas["responseSchemas"]
            generated["TTLs, groups, scopes"]
        end
    end

    esi[/"ESI API"/]
    sso[/"EVE SSO"/]

    consumer --> publicApi
    consumer -. "spec-shaped" .-> runtime
    publicApi --> domainClients
    domainClients --> endpointDefs
    routes -- "fromOperation" --> endpointDefs
    endpointDefs --> schemas
    endpointDefs --> pipeline
    runtime --> genOps
    runtime --> adapters
    genOps --> ports
    adapters -. "implements OperationTransport" .-> ports
    adapters -. "validateResponse: true" .-> respSchemas
    adapters -- "handleRequest" --> pipeline
    pipeline --> resilience
    pipeline --> transport
    pipeline -. "TTLs, groups" .-> generated
    transport -- "HTTPS" --> esi
    auth -- "TokenProvider, Identity" --> publicApi
    auth -- "Identity" --> runtime
    auth -- "HTTPS" --> sso

    style consumer fill:#08427b,color:#fff,stroke:#073b6f
    style product fill:#dbe9f7,stroke:#1168bd,stroke-width:2px
    style publicApi fill:#1168bd,color:#fff,stroke:#0e5aa7
    style domainClients fill:#1168bd,color:#fff,stroke:#0e5aa7
    style endpointDefs fill:#1168bd,color:#fff,stroke:#0e5aa7
    style schemas fill:#1168bd,color:#fff,stroke:#0e5aa7
    style pipeline fill:#1168bd,color:#fff,stroke:#0e5aa7
    style resilience fill:#1168bd,color:#fff,stroke:#0e5aa7
    style transport fill:#1168bd,color:#fff,stroke:#0e5aa7
    style auth fill:#1168bd,color:#fff,stroke:#0e5aa7
    style runtime fill:#438dd5,color:#fff,stroke:#3c7fc0
    style adapters fill:#438dd5,color:#fff,stroke:#3c7fc0
    style genOps fill:#438dd5,color:#fff,stroke:#3c7fc0
    style ports fill:#6a1b9a,color:#fff,stroke:#4a148c
    style gen fill:#e8eaf6,stroke:#283593
    style routes fill:#438dd5,color:#fff,stroke:#3c7fc0
    style respSchemas fill:#438dd5,color:#fff,stroke:#3c7fc0
    style generated fill:#438dd5,color:#fff,stroke:#3c7fc0
    style sso fill:#999,color:#fff,stroke:#888
    style esi fill:#999,color:#fff,stroke:#888
    style esits fill:#e8e8e8,stroke:#aaa
```

### C4 Level 3 — Component: Core Request Pipeline

`ApiRequestHandler.ts` coordinates; each module in `src/core/requestPipeline/` has one responsibility and receives its dependencies as parameters (`ARCH-03`). `dependencies.ts` resolves the cache, rate limiter, circuit breaker and retry strategy. Two sites read a dependency from the `ApiClient` directly: `handleRequest` and `invalidateAfterWrite` both call `client.getDeduplicator()`, because a `null` deduplicator already means "no coalescing" and needs no resolution rule.

| Component                   | File                         | Exports                                                                                                                                                                                                                       |
| --------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **handleRequest**           | ApiRequestHandler.ts         | Spec-TTL cache check, retry wrapping, a spec-TTL re-check on each retry attempt, deduplication keyed by `buildDedupeKey`; delegates to `executeRequest`                                                                       |
| **handleSinglePageRequest** | ApiRequestHandler.ts         | One page with retry and no `If-None-Match`, used by `stream*` and `fetchAll*` (see [PAGINATION.md](PAGINATION.md))                                                                                                            |
| **executeRequest**          | ApiRequestHandler.ts         | Fetch; write invalidation on 201/204; the 201 body; `emptyWhenNoContent`; the 304 re-run; status handling; text or JSON body; cache write; pagination; response interceptors                                                  |
| **dependencies**            | dependencies.ts              | `resolveCache`, `resolveRateLimiter`, `resolveCircuitBreaker`, `resolveRetryStrategy`                                                                                                                                         |
| **headers**                 | headers.ts                   | `buildRequestHeaders`, `parseCacheControlTtl`                                                                                                                                                                                 |
| **cachePolicy**             | cachePolicy.ts               | `lookupSpecTtl`, `trySpecAwareCacheHit`, `hasCachedEntry`, `tryStaleCacheResponse`, `cacheResponse`, `currentWriteGeneration`, `invalidateAfterWrite`, `evictRejectedResponse`                                                |
| **statusHandling**          | statusHandling.ts            | `handleEarlyStatus` (201/204/304), `handleErrorResponse` (4xx/5xx), `readEsiErrorReason`, `statusMessage`, `STATUS_MESSAGES`, `wrapError`                                                                                     |
| **middlewareBridge**        | middlewareBridge.ts          | `applyRequestMiddleware`, `applyResponseInterceptors`                                                                                                                                                                         |
| **fetchExecution**          | fetchExecution.ts            | `executeSingleFetch`, `fetchOnePage`, `parseJsonBody`                                                                                                                                                                         |
| **pagination**              | paginationOrchestration.ts   | `handleCursorPagination`, `handleOffsetPagination`                                                                                                                                                                            |
| **cacheKey**                | `src/core/cache/cacheKey.ts` | `buildCacheKey` (URL) and `buildDedupeKey` (endpoint), both prefixed with the caller's identity when the endpoint requires auth: the SSO character once ESI has accepted the token, else a hash of the `Authorization` header |

`statusMessage` is exported from `statusHandling.ts` but not re-exported from `requestPipeline/index.ts`; everything else in the table is. `createClient` calls `evictRejectedResponse` when a body fails its schema, so a rejected body is not served again from the spec TTL or after a 304.

```mermaid
flowchart TB
    subgraph coordinator ["ApiRequestHandler.ts"]
        direction LR
        handleReq["handleRequest"]
        handleSingle["handleSinglePage"]
        execReq["executeRequest"]
    end

    subgraph pipelineMods ["requestPipeline/"]
        deps["dependencies"]
        headers["headers"]
        cache["cachePolicy"]
        status["statusHandling"]
        mwBridge["middlewareBridge"]
        fetchExec["fetchExecution"]
        pagOrch["pagination"]
    end

    handleReq --> cache
    handleReq --> deps
    execReq --> deps
    handleReq --> execReq
    handleSingle --> fetchExec
    handleSingle --> deps
    execReq --> fetchExec
    execReq --> status
    execReq --> cache
    execReq --> pagOrch
    execReq --> mwBridge
    fetchExec --> headers
    fetchExec --> mwBridge

    style coordinator fill:#e3f2fd,stroke:#1565c0
    style pipelineMods fill:#e8f5e9,stroke:#2e7d32
    style handleReq fill:#bbdefb,stroke:#1565c0
    style handleSingle fill:#bbdefb,stroke:#1565c0
    style execReq fill:#bbdefb,stroke:#1565c0
    style deps fill:#c8e6c9,stroke:#2e7d32
    style headers fill:#c8e6c9,stroke:#2e7d32
    style cache fill:#c8e6c9,stroke:#2e7d32
    style status fill:#c8e6c9,stroke:#2e7d32
    style mwBridge fill:#c8e6c9,stroke:#2e7d32
    style fetchExec fill:#c8e6c9,stroke:#2e7d32
    style pagOrch fill:#c8e6c9,stroke:#2e7d32
```

### C4 Level 3 — Component: Resilience

How the resilience components nest around one call. Retry is outermost; deduplication sits inside each attempt; the circuit breaker and rate limiter run inside the fetch.

| Component               | Interface         | Purpose                                                                                            |
| ----------------------- | ----------------- | -------------------------------------------------------------------------------------------------- |
| **RetryStrategy**       | `IRetryStrategy`  | Exponential backoff with jitter on retryable `EsiError`s; one 401 token refresh per call           |
| **RequestDeduplicator** | `IDeduplicator`   | Coalesces identical in-flight GETs without a body, keyed by endpoint and caller identity           |
| **CircuitBreaker**      | `ICircuitBreaker` | Opt-in per-key state machine (closed / open / half-open); key by resolved path or template         |
| **RateLimiter**         | `IRateLimiter`    | Per-group buckets from the generated spec, learns from response headers, blocks a group on 420/429 |
| **ETagCacheManager**    | `ICache`          | Spec-TTL hits, `If-None-Match` conditionals, stale fallback on 5xx                                 |

```mermaid
flowchart LR
    subgraph pipeline ["handleRequest"]
        spec["Spec-TTL cache hit?"]
        retry["RetryStrategy.execute"]
        dedup["Deduplicator"]
        execReq["executeRequest"]
    end

    subgraph fetch ["executeSingleFetch"]
        cb["CircuitBreaker"]
        rl["RateLimiter"]
        net["fetch"]
    end

    subgraph caching ["Caching"]
        etag["ETagCache"]
    end

    spec -- "miss" --> retry
    retry -- "each attempt" --> dedup
    dedup --> execReq
    execReq --> cb --> rl --> net
    execReq -- "write / 304 / stale" --> etag
    spec -. "read" .-> etag

    style pipeline fill:#e3f2fd,stroke:#1565c0
    style fetch fill:#fff3e0,stroke:#e65100
    style caching fill:#e8f5e9,stroke:#2e7d32
```

---

## 1. Layers

Dependency direction flows inward. Outer layers depend on inner layers, never the reverse.

```mermaid
graph TB
    Consumer["Consumer Application"]
    ESI["ESI API<br/>(esi.evetech.net)"]
    Auth["src/auth<br/>(tokens, Identity)"]

    subgraph Product["Custom clients: the product"]
        Construction["EsiClient · EsiClientBuilder<br/>CustomEsiClient · EsiApiFactory"]
        Domain["Domain clients + BaseEsiClient<br/>(src/clients/, ClientRegistry)"]
    end

    subgraph Spec["Spec-shaped surface: ./client"]
        Runtime["src/client: createEsi()<br/>esi.public · esi.as(identity)"]
        GenOps["src/generated: operations.generated.ts<br/>(ScopeTree, PublicScopeTree)"]
        Adapter["src/adapters: PipelineTransport<br/>+ responseSchemas.generated.ts"]
    end

    subgraph Schemas["src/schemas"]
        HandSchemas["Hand-written Zod schemas"]
        Baselines["generated/ baselines<br/>(&lt;operationId&gt;Schema)"]
    end

    subgraph Core["src/core"]
        CreateClient["createClient()<br/>→ InferEndpointResult&lt;D&gt;"]
        Maps["*Endpoints.ts<br/>fromOperation(operationId, custom)"]
        Routes["esi-operations.generated.ts<br/>(route table)"]
        Configure["configureApiClient()"]
        ApiClient["ApiClient<br/>(forIdentity views)"]
        Pipeline["handleRequest +<br/>requestPipeline/"]
        Middleware["ICache · IRateLimiter · ICircuitBreaker<br/>IDeduplicator · IRetryStrategy · interceptors"]
        CacheStoreCache["CacheStoreCache<br/>(a supplied CacheStore)"]
        GenMeta["TTL, rate-limit-group<br/>and scope tables (generated)"]
        Ports["ports/<br/>(seven, import nothing)"]
    end

    Consumer --> Construction
    Consumer -.-> Runtime
    Construction --> Domain
    Construction --> Configure
    Domain --> CreateClient
    CreateClient --> Maps
    Routes --> Maps
    Maps --> HandSchemas
    Maps -.->|may import| Baselines
    CreateClient --> Pipeline

    Runtime --> Configure
    Runtime --> GenOps
    Runtime --> Adapter
    GenOps --> Ports
    Adapter -.->|implements OperationTransport| Ports
    Adapter --> Pipeline

    Auth --> Construction
    Auth --> Runtime

    Configure --> ApiClient
    ApiClient --> Middleware
    Pipeline --> Middleware
    Pipeline -.-> GenMeta
    Middleware -.->|cache option| CacheStoreCache
    CacheStoreCache -->|adapts| Ports
    Pipeline -->|fetch| ESI

    style Product fill:#e3f2fd,stroke:#1565c0,stroke-width:2px
    style Spec fill:#e8eaf6,stroke:#283593
    style Schemas fill:#e0f7fa,stroke:#00838f
    style Core fill:#fce4ec,stroke:#c62828
    style Ports fill:#f3e5f5,stroke:#6a1b9a
    style Routes fill:#e8eaf6,stroke:#283593
    style GenMeta fill:#e8eaf6,stroke:#283593
    style Baselines fill:#e8eaf6,stroke:#283593
```

Solid arrows are calls and imports; dashed ones are optional (`Maps -.-> Baselines`: a map may import a baseline, none does yet) or a contract (`PipelineTransport` implements a port). The indigo nodes in `src/core` and `src/schemas` are generated, as are the operations and `responseSchemas.generated.ts` in the spec-shaped surface. Both surfaces end in the same `handleRequest`, over the same middleware held by one `ApiClient`.

**Design points:**

- **One wiring function.** `configureApiClient()` (`src/core/configureApiClient.ts`) is the single place configuration becomes middleware, for all three construction surfaces. The identity settings that vary by surface (base URL, client id, access token, datasource, language, compatibility date, token provider) are set by each surface before it calls `configureApiClient()`, and that is where the surfaces can drift (§9).
- **Typed returns from schemas.** `InferEndpointResult<D>` applies `z.infer<>` to the endpoint's `responseSchema`. An endpoint without a schema returns `unknown` (`DES-02`).
- **Strategies, not imports.** Cache, rate limiter, circuit breaker, deduplicator, retry strategy, transport and logger are all interfaces with a setter on `ApiClient` (`ARCH-04`).
- **Custom clients are the product.** The hand-written domain clients and their construction surfaces are what ESI.ts is; the generated operations are the foundation underneath them, never their replacement (charter posture 1, `ARCH-14`, [CLIENT-ARCHITECTURE.md](CLIENT-ARCHITECTURE.md)).
- **Generated facts, hand-written judgement.** Cache TTLs, rate-limit groups, scopes and each route's method, path and token requirement are generated; clients, the custom part of each endpoint definition and the schemas are written by hand, and the schemas are checked against the spec (`schema:drift`) and, over the recorded payloads, against their generated baselines (`ARCH-01`).
- **Measured today** (`npm run docs:metrics`). <!-- metric:clients -->39<!-- /metric --> domain clients plus `BaseEsiClient` in `src/clients/`; <!-- metric:endpointMaps -->39<!-- /metric --> `*Endpoints.ts` maps wiring <!-- metric:routes -->235<!-- /metric --> endpoints; <!-- metric:schemaModules -->36<!-- /metric --> domain schema modules plus `common.ts` and `esiEnum.ts` in `src/schemas/`; <!-- metric:operations -->235<!-- /metric --> generated operations. Every endpoint definition names its operation through `fromOperation`, and `tests/tdd/core/endpointOperationParity.test.ts` fails when a definition and its operation disagree about deprecation, a text response or an empty answer.

---

## 1a. Ports, adapters and the layer rule

Phase 2 of the 11.0 plan put seams under the pipeline so a spec-shaped client can be built on it without touching the custom-client surfaces. They are in the code today, covered by unit tests (`tests/tdd/adapters/`, `tests/tdd/spec-generate/`, `tests/tdd/layers/`), and reach consumers through `src/client/`, the `./client` entry (PR 11, [MULTI-CHARACTER.md](MULTI-CHARACTER.md)): `createEsi(options)` builds one `ApiClient` through `configureApiClient` and hands out `esi.public`, a `PublicScopeTree` whose transport refuses a scoped operation with `NO_AUTH_TOKEN`, and `esi.as(identity)`, a `ScopeTree` over a second `ApiClient` that holds the identity's token and shares the runtime's cache, rate limiter, circuit breaker, deduplicator, retry settings and transport. That second client comes from `ApiClient.forIdentity`, the same code behind `EsiClient.as(identity)` and `CustomEsiClient.as(identity)` (§9). The specification is `tests/bdd/features/core/0056-shared-runtime.feature`. `EsiClient`, `CustomEsiClient` and `EsiApiFactory` do not go through `PipelineTransport` or the generated operations; they share the pipeline below them, and their endpoint maps read the generated route table (§14).

### The ports

`src/core/ports/` holds seven type-only declarations, all exported from `./client`. A port imports nothing, packages included, so an adapter or a test double can implement one without pulling in the pipeline.

| Port                 | Shape                                                                                                                                                                                                          | What implements it today                                                                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CacheStore`         | `get`, `set(key, etag, data, headers, ttlMs?)`, `delete`, `clear`, `shutdown` over `CachedResponse`; optionally `publishInvalidation` and `onInvalidate` to carry `CacheInvalidation` events between processes | `EsiClientConfig.cache` and `EsiOptions.cache` take one; `CacheStoreCache` adapts it to the wider `ICache` (`getETag`, `has`, `deleteByPath`, `getStats`) that `ETagCacheManager` implements |
| `Clock`              | `now(): number`, `sleep(ms): Promise<void>`                                                                                                                                                                    | `systemClock` in `src/core/clock.ts`. The `clock` option (`EsiClientConfig`, `EsiOptions`) reaches `ApiClient.setClock`, the cache, rate limiter and circuit breaker                         |
| `HttpTransport`      | `(input, init?) => Promise<Response>`                                                                                                                                                                          | Structurally the same as `FetchLike`, so `ApiClient.setFetch()` accepts one                                                                                                                  |
| `Logger`             | `fatal`, `error`, `warn`, `info`, `debug`, `trace` with optional fields                                                                                                                                        | Structurally the same as `ILogger`, so the pino default and any `ILogger` fit                                                                                                                |
| `OperationTransport` | `request<T>(meta, req)`, `paginate<T>(meta, req): AsyncIterable<T>`                                                                                                                                            | `PipelineTransport` in `src/adapters/`                                                                                                                                                       |
| `TokenProvider`      | `() => Promise<string>`                                                                                                                                                                                        | The `onTokenRefresh` option and `EsiTokenManager.tokenProviderFor(characterId)` have this shape                                                                                              |
| `Identity`           | `characterId?`, `accessToken(): Promise<string>`, `refreshAccessToken?(): Promise<string>`                                                                                                                     | `EsiTokenManager.identity(characterId)`, `identityFromToken` and `identityFromProvider` in `src/client/`                                                                                     |

`OperationMeta` describes one spec operation: `operationId`, `method`, `path` template, `scopes` (empty for a public route), `pagination` (`'none' | 'page' | 'cursor'`), `deprecated`, and the header parameters the transport supplies. `OperationRequest` carries `path`, `query` and an optional `body`.

### Generated operations and the scope tree

`src/generated/operations.generated.ts` is written by `scripts/spec/spec-generate.ts` from the vendored snapshot at compatibility date <!-- metric:compatibilityDate -->2026-08-18<!-- /metric --> (`COMPATIBILITY_DATE` in `src/core/constants.ts`). For each of the spec's <!-- metric:specOperations -->233<!-- /metric --> operations, and the two `scripts/spec/operation-overlay.json` adds (<!-- metric:operations -->235<!-- /metric --> in all), it holds a `*Meta` constant and a function that takes an `OperationTransport` and typed parameters. `scripts/spec/spec-scope-tree.ts` appends three more exports:

- `ScopeTree`: every operation arranged by path prefix, so `GET /characters/{character_id}/wallet/journal` is `tree.character(id).wallet.journal.get()`.
- `PublicScopeTree`: the same arrangement holding only the operations whose `scopes` are empty. An authenticated operation is absent from the type, so calling one does not compile.
- `createScopeTree(transport)`: builds a `ScopeTree` over one transport.

`npm run spec:generate:check` fails when the committed file differs from what the generator writes, and `npm run spec:coverage` fails when an operation in the snapshot has no generated function or the two disagree. Both run in the `lint-and-build` job of `ci.yml`.

### PipelineTransport

`src/adapters/PipelineTransport.ts` implements `OperationTransport` over an `ApiClient`. `request` fills the path template (each value validated and URL-encoded), joins array query values with commas as the hand-written clients do, appends `datasource` when one is set, sets `requiresAuth` from `meta.scopes.length > 0`, and calls `handleRequest` with the template as the TTL and rate-limit key. `paginate` walks `X-Pages` through `fetchPages` and yields one item at a time. It holds no state, so generated operations share the client's rate limiter, circuit breaker, deduplicator, retry strategy, ETag cache and identity headers with the hand-written clients.

```mermaid
flowchart LR
    call["esi.public.status.get()<br/>esi.as(identity)…get()"] --> tree["ScopeTree / PublicScopeTree<br/>(operations.generated.ts)"]
    tree -- "meta, request" --> runtime["src/client/runtime.ts<br/>public guard, metadata or safe mode"]
    runtime --> pt["PipelineTransport<br/>(src/adapters)"]
    pt -- "request" --> hr["handleRequest"]
    pt -- "paginate" --> fp["fetchPages"]
    pt -. "validateResponse: true" .-> zod["responseSchemas.generated.ts"]
    hr --> api["runtime ApiClient or its forIdentity view<br/>(same pipeline as the custom clients)"]
    fp --> api

    style pt fill:#e8eaf6,stroke:#283593
    style api fill:#fce4ec,stroke:#c62828
```

Two differences from a domain method follow from that route:

- **Generated Zod validation.** `createClient` validates against the hand-written schemas in `src/schemas/`; `PipelineTransport` validates against `src/adapters/responseSchemas.generated.ts`, one schema per operation generated from the same document as the types, when `createEsi` is given `validateResponse: true`. Unset or `false`, the body is returned unvalidated, as before; the default for `createEsi` will become validating in a future major. The runtime passes `validateResponse: true` to `PipelineTransport` only for an explicit `true`, because the shared `ApiClient` default (`true`) is what keeps the hand-written clients validating. A body that fails throws `EsiValidationError` and its cache entry is evicted, as in `createClient`. Where ESI's wire responses break the document, `scripts/spec/response-schema-overrides.json` widens the generated schema (the operation's TypeScript type keeps the document's shape until the next major, since widening it is a major change), and `tests/tdd/adapters/responseSchemas.recorded.test.ts` runs every recorded response through its schema.
- **Separate cache keys for <!-- metric:trailingSlashRoutes -->54<!-- /metric --> routes.** Generated paths follow the spec and have no trailing slash. The <!-- metric:trailingSlashRoutes -->54<!-- /metric --> hand-written routes whose paths end in `/` therefore cache under a different key from their generated operation.

```ts
import { createEsi } from '@lgriffin/esi.ts/client';

const esi = createEsi({
  userAgent: 'my-app/1.0 (you@example.com)',
  validateResponse: true,
});
const status = await esi.public.status.get(); // typed and validated from the spec
```

### The layer rule

`npm run lint:layers` runs the local ESLint rule `layers/inward-imports` from `config/eslint/layers.rules.cjs` with `--no-inline-config`, so an `eslint-disable` comment cannot get round it. It runs in `ci-fast.yml` on every push, in `ci.yml` `lint-and-build`, and in `check:local`. The rule resolves each specifier against the importing file and reads static imports, re-exports, `import x = require()`, `import('...')` types and expressions, and `require()`.

| Importer                       | May not import                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/ports/`              | Anything outside `src/core/ports/`, packages included                                                                                                    |
| `src/generated/`               | Anything except `src/core/ports/`                                                                                                                        |
| `src/core/`                    | `clients/`, `EsiClient`, `EsiClientBuilder`, `index`, `generated/`, `auth/`, `sde/`, `testing/`, `client/`, `adapters/`                                  |
| `src/client/`, `src/adapters/` | The custom-client trees: `clients/`, `EsiClient`, `EsiClientBuilder`, `index`                                                                            |
| `src/sde/`                     | Anything in `src/` outside `src/sde/` except the ports; any package but `node:*`, `zod`, `js-yaml`, `adm-zip`                                            |
| `src/mcp/`                     | Anything in `src/` but its own files, `src/index.ts` and `src/errors.ts`; any package but `node:*`, `zod`, the MCP SDK                                   |
| Anything else in `src/`        | `src/sde/`, or the package's own `./sde` sub-paths (`ARCH-10`, [#462](https://github.com/lgriffin/ESI.ts/issues/462)); `src/mcp/` or `./mcp` (`ARCH-15`) |

`src/client/` is the `./client` entry (`runtime.ts`, `identity.ts`); it imports `src/core`, `src/adapters` and `src/generated` and none of the custom clients. No file breaks the core rule: `BASELINE` in `config/eslint/layers.rules.cjs` is empty since Phase 3 moved `ClientRegistry` to `src/clients/` and `EsiClientConfig` to `src/core/`, and `tests/tdd/layers/layers-lint.test.ts` fails if an entry is added. The authoring view of the same rule is [DESIGN-RULES.md §7](DESIGN-RULES.md#7--layers).

```mermaid
flowchart BT
    ports["src/core/ports<br/>(imports nothing)"]
    generated["src/generated"]
    subgraph coreTree ["src/core"]
        core["pipeline, endpoint maps"]
        routes["esi-operations.generated.ts<br/>(route table, imports nothing)"]
    end
    adapters["src/adapters"]
    client["src/client (./client entry)"]
    custom["custom clients (the product):<br/>clients/, EsiClient, EsiClientBuilder, index"]
    auth["src/auth"]
    sde["src/sde (side module)"]
    mcp["src/mcp (MCP server, ./mcp)"]

    generated --> ports
    core --> ports
    core --> routes
    adapters --> core
    adapters --> ports
    client --> adapters
    client --> core
    client --> generated
    custom --> core
    custom --> auth
    auth --> core
    auth --> ports
    auth -. "EsiTokenManager.createClient" .-> custom
    sde --> ports
    mcp -- "index, errors entries" --> custom

    style ports fill:#f3e5f5,stroke:#6a1b9a
    style custom fill:#e3f2fd,stroke:#1565c0,stroke-width:2px
    style coreTree fill:#fce4ec,stroke:#c62828
    style routes fill:#e8eaf6,stroke:#283593
    style sde fill:#eceff1,stroke:#37474f
    style mcp fill:#e0f2f1,stroke:#00695c
```

Solid arrows are the directions the rule permits for the ruled trees (ports, generated, core, adapters, SDE). The route table lives inside `src/core`, so the endpoint maps read it without crossing a layer; `src/generated` is the separate tree of operations that only `./client` uses. In `layers.rules.cjs` the custom-client trees are the `LEGACY` list, a name from before they were confirmed as the product; the rule itself, that `src/client` and `src/adapters` do not import them, is unchanged. Auth and the custom clients have no rule between them: `index.ts` re-exports `src/auth`, and `EsiTokenManager.createClient` constructs an `EsiClient` (the dashed arrow), so the two import each other at the directory level. Phase 7 deprecates `EsiTokenManager.createClient` in favour of `as()`; removing it, and the dashed arrow with it, needs a future major release that is not scheduled. The custom clients it builds stay ([CLIENT-ARCHITECTURE.md](CLIENT-ARCHITECTURE.md)).

---

## 2. Request Lifecycle

Every domain method takes the same route. Order matters: a stage cannot see the effect of a later one.

1. **Domain method → `createClient` closure** (`src/core/endpoints/createClient.ts`). Logs a deprecation warning if the definition carries `deprecated`. `buildEndpointPath` assembles the path, query and body, and appends `datasource` when one is set. The request body is validated against `requestSchema` only when `validateRequest` is on; failure throws `EsiValidationError` with `direction: 'request'`.
2. **Spec-aware cache check** (`trySpecAwareCacheHit`). For a GET whose template has a generated TTL, a cached entry younger than that TTL is returned with no network call.
3. **Retry** (`RetryStrategy.execute`). Wraps everything below. Every attempt after the first checks the spec-TTL cache again before sending, because a concurrent call may have stored a fresh copy during the backoff. See [§5](#5-retry-and-deduplication).
4. **Deduplication.** Inside each attempt, an identical in-flight GET without a body joins the existing promise. The key is `buildDedupeKey(endpoint)`: the endpoint, prefixed by the same identity hash the cache uses when the endpoint requires auth.
5. **`executeSingleFetch`.** Build headers (below) → request interceptors → circuit breaker check → rate limiter check → fetch with timeout → parse headers → rate limiter learns from the response → circuit breaker records the outcome.
6. **Status handling** (`executeRequest`, then `statusHandling.ts`).
   - **201 or 204 on a non-GET** first runs `invalidateAfterWrite` (see [§4](#4-caching)).
   - **201** parses the body if there is one and returns it.
   - **`emptyWhenNoContent`.** On the two routes that opt in (`getPublicContractBids` and `getPublicContractItems`, where ESI answers an expired contract with a 200 and `Content-Length: 0`), such a 200 resolves with no body, and `createClient` turns that, or a 204, into `[]`. Elsewhere an empty 200 body is a `JSON_PARSE_ERROR`.
   - **304 with the entry gone.** When the request was sent as a revalidation but its cache entry was evicted while it was in flight (a write to its path, or expiry), `executeRequest` runs again; the repeat finds no entry, sends no `If-None-Match` and gets the current representation.
   - **304** otherwise serves the cached body and stores it again, restarting its TTL, or throws `EsiError(304)` if there is none. **204** returns `undefined`.
   - **5xx** with a cached copy serves it stale. Any other non-2xx throws `EsiError`; the message carries ESI's own `{ "error": "..." }` reason when the body has one (`readEsiErrorReason`, trimmed to 200 characters), and 401 and 403 add remediation text.
   - **2xx body.** An endpoint with `textResponse` (today only `meta.getOpenApiYaml`) reads the body as text; every other endpoint parses JSON.
7. **Cache write and pagination.** A successful GET with an ETag is cached, unless a write invalidated its path while it was in flight (the write generation, [§4](#4-caching)). A multi-page response is not cached here: `handleOffsetPagination` caches it once, after every page is merged. A non-GET that reaches this step invalidates the path. Cursor pagination reads `x-cursor-before` / `x-cursor-after`; offset pagination follows `x-pages` and merges the pages.
8. **Response interceptors → Zod validation → envelope.** Interceptors see the assembled response. When `validateResponse` is on (the default) the body is replaced by `safeParse().data`, or the cached copy is evicted (`evictRejectedResponse`) and `EsiValidationError` is thrown. `withMetadata()` and `withSafeMode()` wrap the result last.

**Request headers** (`buildRequestHeaders` in `requestPipeline/headers.ts`):

| Header                 | When                       | Value                                                                                                        |
| ---------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `Accept`               | Always                     | `application/json`, or the endpoint's `textResponse.accept` (`meta.getOpenApiYaml` asks for YAML)            |
| `Accept-Encoding`      | Always                     | `gzip, deflate, br`                                                                                          |
| `User-Agent`           | Always                     | `<userAgent> @lgriffin/esi.ts/<version>` when a `userAgent` is configured, else the library identifier alone |
| `X-Compatibility-Date` | Always                     | The client's `compatibilityDate`, else `COMPATIBILITY_DATE` (`2026-08-18`) from `src/core/constants.ts`      |
| `X-User-Agent`         | When there is a value      | The configured `userAgent`, else the `clientId` if it is a legal header value                                |
| `X-Tenant`             | When `tenant` is set       | The tenant                                                                                                   |
| `Accept-Language`      | When `language` is set     | The language                                                                                                 |
| `Authorization`        | Only when `requiresAuth`   | `Bearer <token>`; with no token configured the call throws `NO_AUTH_TOKEN` before any network I/O            |
| `If-None-Match`        | GET, cache on, ETag stored | The stored ETag for this identity's cache key                                                                |
| `Content-Type`         | When there is a body       | `application/json`                                                                                           |

#### Happy Path

```mermaid
sequenceDiagram
    participant App as Consumer
    participant DC as DomainClient
    participant CC as createClient
    participant HR as handleRequest
    participant FE as fetchExecution
    participant ESI as ESI API

    App->>DC: getMarketPrices()
    DC->>CC: build path (+ optional request validation)
    CC->>HR: handleRequest()
    HR->>HR: trySpecAwareCacheHit()
    Note over HR: miss → retry → dedup → executeRequest
    HR->>FE: executeSingleFetch()
    Note over FE: headers → interceptors → CB → rate limit → fetch
    FE->>ESI: HTTP request
    ESI-->>FE: 200 + JSON
    FE-->>HR: response + parsed headers
    Note over HR: cache write, pagination, response interceptors
    HR-->>CC: { headers, body }
    Note over CC: Zod validation
    CC-->>App: typed data
```

#### Error and Edge-Case Handling

```mermaid
sequenceDiagram
    participant HR as executeRequest
    participant SH as statusHandling
    participant Cache as ETagCache
    participant PO as pagination
    participant RS as RetryStrategy

    alt 201 / 204 on a write
        HR->>Cache: invalidateAfterWrite(path)
        HR-->>HR: body (201) or undefined (204)
    else 304, entry evicted in flight
        HR->>HR: executeRequest() again, no If-None-Match
    else 304 Not Modified
        HR->>SH: handleEarlyStatus()
        SH->>Cache: get(key)
        Cache-->>HR: cached data (or EsiError 304)
    else 401 + token provider
        HR-->>RS: throw EsiError 401
        RS->>RS: refreshToken() once, re-run attempt
    else 5xx + cached data
        HR->>SH: handleErrorResponse()
        SH->>Cache: stale fallback
        Cache-->>HR: stale data
    else 4xx / 5xx (no cache)
        HR->>SH: handleErrorResponse()
        SH-->>RS: throw EsiError (retried if retryable)
    else Cursor headers present
        HR->>PO: handleCursorPagination()
        PO-->>HR: data + cursors
    else Multi-page (x-pages > 1)
        HR->>PO: handleOffsetPagination()
        PO-->>HR: merged pages
    end
```

---

## 3. Dependency Injection

Every resilience feature is behind an interface and scoped to one `ApiClient` instance; there are no shared singletons in the pipeline. A `null` dependency disables that feature for that client.

`configureApiClient()` builds the defaults from `EsiClientConfig`. At request time `requestPipeline/dependencies.ts` resolves each one:

| Dependency        | Setter on `ApiClient` | Default from `configureApiClient`                  | Resolution when absent                                              |
| ----------------- | --------------------- | -------------------------------------------------- | ------------------------------------------------------------------- |
| `ICache`          | `setCache()`          | `ETagCacheManager` unless `enableETagCache: false` | `resolveCache()` → `null`: no ETag, spec-TTL or stale caching       |
| `IRateLimiter`    | `setRateLimiter()`    | `RateLimiter`, always                              | `resolveRateLimiter()` **throws** `CONFIGURATION_ERROR`             |
| `ICircuitBreaker` | `setCircuitBreaker()` | `CircuitBreaker` only if `enableCircuitBreaker`    | `resolveCircuitBreaker()` → `null`: no circuit breaking             |
| `IRetryStrategy`  | `setRetryStrategy()`  | none; `retryConfig` of 3 retries, 1 s, 30 s        | `resolveRetryStrategy()` → `new RetryStrategy(retryConfig)`         |
| `IDeduplicator`   | `setDeduplicator()`   | `RequestDeduplicator` unless disabled              | read directly; `null` means no coalescing                           |
| `FetchLike`       | `setFetch()`          | none                                               | `globalThis.fetch`                                                  |
| `ILogger`         | `setLogger()`         | only when `logger` or `logLevel` is configured     | global logger, then the pino default (see [LOGGING.md](LOGGING.md)) |

Per-client settings are plain values with a setter each. `configureApiClient` or the construction surface sets them from `EsiClientConfig`:

| Setting                                | Setter                                           | Set by                      | Effect                                                                                                   |
| -------------------------------------- | ------------------------------------------------ | --------------------------- | -------------------------------------------------------------------------------------------------------- |
| `tenant`                               | `setTenant()`                                    | `configureApiClient`        | `X-Tenant`; refused when not a legal header value                                                        |
| `userAgent`                            | `setUserAgent()`                                 | `configureApiClient`        | Prefixes `User-Agent`, sets `X-User-Agent`; validated in the setter                                      |
| `compatibilityDate`                    | `setCompatibilityDate()`                         | All three surfaces          | `X-Compatibility-Date`                                                                                   |
| `language`                             | `setLanguage()`                                  | each surface                | `Accept-Language`                                                                                        |
| `datasource`                           | `setDatasource()`                                | each surface                | `datasource` query parameter                                                                             |
| `onTokenRefresh`                       | `setTokenProvider()`                             | each surface                | 401 refresh (§5)                                                                                         |
| `accessToken`                          | `setAccessToken()`                               | the `ApiClient` constructor | `Authorization` on `requiresAuth` endpoints                                                              |
| `validateResponse` / `validateRequest` | `setValidateResponse()` / `setValidateRequest()` | `configureApiClient`        | Zod validation ([§10](#10-response-and-request-validation))                                              |
| `timeout`                              | `setTimeout()`                                   | `configureApiClient`        | Per-request `AbortController` timeout, default 30 s                                                      |
| `incompletePages`                      | `setIncompletePages()`                           | `configureApiClient`        | Truncate (default) or throw on an incomplete page walk ([PAGINATION.md](PAGINATION.md#incomplete-walks)) |

**Time is injectable on every surface.** `src/core/clock.ts` exports `systemClock`, the `Clock` port's real implementation, and `npm run lint:determinism` blocks new direct reads of `Date.now()`, timers and `Math.random()` in `src/`. A `clock` in the config (`new EsiClient({ clock })`, the builder's `withConfig`, `EsiApiFactory.createClient`, or `createEsi({ clock })`) reaches `configureApiClient`, which puts the `Clock` on the `ApiClient` and into the `ETagCacheManager`, `RateLimiter` and `CircuitBreaker` it builds, so cache age, retry back-off, rate-limit waits and the circuit reset timeout follow it; without one they read the wall clock through `systemClock` and wait on real timers. The cleanup intervals and the request timeout still run on real time (their sites remain in `scripts/quality/determinism-baseline.json`). `EsiTokenManager` takes a `now` function for tests.

**The ports are not the interfaces above.** The `ApiClient` setters take the `I*` interfaces. The Phase 2 ports in [§1a](#1a-ports-adapters-and-the-layer-rule) are the seams `./client` exports; the existing classes match `HttpTransport`, `Logger` and `TokenProvider` structurally but none declares `implements` for a port.

```mermaid
flowchart LR
    subgraph ConfigFactory ["configureApiClient()"]
        Wire["Config → Middleware"]
    end

    subgraph Client ["ApiClient instance"]
        cache["ICache"]
        rl["IRateLimiter"]
        cb["ICircuitBreaker"]
        dedup["IDeduplicator"]
        retry["IRetryStrategy"]
        fetch["FetchLike"]
        logger["ILogger"]
    end

    subgraph Resolution ["dependencies.ts"]
        rc["resolveCache"]
        rr["resolveRateLimiter"]
        rcb["resolveCircuitBreaker"]
        rrt["resolveRetryStrategy"]
    end

    Wire --> Client
    rc --> cache
    rr --> rl
    rcb --> cb
    rrt --> retry

    style ConfigFactory fill:#fff3e0,stroke:#e65100
    style Client fill:#e3f2fd,stroke:#1565c0
    style Resolution fill:#e8f5e9,stroke:#2e7d32
```

### Middleware inventory

| Concern         | Interface                                    | Default            | Key defaults                                                               |
| --------------- | -------------------------------------------- | ------------------ | -------------------------------------------------------------------------- |
| Rate limiter    | `IRateLimiter`                               | on, mandatory      | Buckets from generated groups; 420/429 → 60 s block; 50 ms minimum spacing |
| Circuit breaker | `ICircuitBreaker`                            | off, opt-in        | 5 failures, 30 s reset, 1 half-open probe, key by resolved path            |
| Deduplicator    | `IDeduplicator`                              | on                 | GET without body only                                                      |
| Retry           | `IRetryStrategy`                             | on                 | 3 retries, 1 s base, 30 s cap, GET only                                    |
| ETag cache      | `ICache`                                     | on                 | 1000 entries, 5 min default TTL, 60 s sweep                                |
| Interceptors    | `RequestInterceptor` / `ResponseInterceptor` | none               | Sequential, unsubscribe closure returned                                   |
| Transport       | `FetchLike`                                  | global fetch       | 30 s timeout                                                               |
| Logger          | `ILogger`                                    | pino, level `warn` | Per-client, falls back to global, then default                             |

---

## 4. Caching

Caching is on by default and has three tiers, checked in order.

```
Request (GET)
  │
  ▼
Tier 1  Spec TTL        entry younger than the generated TTL → return it, no HTTP call
  │ miss or expired
  ▼
Tier 2  ETag            send If-None-Match → 304 returns the cached body
  │ changed or no entry
  ▼
Tier 3  Full request    200 → cache it (if ESI sent an ETag)
```

**Spec TTL.** `esi-cache-ttls.generated.ts` maps `METHOD:template` to the `x-cache-age` value from the OpenAPI spec. Only GETs whose template has an entry are eligible. Within that window the stored body is returned with `cacheHitType: 'spec-ttl'`.

**Lifetime of a stored entry.** The freshness TTL is the generated spec TTL, else `Cache-Control: max-age`. An entry is kept for its freshness TTL plus one hour (`STALE_RETENTION_MS` in `cachePolicy.ts`), so after the spec-TTL window closes the entry still supplies `If-None-Match` and a stale body. An entry whose response gave no freshness TTL is kept for the cache's `defaultTtl` (5 minutes). Only responses that carry an `ETag` are stored. A 304 stores the entry again, which restarts both windows.

**Stale on error.** When ESI returns a 5xx and a cached entry exists, that entry is returned with `stale: true` and `cacheHitType: 'stale-on-error'` instead of throwing. Because nothing is thrown, the retry strategy does not retry that call. For a spec-TTL endpoint this applies from the end of the spec TTL until the retention hour runs out.

**Write invalidation.** Every successful non-GET, including the body-less 201 and 204 replies, runs `invalidateAfterWrite` (`cachePolicy.ts`) with the request path, query stripped. It does three things, in this order:

1. Detaches in-flight deduplicated reads under that path (`IDeduplicator.detachByPath`), so a read that starts after the write is not handed the response to one that started before it.
2. Deletes every cache entry whose key contains the path (`ICache.deleteByPath`).
3. Bumps the cache's write generation and records the path. A GET takes the generation before it is sent (`currentWriteGeneration`); `cacheResponse` declines to store its body if a write to the same path happened while it was in flight. The last 64 writes are kept; a read that outlived more is treated as overtaken.

**Across processes.** `deleteByPath` reaches only the entries this process knows about. When a supplied `CacheStore` is shared between processes and implements the optional `publishInvalidation` and `onInvalidate`, `CacheStoreCache` (`src/core/cache/CacheStoreCache.ts`) carries the write to the other holders: each `deleteByPath` publishes `{ kind: 'path', path }` after deleting its own keys, and each `clear()` publishes `{ kind: 'clear' }`. A holder that receives an event detaches the matching in-flight reads from every deduplicator `configureApiClient` attached to it, deletes the keys it wrote under the path (a clear keeps its tracked keys), and calls `recordWrite` (`src/core/cache/writeLog.ts`), so a read it has in flight does not cache the pre-write body. Publishing is best effort: a publisher that throws does not fail the write. A store that already implements the full `ICache` is used as itself and does this on its own. `tests/tdd/core/cacheStoreInvalidation.test.ts` runs two runtimes over one shared store.

```mermaid
sequenceDiagram
    participant A as Process A write path
    participant CA as CacheStoreCache A
    participant S as Shared CacheStore
    participant CB as CacheStoreCache B
    participant B as Process B dedup and write log

    A->>A: detach in-flight reads under path
    A->>CA: deleteByPath(path)
    CA->>S: delete the keys A wrote under path
    CA->>S: publishInvalidation(kind path, path)
    A->>A: bump write generation
    S-->>CB: onInvalidate listener(event)
    CB->>B: detachByPath(path) on each attached deduplicator
    CB->>S: delete the keys B wrote under path
    CB->>B: recordWrite(path)
    Note over B: a read in flight in B declines to cache the pre-write body
```

**Multi-page responses** are cached once, by `handleOffsetPagination`, after every page is merged. Page 1 is not cached on its own, so a retried call cannot revalidate against page 1 and resolve with it after a 304.

**Validation failure evicts.** `executeRequest` caches a GET body before `createClient` validates it. When the body fails the schema, `evictRejectedResponse` deletes the entry, so the rejected body is not served again from the spec TTL or after a 304.

**Keys and isolation.** Public endpoints are keyed by URL and shared across callers of the same client. Authenticated endpoints prefix the key with the caller's identity (`src/core/cache/cacheKey.ts`, `src/core/util/callerIdentity.ts`): `character:<id>` read from the `sub` claim of an EVE SSO token once ESI has answered a request under that token (a 2xx or 304 marks it accepted; until then the token is keyed by its hash and sends the character's ETag only as `If-None-Match`, so a forged claim earns a 401 rather than an entry), or the first 16 hex characters of a SHA-256 hash of the `Authorization` header for a token that names no character. A token refresh keeps the character's entries, two characters never share a cached body, and the in-flight deduplicator draws the same line. See [SECURITY.md](SECURITY.md).

**Eviction.** When `maxEntries` is reached, storing a new key evicts the oldest entry; replacing a stored key evicts nothing. Retention past the freshness TTL does not raise this bound. A timer removes expired entries every `cleanupInterval`; `shutdown()` stops it.

```typescript
const client = new EsiClient({
  enableETagCache: true, // default
  etagCacheConfig: {
    maxEntries: 1000, // default
    defaultTtl: 300_000, // ms, entry lifetime when neither spec nor Cache-Control gives a TTL
    cleanupInterval: 60_000, // ms
  },
});

const stats = client.getCacheStats(); // { totalEntries, maxEntries, hits, misses, hitRate, oldestEntry, newestEntry } or null
client.updateCacheConfig({ maxEntries: 2000 });
client.clearCache();

// See where a response came from
const result = await client.alliance.withMetadata().getAllianceById(99000001);
result.meta.fromCache; // boolean
result.meta.cacheHitType; // 'spec-ttl' | 'etag-304' | 'stale-on-error' | undefined
```

Set `enableETagCache: false` to disable all three tiers.

---

## 5. Retry and Deduplication

**Retry** (`src/core/RetryStrategy.ts`) wraps each call from `handleRequest` and each page from `handleSinglePageRequest`.

| Rule            | Behaviour                                                                                                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What is retried | An `EsiError` whose `retryable` is true: status 0 (network or timeout), 420, 429, 502, 503, 504                                                                                                |
| Which methods   | GET only, unless `retryMutations: true`                                                                                                                                                        |
| Delay           | `baseDelayMs × 2^attempt × jitter(0.75–1.25)`, capped at `maxDelayMs`                                                                                                                          |
| Defaults        | `configureApiClient` sets `maxRetries: 3`, `baseDelayMs: 1000`, `maxDelayMs: 30000`; `retryAttempts` overrides only the count; a `retryConfig` without `maxRetries` keeps `retryAttempts` or 3 |
| Token refresh   | One refresh per call on a 401 when the endpoint requires auth and a token provider is set; the attempt is then re-run                                                                          |
| Cache re-check  | From the second attempt on, `handleRequest` checks the spec-TTL cache before sending; a copy stored during the backoff is served                                                               |
| Refresh failure | Rethrown as-is if it is an `EsiError`, otherwise an `EsiTokenRefreshError` with the original on `cause`                                                                                        |
| Circuit open    | `CircuitOpenError` is rethrown immediately and never retried                                                                                                                                   |

Concurrent refreshes on one `ApiClient` share one in-flight provider call. Supply a custom `IRetryStrategy` through `retryStrategy` in the config or `ApiClient.setRetryStrategy()`.

**Deduplication** (`src/core/RequestDeduplicator.ts`) keys by `buildDedupeKey`: the resolved endpoint, prefixed with the caller's identity hash when the endpoint requires auth, so two concurrent GETs under different tokens are never answered from one response. It applies only to GETs without a body. Callers that arrive while a request is in flight receive the same promise, including its rejection. Because it sits inside the retry loop, each retry attempt re-enters the deduplicator. A successful write detaches in-flight reads under its path (§4). Disable it with `enableRequestDeduplication: false`.

---

## 6. Rate Limiting

ESI assigns most endpoints to a named rate-limit group with its own token bucket. The groups are extracted from the OpenAPI spec into `esi-rate-limit-groups.generated.ts`, so a burst against `market-order` does not throttle `char-notification`. Rate limiting is always on and needs no configuration.

**What the limiter does before each fetch** (`RateLimiter.checkRateLimit`):

1. **Blocked group.** If the group is blocked, sleep until the block ends and check again, up to ten times. If it is still blocked, throw a retryable `EsiError(429)` rather than send the request.
2. **Legacy error limit.** If `x-esi-error-limit-remain` is 10 or fewer, wait up to 5 s; if it is exhausted, wait for `x-esi-error-limit-reset`.
3. **Bucket pressure.** If the group's bucket is empty, wait 1 s. If remaining tokens are at or below `decelerationThreshold` (20%) of the limit, add a delay that grows to 1 s as the bucket drains.
4. **Minimum spacing.** Serialise requests so they are at least `minDelayMs` (50 ms) apart.

**What it learns after each fetch** (`updateFromResponse`): `x-ratelimit-remaining`, `-limit` and `-used` overwrite the bucket, and `x-ratelimit-group` selects the bucket when ESI names one. `Retry-After` blocks the group for that many seconds, or until that date when it is an HTTP date (an unreadable value is ignored); a 420 or 429 blocks it for 60 s if nothing longer is set. The limiter does not decrement tokens locally; ESI's headers are the source of truth. ESI's own charging table (2xx = 2, 3xx = 1, 4xx = 5, 5xx = 0) is exposed as `RateLimiter.getTokenCost(status)` for callers that want to budget.

**Endpoints without a group** share one fallback bucket that is only ever blocked by a 420/429.

```typescript
import { createHash } from 'node:crypto';

const client = new EsiClient({
  rateLimiterConfig: {
    minDelayMs: 50, // default
    decelerationThreshold: 0.2, // default
    // Multi-character apps: one set of group buckets and one error limit per key
    // The key is held in memory as a bucket name, so hash the token, never return it
    userKeyExtractor: (headers) => {
      const auth = headers['Authorization'];
      return auth
        ? createHash('sha256').update(auth).digest('hex').slice(0, 16)
        : 'anon';
    },
    // Tighter local budget for one endpoint (key uses snake_case params, no trailing slash)
    endpointOverrides: {
      'GET:markets/{region_id}/orders': {
        maxTokens: 100,
        windowSizeMs: 60_000,
      },
    },
  },
});
```

`userKeyExtractor` receives the outgoing request headers, after request interceptors have run. Its return value is stored unhashed as a map key, so it must not be the raw `Authorization` header. Idle user bucket sets are dropped after 15 minutes.

**Monitoring.** Per-response rate-limit state is available on `withMetadata()` results as `meta.rateLimit`. The `IRateLimiter` instance exposes `getStatus()` (worst bucket across all groups), `getGroupStatus(group)`, `getAllGroupStatuses()` and `isBlocked(group?)`; the last three read the shared buckets, not per-user ones. `EsiClient` does not expose the limiter directly; hold a reference by constructing an `ApiClient` yourself or by passing your own `IRateLimiter` to `ApiClient.setRateLimiter()`.

```mermaid
flowchart TB
    start["checkRateLimit()"] --> blocked{"Group blocked?"}
    blocked -->|Yes| wait["Sleep until unblocked<br/>(10 checks, then EsiError 429)"]
    blocked -->|No| legacy{"Error limit ≤ 10?"}
    wait --> legacy
    legacy -->|Yes| slow["Wait ≤ 5 s or until reset"]
    legacy -->|No| bucket{"Bucket empty or ≤ 20%?"}
    slow --> bucket
    bucket -->|Yes| decel["Wait up to 1 s"]
    bucket -->|No| spacing["Minimum spacing"]
    decel --> spacing
    spacing --> pass["Send request"]

    style start fill:#e8f5e9,stroke:#2e7d32
```

---

## 7. Circuit Breaker

The circuit breaker stops sending requests to a key that keeps failing. It is **off by default**; turn it on with `enableCircuitBreaker: true`. `circuitBreakerConfig` on its own does nothing.

```mermaid
stateDiagram-v2
    [*] --> Closed

    Closed --> Closed: success or 4xx (resets count)
    Closed --> Open: failures >= failureThreshold

    Open --> Open: resetTimeoutMs not elapsed
    Open --> Open: success of a call admitted before it opened
    Open --> HalfOpen: next request after resetTimeoutMs

    HalfOpen --> Closed: probe succeeds
    HalfOpen --> Open: probe fails

    note right of Closed
        Failures: status 0 (network, timeout),
        420, 429, 5xx. Any other response
        is a success and resets the count.
    end note

    note right of Open
        checkCircuit throws CircuitOpenError
        with retryAfterMs. No HTTP call.
    end note

    note left of HalfOpen
        Probe requests are admitted up to
        halfOpenMaxAttempts, counting the call
        that moved the circuit to half-open.
        Extra requests throw CircuitOpenError.
    end note
```

**Where it runs.** In `executeSingleFetch`, after request interceptors and before the rate limiter. A `try/finally` with a `cbRecorded` flag records a failure if anything between the check and the response throws, including a rate-limiter abort, so a half-open probe slot is never leaked. The retry strategy rethrows `CircuitOpenError` without retrying.

**Configuration** (`CircuitBreakerConfig`):

| Option                | Default      | Description                                                                                   |
| --------------------- | ------------ | --------------------------------------------------------------------------------------------- |
| `failureThreshold`    | 5            | Consecutive failures before opening                                                           |
| `resetTimeoutMs`      | 30000        | Time after the last failure before a request may probe                                        |
| `halfOpenMaxAttempts` | 1            | Probe admissions counted in half-open                                                         |
| `keyStrategy`         | `'resolved'` | How requests map to circuits; see below                                                       |
| `staleThresholdMs`    | 3600000      | Age after which a closed, zero-failure circuit is removed by `cleanup()`                      |
| `cleanupIntervalMs`   | disabled     | Runs `cleanup()` on an unref'd timer when set above 0; `staleThresholdMs` is a sensible value |

**Keying.**

| Strategy     | Key                                                        | Effect                                                             |
| ------------ | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| `'resolved'` | Resolved path without query, e.g. `characters/12345/`      | One failing character does not open the circuit for others         |
| `'template'` | Endpoint definition path, e.g. `characters/{characterId}/` | One circuit for the whole endpoint; detects a systemic ESI failure |

**Handling and diagnostics.**

```typescript
import {
  EsiClient,
  isCircuitOpen,
  createConsoleLogger,
} from '@lgriffin/esi.ts';

const log = createConsoleLogger('info');

const client = new EsiClient({
  enableCircuitBreaker: true,
  circuitBreakerConfig: { keyStrategy: 'template' },
});

try {
  await client.characters.getCharacterPublicInfo(12345);
} catch (err) {
  if (isCircuitOpen(err)) {
    log.warn(`${err.endpoint} open, retry in ${err.retryAfterMs} ms`);
  }
}

const stats = client.getCircuitBreakerStats();
// { totalCircuits, openCircuits, circuits: { [key]: { state, failures } } } or null when disabled

client.resetCircuitBreaker('characters/{characterId}/'); // one key, in the format of the active strategy
client.resetCircuitBreaker(); // all circuits

client.shutdown(); // stops the cleanup timer and clears circuits
```

`CircuitOpenError` extends `EsiError` with `statusCode` 0 and `.retryable` false, so `isEsiError(err)` is true for it. See [ERRORS.md](ERRORS.md#circuitopenerror-extends-esierror).

---

## 8. Interceptors

Interceptors hook into the pipeline for logging, metrics, tracing headers or response transformation. `MiddlewareManager` (`src/core/middleware/Middleware.ts`) holds two ordered lists; `middlewareBridge.ts` applies them.

```typescript
interface RequestContext {
  url: string; // full URL
  endpoint: string; // resolved path
  method: string;
  headers: Record<string, string>; // a copy; return it to apply changes
  body?: unknown;
}

interface ResponseContext {
  url: string;
  endpoint: string;
  method: string;
  status: number;
  headers: Record<string, string>;
  body: unknown;
  durationMs: number;
  fromCache: boolean;
}

type RequestInterceptor = (
  ctx: RequestContext,
) => RequestContext | Promise<RequestContext>;
type ResponseInterceptor = (
  ctx: ResponseContext,
) => ResponseContext | Promise<ResponseContext>;
```

**Registration and removal.** Pass arrays as `requestInterceptors` / `responseInterceptors` in the config, or add them at runtime. Each `add*` returns an unsubscribe function that removes that interceptor.

```typescript
const client = new EsiClient({
  requestInterceptors: [
    (ctx) => ({
      ...ctx,
      headers: { ...ctx.headers, 'X-Trace-Id': crypto.randomUUID() },
    }),
  ],
});

const unsubscribe = client.addResponseInterceptor((ctx) => {
  metrics.histogram('esi.response_ms', ctx.durationMs, {
    status: ctx.status,
    cached: ctx.fromCache,
  });
  return ctx;
});
unsubscribe();
```

**Ordering and scope.**

| Rule                      | Behaviour                                                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Order                     | Registration order. Each interceptor is awaited and receives the previous one's return value                                  |
| Request interceptors run  | On every HTTP attempt: each retry and each page. After header construction, before the circuit breaker and rate limiter       |
| Request changes applied   | `url`, `headers` and `body`. `method` and `endpoint` are informational                                                        |
| Response interceptors run | Once per `handleRequest` call on the assembled result, including spec-TTL and stale cache hits, after offset pages are merged |
| Response changes applied  | `headers` and `body`. Zod validation runs after, on the modified body                                                         |
| Not run                   | Response interceptors do not run when the call throws, or on the per-page path used by `stream*` and `fetchAll*`              |
| Cost when unused          | Both bridges return immediately when no interceptor is registered                                                             |

An interceptor that throws fails the request with that error. Because request interceptors see the `Authorization` header, treat them as trusted code.

---

## 9. Client Creation Patterns

Three construction surfaces, the product, all wired by `configureApiClient()`, so middleware is identical whichever one is used. `constructionParity.test.ts` checks that. `createEsi()` from `./client` calls `configureApiClient()` too, so the spec-shaped surface gets the same middleware.

| Pattern                                 | Use case              | What you get                                                                                                                                                                                                                       |
| --------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **EsiClient**                           | Most consumers        | Every domain client as a lazy getter (`client.market`, `client.alliance`, …)                                                                                                                                                       |
| **EsiClientBuilder** `.build()`         | Selective             | A `CustomEsiClient` with only the clients you add, and fluent configuration                                                                                                                                                        |
| **EsiClientBuilder** `.buildPublic()`   | Public data only      | A `PublicCustomEsiClient`: no token whatever the config or `ESI_ACCESS_TOKEN` says, a type without the authenticated methods, and `Authorization` withheld after request interceptors (`MiddlewareManager.withholdRequestHeaders`) |
| **EsiApiFactory** `.createClient(type)` | Single-domain scripts | One domain client on its own `ApiClient`, which it owns; the nine named factory methods are deprecated                                                                                                                             |
| `client.as(identity)`                   | Many characters       | On `EsiClient` and `CustomEsiClient`: the same custom clients sending as one identity, over `ApiClient.forIdentity`, which shares the root's cache, rate limiter, breaker, deduplicator, retry and interceptors                    |
| `createEsi()` (`./client`)              | Spec-shaped calls     | `esi.public` and `esi.as(identity)` scope trees over `PipelineTransport`, on the same pipeline (§1a); `esi.as` uses `forIdentity` as well                                                                                          |

`ClientRegistry` maps each of the <!-- metric:clients -->39<!-- /metric --> `ApiClientType` names to its class. `ARCH-08` requires every surface to expose the same set. `CustomEsiClient` has a getter for every registered client, checked at compile time by `tests/tdd/core/customClientGetters.test.ts`. `EsiApiFactory` reaches all <!-- metric:clients -->39<!-- /metric --> through `createClient(type)` and has named methods for 9 (`createAllianceClient`, `createCharacterClient`, `createCorporationClient`, `createMarketClient`, `createUniverseClient`, `createFleetClient`, `createAssetsClient`, `createWalletClient`, `createMailClient`), deprecated since 11.0.0 in favour of `createClient(type)` and the builder; nothing checks its client set. `ARCH-14` keeps all three surfaces and every domain client undeprecated.

All three surfaces call `setCompatibilityDate()` from the config before `configureApiClient()`. `constructionParity.test.ts` checks that a `compatibilityDate` reaches the `ApiClient` from each of them.

**`ApiClientBuilder`** (`src/core/ApiClientBuilder.ts`, exported from the root) is a fourth, lower-level way in. It builds a bare `ApiClient` with a rate limiter (the default `RateLimiter` unless one is given) and whatever cache, circuit breaker, timeout and fetch it is handed. It does not call `configureApiClient()`, so there is no deduplicator, no default cache, and no retry configuration: `resolveRetryStrategy` then builds a `RetryStrategy` with its own defaults, which retry nothing. Use it to hand-assemble a client for a test or an unusual host, not as a construction surface.

**`EsiTokenManager.createClient(characterId)`** returns an `EsiClient` bound to one character's token and refresh provider. 11.0.0 deprecates it and `EsiApiFactory`'s named methods (JSDoc `@deprecated`, no runtime warning) in favour of `createClient(type)`, the builder and, for many characters, `esi.as(tokens.identity(characterId))` ([MULTI-CHARACTER.md](MULTI-CHARACTER.md)). Removing them needs a future major release; none is scheduled. 12.1.0 also deprecated the rest of the construction tree, and 12.2.0 lifted that ([CLIENT-ARCHITECTURE.md](CLIENT-ARCHITECTURE.md)).

**Who owns the pipeline** (`src/core/pipelineOwnership.ts`). Timers are owned by whoever built the `ApiClient`. `EsiClient.shutdown()` and `CustomEsiClient.shutdown()` stop the cache sweep and circuit-breaker cleanup they built and drop the in-flight table, leaving a cache store, circuit breaker or deduplicator supplied in the config to its owner; a domain client reached through them shares that pipeline, and its own `shutdown()` does nothing. `EsiApiFactory.createClient` records with `claimPipeline` that its domain client owns the pipeline it built, so that client's `shutdown()` stops it on the same terms. `diagnosticsFor(apiClient)` returns one `EsiDiagnostics` per `ApiClient`, so `client.diagnostics` and every domain client's `diagnostics` over the same pipeline read and reset the same counters.

```mermaid
flowchart TB
    p1["new EsiClient()"]
    p2["EsiClientBuilder<br/>.addClients().build()"]
    p2p["EsiClientBuilder<br/>.buildPublic()<br/>(no token)"]
    p3["EsiApiFactory<br/>.createClient(type)"]
    p4["createEsi()<br/>(./client)"]

    cw["configureApiClient()"]

    subgraph Infra ["One ApiClient's infrastructure"]
        ac["ApiClient"]
        shared["ETagCache · RateLimiter · CircuitBreaker<br/>RetryStrategy · Deduplicator · interceptors"]
    end

    view["client.as(identity) · esi.as(identity)<br/>ApiClient.forIdentity: own token, shared middleware"]
    own["claimPipeline: the domain client<br/>owns it, its shutdown() stops it"]

    p1 --> cw
    p2 --> cw
    p2p --> cw
    p3 --> cw
    p4 --> cw
    cw --> ac
    ac --> shared
    ac -- "forIdentity" --> view
    view -. "shares" .-> shared
    p3 -.-> own

    style p1 fill:#e3f2fd,stroke:#1565c0
    style p2 fill:#e3f2fd,stroke:#1565c0
    style p2p fill:#e3f2fd,stroke:#1565c0
    style p3 fill:#e3f2fd,stroke:#1565c0
    style p4 fill:#e8eaf6,stroke:#283593
    style cw fill:#fce4ec,stroke:#c62828
    style Infra fill:#eceff1,stroke:#37474f
    style view fill:#e8f5e9,stroke:#2e7d32
    style own fill:#fff3e0,stroke:#e65100
```

Each construction call builds its own `ApiClient`; only an identity view shares one. The blue boxes are the product's construction surfaces.

---

## 10. Response and Request Validation

Validation lives in `createClient()`, so it is centralised rather than repeated in each domain client. Response validation is on by default; request validation is opt-in. The full guide, including schema conventions and how to extend a schema, is [RUNTIME-VALIDATION.md](RUNTIME-VALIDATION.md).

```mermaid
sequenceDiagram
    participant Consumer
    participant CreateClient as createClient()
    participant Handler as handleRequest
    participant ESI as ESI API
    participant ReqSchema as Request Zod Schema
    participant RespSchema as Response Zod Schema

    Consumer->>CreateClient: client.alliance.getAllianceById(id)

    alt validateRequest enabled + requestSchema defined
        CreateClient->>ReqSchema: safeParse(body)
        alt Invalid request body
            ReqSchema-->>Consumer: throw EsiValidationError(direction: 'request')
        end
    end

    CreateClient->>Handler: handleRequest(path, method, ...)
    Handler->>ESI: HTTP GET /alliances/{id}/
    ESI-->>Handler: JSON response
    Handler-->>CreateClient: { headers, body } (after response interceptors)

    alt validateResponse enabled (default)
        CreateClient->>RespSchema: safeParse(body)
        alt Valid response
            CreateClient-->>Consumer: result.data (typed)
        else Invalid response
            CreateClient-->>Consumer: throw EsiValidationError(direction: 'response')
        end
    else validateResponse disabled
        CreateClient-->>Consumer: raw body
    end
```

- **Loose objects.** Schemas use `z.looseObject()`, so fields ESI adds later survive `safeParse().data` (`DES-01`).
- **Typed returns.** `InferEndpointResult<D>` is `z.infer` of the response schema; cursor endpoints return `CursorResult<Element>`.
- **Drift.** `npm run schema:drift` compares the hand-written schemas with the live OpenAPI spec.

---

## 11. Pagination and Streaming

ESI pages data two ways, and the library exposes three styles on top. The full guide, with concurrency defaults and failure semantics, is [PAGINATION.md](PAGINATION.md).

| Style             | Entry point                                             | Path through the pipeline                                                                                |
| ----------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Eager offset      | Any paginated domain method                             | `executeRequest` reads `x-pages`, fetches the rest and returns one merged array                          |
| Streaming offset  | `stream*` methods, `BaseEsiClient.streamEndpoint()`     | `AsyncPaginationIterator.fetchPages()` yields one validated page at a time via `handleSinglePageRequest` |
| Concurrent offset | `fetchAll*` methods, `BaseEsiClient.fetchAllEndpoint()` | `fetchAllPages()` fetches page 1, then the rest in batches, via `handleSinglePageRequest`                |
| Cursor            | Endpoints with `cursorPagination`                       | `createClient` appends `before` / `after`; result is `CursorResult` with `cursors`                       |

`handleSinglePageRequest` applies retry, the circuit breaker, the rate limiter and request interceptors, but not the spec-TTL cache, deduplication, cache writes or response interceptors.

```mermaid
flowchart TB
    fa["for await (page of client.market.streamMarketOrders(id))"] --> se["BaseEsiClient.streamEndpoint()"]
    se --> fp["fetchPages()"]
    fp --> p1["Page 1 → read x-pages → yield"]
    p1 --> pn["Pages 2..N → yield"]
    p1 --> sp["handleSinglePageRequest"]
    pn --> sp
    sp --> retry["RetryStrategy → executeSingleFetch"]

    style fa fill:#e3f2fd,stroke:#1565c0
    style se fill:#fff3e0,stroke:#e65100
    style fp fill:#fce4ec,stroke:#c62828
    style sp fill:#eceff1,stroke:#37474f
```

---

## 12. Errors

```
Error
├── EsiError (statusCode, sanitised url, requestId)      .retryable ⇐ 420, 429, 502, 503, 504, or status 0 on this class
│   ├── TimeoutError (+ timeoutMs)                        status 0, retryable
│   ├── EsiNetworkError (+ cause)                         status 0, retryable
│   ├── EsiValidationError (+ validationError, direction) status 0, not retryable
│   ├── CircuitOpenError (endpoint, failures, retryAfterMs)  status 0, not retryable
│   └── EsiFaultError (+ code, cause)                     status 0, not retryable; ESIJS_ERROR wraps the unexpected
│       └── EsiConfigurationError | EsiParseError | EsiPaginationError | EsiTokenRefreshError
├── AuthError
│   ├── SsoError (+ statusCode, errorCode)                isRetryable() ⇐ 429, ≥ 500, or a timeout
│   ├── TokenRevokedError
│   ├── TokenDecodeError
│   ├── TokenVerificationError (+ reason)
│   └── CharacterNotFoundError
└── SdeError → SdeValidationError | SdeVersionMismatchError | SdeDatabaseError (deprecated, never thrown)
```

`.retryable` is a getter on `EsiError` (`src/core/util/error.ts`): `true` for status `0`, `420`, `429`, `502`, `503` and `504`, and overridden to `false` by `EsiValidationError`, `CircuitOpenError` and `EsiFaultError`, so among the status-`0` classes only `TimeoutError` and `EsiNetworkError` are retryable. `500` is not. `SsoError` has an `isRetryable()` method instead.

The auth subtree lives in `src/auth/errors.ts` and is exported from the root and `./errors`, with guards `isAuthError`, `isSsoError`, `isTokenRevoked`, `isTokenVerificationError` and `isCharacterNotFound`; `TokenDecodeError` has no guard. The SDE subtree (`src/sde/errors.ts`) is exported from `./sde` and `./sde/memory` only.

Configuration and plumbing faults (`NO_AUTH_TOKEN`, `CONFIGURATION_ERROR`, `JSON_PARSE_ERROR`, `PAGINATION_INCOMPLETE`, `TOKEN_REFRESH_FAILED`, `VALIDATION_ERROR`) are `EsiFaultError` subclasses carrying that `code`, so every failure the pipeline raises is an `EsiError` and safe mode keeps its class. Guards, safe mode and the full retryability rules are in [ERRORS.md](ERRORS.md).

---

## 13. Logging

Pipeline code logs through `logInfo` / `logWarn` / … in `src/core/logger/clientLog.ts`, which resolve the logger per call: the client's own logger, then the global logger from `setLogger()`, then the pino default at `ESI_LOG_LEVEL` (default `warn`), built on its first use and never at import (`ARCH-06`). `ARCH-09` requires all pipeline logging to take the per-client route; the rate limiter still logs with no client handle and so reaches the global logger. ROADMAP Phase 4 migrates the remaining call sites, moves URL sanitising to the logger boundary, and adds a lint that forbids the global logger import inside `src/core/requestPipeline`. The `Logger` port in `src/core/ports/` has the same six methods as `ILogger`. See [LOGGING.md](LOGGING.md).

---

## 14. Code Generation

Eight generated artefacts come from two generators (`ARCH-01`). `npm run generate:types` (`scripts/spec/generate-esi-types.ts`) fetches the ESI OpenAPI document at `COMPATIBILITY_DATE` (or `--latest`, `--compatibility-date=`, `--spec-file=`) and writes four:

| Artefact                                                | Consumed by                                                |
| ------------------------------------------------------- | ---------------------------------------------------------- |
| `src/types/generated/esi-spec.generated.ts`             | The `EsiSpec` type namespace and `spec-alignment.check.ts` |
| `src/core/endpoints/esi-cache-ttls.generated.ts`        | Spec-aware caching (`lookupSpecTtl`)                       |
| `src/core/endpoints/esi-rate-limit-groups.generated.ts` | `RateLimiter` group buckets                                |
| `src/core/endpoints/esi-scopes.generated.ts`            | `validate:auth-scopes`, scope lookups for consumers        |

`npm run spec:generate` (`scripts/spec/spec-generate.ts`, with `spec-scope-tree.ts`, `spec-zod.ts` and `spec-routes.ts`) never touches the network. It reads the vendored snapshot `tests/contract/snapshots/esi-openapi.snapshot.json`, with `scripts/spec/operation-overlay.json` and `scripts/spec/response-schema-overrides.json`, and writes the other four:

| Artefact                                             | Consumed by                                                                                                                                                                                         |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/endpoints/esi-operations.generated.ts`     | `fromOperation` in every `*Endpoints.ts`: the route table the custom clients' definitions take method, path and token requirement from; `endpointOperationParity.test.ts`                           |
| `src/schemas/generated/responseSchemas.generated.ts` | Tree-shakable `<operationId>Schema` baselines (each a pure `z.lazy`) that an endpoint map may import explicitly; none does yet. `baselineSchemas.test.ts` runs them beside the hand-written schemas |
| `src/generated/operations.generated.ts`              | `src/client/` (`esi.public` and `esi.as(identity)`, [§1a](#1a-ports-adapters-and-the-layer-rule)) and the `PipelineTransport` tests                                                                 |
| `src/adapters/responseSchemas.generated.ts`          | `PipelineTransport`, when `createEsi` is given `validateResponse: true`; `responseSchemas.recorded.test.ts`                                                                                         |

The snapshot changes in one place: `spec-refresh.yml`, run by a push to a `spec-refresh/**` branch or by manual dispatch, re-vendors the document at `COMPATIBILITY_DATE`, runs `spec:generate` and `spec:coverage`, runs `generate:types` against the new snapshot, re-records the public payload fixtures, and commits the result for review.

```mermaid
flowchart TB
    spec["ESI OpenAPI spec"] --> gen["generate:types"]
    gen --> types["esi-spec.generated.ts"]
    gen --> meta["esi-cache-ttls, esi-rate-limit-groups,<br/>esi-scopes .generated.ts"]
    meta --> pipe["Pipeline: spec TTLs, rate-limit buckets"]

    snap["Vendored snapshot<br/>(spec-refresh.yml)"] --> specgen["spec:generate"]
    specgen --> routes["core/endpoints/<br/>esi-operations.generated.ts"]
    specgen --> base["schemas/generated/<br/>responseSchemas.generated.ts"]
    specgen --> ops["generated/<br/>operations.generated.ts"]
    specgen --> zod["adapters/<br/>responseSchemas.generated.ts"]

    routes -- "fromOperation" --> maps["*Endpoints.ts<br/>(custom clients)"]
    base -. "explicit import" .-> maps
    ops --> client["src/client scope trees"]
    zod -- "validateResponse: true" --> pt["PipelineTransport"]
    specgen --> check["spec:generate:check, spec:coverage"]

    types --> align["spec-alignment type assertions"]
    spec --> drift["schema:drift vs hand-written Zod"]

    style spec fill:#f5f5f5,stroke:#999
    style gen fill:#e3f2fd,stroke:#1565c0
    style snap fill:#f5f5f5,stroke:#999
    style specgen fill:#e3f2fd,stroke:#1565c0
    style maps fill:#e3f2fd,stroke:#1565c0,stroke-width:2px
```

| Check                         | Mechanism                                                                                                                                                             | What it catches                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Generated freshness           | `git diff --exit-code` on `src/types/generated/` and every `src/core/endpoints/esi-*.generated.ts` after `generate:types`, in `ci.yml`, `release.yml` and the nightly | Stale generated types, TTLs, rate-limit groups or scopes after an ESI spec change |
| Generated operations          | `spec:generate:check` and `spec:coverage` in `ci.yml` `lint-and-build`; `spec:generate:check` in `release.yml`                                                        | An edited or stale `spec:generate` output, or an operation missing from it        |
| Auth / scope cross-validation | `scripts/spec/validate-auth-scopes.ts`                                                                                                                                | `requiresAuth` disagreeing with the scope map in either direction (`DES-04`)      |
| Spec-alignment assertions     | `AssertTrue<HasAllSpecKeys<SpecType, ZodType>>` at compile time                                                                                                       | A hand-written schema missing a field the spec defines                            |
| Schema drift                  | `npm run schema:drift`                                                                                                                                                | Hand-written schemas diverging from the spec's field names and types              |

Generated files are never edited by hand (`DES-03`). Where each check runs in CI is in [QUALITY-GATES.md](QUALITY-GATES.md); supply-chain controls such as SHA-pinned actions and npm provenance are in [SECURITY.md](SECURITY.md); the test tiers are in [TESTING.md](TESTING.md).
