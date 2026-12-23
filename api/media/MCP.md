# MCP server and agent skill

**Implements:** `ARCH-15` · `ARCH-05` · `SEC-02`. See [CHARTER.md](CHARTER.md) Part 2 and Part 6.

`@lgriffin/esi.ts/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server over the custom clients. An AI agent (Claude Code, Claude Desktop or any MCP host) starts it as a local process and gets tools for EVE Online questions: market prices and order books, routes, characters, corporations, killmails and, with a signed-in character, the pilot's wallet, skills, assets, orders and industry jobs. The package also ships an agent skill that teaches an agent how to combine those tools.

The server is an application of the library, not part of it. It calls the same domain clients your code calls, through the same pipeline: one cache, one rate limiter, one circuit breaker, the compatibility date, response validation and token redaction all apply to every tool call.

---

## 1. Running it

The server needs the MCP SDK, an optional peer of the package:

```bash
npm install @lgriffin/esi.ts @modelcontextprotocol/sdk
```

The `esi-mcp` command runs the server over stdio. The only required setting is a User-Agent that names your application and a contact, as CCP asks.

**Claude Code:**

```bash
claude mcp add esi-ts \
  -e ESI_MCP_USER_AGENT="my-agent/1.0 (me@example.com)" \
  -- npx -y -p @lgriffin/esi.ts -p @modelcontextprotocol/sdk esi-mcp
```

**Claude Desktop** (`claude_desktop_config.json`), or any host that takes the same shape:

```json
{
  "mcpServers": {
    "esi-ts": {
      "command": "npx",
      "args": [
        "-y",
        "-p",
        "@lgriffin/esi.ts",
        "-p",
        "@modelcontextprotocol/sdk",
        "esi-mcp"
      ],
      "env": { "ESI_MCP_USER_AGENT": "my-agent/1.0 (me@example.com)" }
    }
  }
}
```

Without a token the server offers the public tools only. A configuration mistake stops the command with one line on stderr naming the variable, and exit code 1.

### Settings

Hosts pass settings to a local server as environment variables, so these are the command's whole configuration (`environmentOptions` in `src/mcp/environment.ts`).

| Variable                | Meaning                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `ESI_MCP_USER_AGENT`    | Required. Your application and a contact                                                          |
| `ESI_ACCESS_TOKEN`      | An EVE SSO access token: sign in as its character. Alone, it is used until it expires             |
| `ESI_REFRESH_TOKEN`     | With `ESI_ACCESS_TOKEN` and `ESI_SSO_CLIENT_ID`, keeps the access token fresh                     |
| `ESI_SSO_CLIENT_ID`     | The SSO application the tokens were issued to. Needed whenever a token is refreshed               |
| `ESI_SSO_CLIENT_SECRET` | Its secret, for a confidential application                                                        |
| `ESI_MCP_TOKEN_FILE`    | Keep refreshed tokens in this file (`FileTokenStorage` with its cross-process lock)               |
| `ESI_MCP_CHARACTER_ID`  | With a token file: sign in as this stored character                                               |
| `ESI_MCP_ALLOW_WRITES`  | `true` adds the two tools that act in the game client. Default `false`                            |
| `ESI_MCP_MAX_ITEMS`     | The most list items one result holds, 1 to 500. Default 50                                        |
| `ESI_MCP_LOG_LEVEL`     | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`, written to stderr. Default `warn` |

`npm run token:create` writes `ESI_ACCESS_TOKEN`, `ESI_REFRESH_TOKEN` and `ESI_SSO_CLIENT_ID` to a git-ignored `.env` ([AUTHENTICATION.md](AUTHENTICATION.md)). For a long-running agent, prefer a token file: the access token in an environment variable cannot be replaced, the file can.

### In your own program

`createEsiMcpServer` builds the same server over a client you configure, for any transport the SDK offers.

```ts
import { EsiClient } from '@lgriffin/esi.ts';
import { createEsiMcpServer } from '@lgriffin/esi.ts/mcp';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const client = new EsiClient({ userAgent: 'my-agent/1.0 (me@example.com)' });
const server = createEsiMcpServer({ client });
await server.connect(new StdioServerTransport());
```

To sign a character in, pass an identity. Any identity with a `characterId` works: `tokens.identity(characterId)` from `EsiTokenManager`, `identityFromToken(accessToken)`, or `identityFromProvider(provider, { characterId })`.

```ts
import { EsiClient, EsiTokenManager } from '@lgriffin/esi.ts';
import { createEsiMcpServer } from '@lgriffin/esi.ts/mcp';

const client = new EsiClient({ userAgent: 'my-agent/1.0 (me@example.com)' });
const tokens = new EsiTokenManager({ clientId: 'your-sso-client-id' });

const pilotServer = createEsiMcpServer({
  client,
  identity: tokens.identity(characterId),
  maxItems: 100,
});
```

The server it returns is the SDK's `McpServer`, typed as the small `EsiMcpServer` interface (`connect`, `close`, `isConnected`) so that `./mcp`'s declarations load none of the SDK's; cast it to `McpServer` to register tools of your own beside these.

`createEsiMcpServer` throws `EsiConfigurationError` when `maxItems` is outside 1 to 500, the identity has no `characterId`, or `allowWrites` is on without an identity. `selectEsiMcpTools` returns the tools a configuration registers, and `allEsiMcpTools` every tool, for hosts that list or document them.

---

## 2. Tools

Every tool name starts with `esi_`. Arguments use the names players and ESI's documentation use (`typeId`, `regionId`, `systemId`), each with a description the agent reads.

| Tool                     | Needs     | Answers                                                                                                           |
| ------------------------ | --------- | ----------------------------------------------------------------------------------------------------------------- |
| `esi_server_status`      | nothing   | Whether Tranquility is up, players online                                                                         |
| `esi_resolve_names`      | nothing   | Exact names to IDs, by category                                                                                   |
| `esi_resolve_ids`        | nothing   | IDs to names and categories                                                                                       |
| `esi_type_info`          | nothing   | An item type: description, group, volume, attributes                                                              |
| `esi_solar_system`       | nothing   | A solar system, with recent jumps and kills on request                                                            |
| `esi_market_prices`      | nothing   | CCP's universe-wide adjusted and average prices                                                                   |
| `esi_market_orders`      | nothing   | One item's order book in one region, best price first, with best buy and sell                                     |
| `esi_market_history`     | nothing   | Daily volume and prices, newest first                                                                             |
| `esi_plan_route`         | nothing   | The jumps between two systems: shorter, safer or less secure, avoiding named systems                              |
| `esi_character_info`     | nothing   | A character's public information                                                                                  |
| `esi_corporation_info`   | nothing   | A corporation's public information                                                                                |
| `esi_alliance_info`      | nothing   | An alliance's public information                                                                                  |
| `esi_killmail`           | nothing   | One killmail, from its ID and hash                                                                                |
| `esi_find_endpoint`      | nothing   | Searches every read (GET) endpoint the custom clients wrap, with each one's arguments and scopes                  |
| `esi_call_endpoint`      | nothing   | Calls one of those endpoints by client and endpoint name with named arguments; as the pilot when it needs a token |
| `esi_my_character`       | character | Who and where the pilot is, their ship, whether online; unreadable sections listed apart                          |
| `esi_wallet_balance`     | character | ISK, the pilot's or their corporation's                                                                           |
| `esi_wallet_journal`     | character | Wallet entries, newest first                                                                                      |
| `esi_skills`             | character | Trained skills, highest level first, total SP, and the queue                                                      |
| `esi_assets`             | character | Assets, filtered by type or location                                                                              |
| `esi_my_market_orders`   | character | Open market orders                                                                                                |
| `esi_industry_jobs`      | character | Industry jobs                                                                                                     |
| `esi_my_killmails`       | character | Recent kills and losses                                                                                           |
| `esi_set_waypoint`       | write     | Sets an autopilot waypoint in the running game client                                                             |
| `esi_open_market_window` | write     | Opens an item's market window in the running game client                                                          |

"character" tools are registered only with an identity; "write" tools only with an identity and `allowWrites`. Every tool carries MCP annotations: the read tools are `readOnlyHint` and `idempotentHint`, the write tools are neither, and none is destructive.

### Results

A tool answers with JSON, as text and as `structuredContent`. A list arrives one page at a time, under a name that says what it holds (`orders`, `assets`, `entries`), with `page: { total, offset, returned, nextOffset }`; no `nextOffset` means the list is complete. The agent asks for the next page with `offset: nextOffset`; a `limit` above `maxItems` is held to it, so one tool call cannot flood the agent's context.

A failure is a tool result with `isError`, not a protocol error, so the agent can read it and recover. The text names the kind (`esi`, `circuit-open`, `validation`, `configuration`, `auth`, `internal`), the HTTP status when there is one, the message, and whether trying again later may succeed, from the library's own `isRetryable`. Invalid arguments never reach ESI: the SDK rejects them against the tool's schema before the tool runs.

---

## 3. The agent skill

The package ships `skills/esi-ts-mcp/SKILL.md`, an Agent Skill for agents that use the server. Where the tool descriptions say what each tool does, the skill says how to answer a question with them: resolve names first, read IDs back to names, read one page at a time, when to stop retrying, the trade-hub region IDs, recipes for prices, routes and killmails, and which SSO scope each pilot tool needs.

For Claude Code, copy it into your project or user skills:

```bash
mkdir -p .claude/skills
cp -r node_modules/@lgriffin/esi.ts/skills/esi-ts-mcp .claude/skills/
```

`tests/tdd/mcp/skill.test.ts` keeps the skill honest: it fails when a tool exists that the skill does not name, the skill names a tool, argument or scope that does not exist, or its frontmatter is incomplete.

---

## Architecture

```mermaid
flowchart LR
    host["MCP host<br/>(agent)"] -- "stdio" --> server
    subgraph mcp ["src/mcp (./mcp)"]
        server["createEsiMcpServer"]
        tools["tool definitions<br/>public, character, write"]
        server --> tools
    end
    tools -- "public tools" --> client["EsiClient<br/>(custom clients)"]
    tools -- "character and write tools" --> view["client.as(identity)"]
    view --> client
    client --> pipeline["request pipeline"] --> esi["ESI"]

    style mcp fill:#e0f2f1,stroke:#00695c
    style client fill:#e3f2fd,stroke:#1565c0,stroke-width:2px
```

The design follows the charter's first posture: the custom clients are the product, and the server is one more consumer of them.

- **A consumer of the entry points (ARCH-15).** `src/mcp` imports `src/index.ts`, `src/errors.ts`, its own files, `zod`, the MCP SDK and Node built-ins, nothing else; nothing in the library imports `src/mcp`. `npm run lint:layers` enforces both directions (`config/eslint/layers.rules.cjs`, cases in `tests/tdd/layers/layers-lint.test.ts`). A tool can only do what a user of the package can do, and a library change that breaks a tool breaks it the way it would break a consumer.
- **Every read endpoint, still through the custom clients.** `esi_find_endpoint` searches what each domain client's `describeEndpoints()` reports, and `esi_call_endpoint` calls the endpoint by name through that client's `withMetadata()` methods (fetching every page when ESI reports more than one), so the long tail of ESI is reachable without a generated layer beside the clients and without a second pipeline. Only GET endpoints are listed or called.
- **Tools on custom clients.** Each tool is a `defineTool` record: name, title, description, access, a Zod input shape and a `run(input, context)` that calls one or two domain client methods and shapes the answer for an agent (sorted, filtered, summarised, paged). Adding a tool is adding a record to `src/mcp/tools/`; the server, annotations, error handling and paging are shared.
- **One identity, scoped per call.** The character and write tools run on `client.as(identity)`, the identity view. The pipeline attaches the token only where an endpoint declares scopes, so a public tool never carries it, even on a signed-in server.
- **Configuration at the edge.** `environmentOptions` turns environment variables into `EsiMcpServerOptions`; `runEsiMcpServer` (the `esi-mcp` command, `bin/esi-mcp.cjs`) adds stdio, signals and a fatal-error line. `createEsiMcpServer` itself reads no environment, so programs and tests build it from options.
- **Optional peer.** `@modelcontextprotocol/sdk` is an optional peer, like `js-yaml` and `adm-zip` for `./sde`. No other entry point loads it, and importing `./mcp` builds no server (`tests/tdd/core/importSideEffects.test.ts`).

---

## 4. Security

The server inherits the library's controls ([SECURITY-MODEL.md](SECURITY-MODEL.md)) and adds these:

- **Read-only by default.** The two write tools exist only with `allowWrites` and an identity. They change only the game client's waypoints and windows; no tool trades, moves items or sends mail.
- **No token in a result or a log (SEC-02).** Every error message is passed through `redactTokens` (bearer values, JWTs, long base64 runs) before it reaches the agent or stderr. The pipeline already redacts URLs and headers.
- **No token on public calls.** Character tools use the identity view; the pipeline attaches the token only to calls whose endpoint declares scopes.
- **Bounded results.** `maxItems` (at most 500) caps every list, so a large asset list cannot exhaust an agent's context.
- **stdout is the protocol.** Logs and fatal errors go to stderr only.

An agent acting on a pilot's token can read whatever the token's scopes allow. Grant the server a token with only the scopes the skill's table lists for the tools you want.

---

## 5. Testing

| Tier                                                 | What it proves                                                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tests/bdd/features/mcp/0001-mcp-server.feature`     | The EARS requirements, each verified by scenarios that drive a real MCP client over an in-memory transport through the real pipeline, mocked only at `fetch` |
| `tests/tdd/mcp/tools.test.ts`, `catalogue.test.ts`   | Every tool's own logic: which client method it calls with which arguments, and how it shapes the answer                                                      |
| `tests/tdd/mcp/environment.test.ts`, `stdio.test.ts` | Every setting, every sign-in path, the stderr logger and the command's fatal path                                                                            |
| `tests/tdd/mcp/paging.test.ts`, `results.test.ts`    | Paging arithmetic, error kinds and retryability, token redaction                                                                                             |
| `tests/tdd/mcp/skill.test.ts`                        | The skill names every tool and only real tools, arguments and scopes                                                                                         |
| `tests/tdd/layers/layers-lint.test.ts`               | The ARCH-15 boundary                                                                                                                                         |
| `npm run test:consumer`                              | `./mcp` loads and builds a server from the packed tarball, under CommonJS, ES modules and bundler resolution                                                 |

Run the MCP tests alone with `npx jest --config config/jest/unit.config.cjs tests/tdd/mcp tests/bdd/specs/mcp`.

### Adding a tool

1. Write the requirement first: a `Rule:` in `0001-mcp-server.feature` when the tool brings a new behaviour of the server, or a case in `tools.test.ts` when it is one more call shaped the usual way ([tests/bdd/GUIDE.md](../tests/bdd/GUIDE.md)).
2. Add a `defineTool` record to the file for its access level in `src/mcp/tools/`, calling the custom clients. If the domain client lacks what the tool needs, add it to the client first: the tool must not reach past the entry points.
3. Name the tool in `skills/esi-ts-mcp/SKILL.md`, with the scope it needs; `skill.test.ts` fails until you do.
4. Add a row to the table in section 2.
