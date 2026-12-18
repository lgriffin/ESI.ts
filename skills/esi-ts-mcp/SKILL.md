---
name: esi-ts-mcp
description: >
  Answers EVE Online questions with the ESI.ts MCP server (esi_* tools):
  market prices and order books, routes, characters, corporations, killmails,
  and the signed-in pilot's wallet, skills, assets, orders and industry jobs.
  Use whenever the user asks about EVE Online data and esi_* tools are
  available.
---

# EVE Online through the ESI.ts MCP server

The `esi_*` tools read EVE Online's official API (ESI) through ESI.ts. Every
answer is live game data, cached for as long as ESI says it stays fresh.
This skill says how to combine the tools into answers. The tool descriptions
say what each argument means.

## Always

1. **Names first.** Almost every tool takes IDs. When the user gives a name
   ("Jita", "Tritanium", "Goonswarm Federation"), call `esi_resolve_names`
   once with every name in the question, then use the IDs it returns.
   Matching is exact (case-insensitive) and one name can match several
   kinds ("Tritanium" is an item and also a pilot's name), so take the ID
   from the category the question is about. If a name is missing from the
   answer, ask the user for the exact spelling rather than guessing an ID.
2. **IDs back to names.** When a result holds IDs the user will read
   (`type_id`, `location_id`, `system_id`, `character_id`), turn them into
   names with one `esi_resolve_ids` call before you answer.
3. **Read one page.** List tools answer with a named list (`orders`,
   `assets`, `entries`, `jobs` and so on) and a `page` of
   `{ total, offset, returned, nextOffset }`; no `nextOffset` means the list
   is complete. Call again with
   `offset: nextOffset` only when the question needs more than the first page.
   Narrow with the filter arguments (`typeIds`, `typeId`, `locationId`, `days`)
   before paging.
4. **Errors say whether to retry.** A failed call returns text such as
   `esi error (HTTP 404): …` and either "Trying again later may succeed." or
   "Trying again with the same arguments will fail the same way." Do not
   repeat a call that will fail the same way; fix the arguments or tell the
   user. If several calls fail, check `esi_server_status`: Tranquility has a
   daily downtime at 11:00 UTC.

## Places worth knowing

| Name                        | Kind         | ID       |
| --------------------------- | ------------ | -------- |
| The Forge (holds Jita)      | region       | 10000002 |
| Jita                        | solar system | 30000142 |
| Domain (holds Amarr)        | region       | 10000043 |
| Sinq Laison (holds Dodixie) | region       | 10000032 |
| Metropolis (holds Hek)      | region       | 10000042 |
| Heimatar (holds Rens)       | region       | 10000030 |
| Tritanium                   | item type    | 34       |
| PLEX                        | item type    | 44992    |

Market orders are per **region**, not per system: "the Jita price" means
orders in The Forge, and an order's `system_id` or `location_id` says where
it sits. Resolve anything not in this table with `esi_resolve_names`.

## Recipes

**"What does X cost in Jita?"** `esi_resolve_names` for the item, then
`esi_market_orders` with `regionId: 10000002`, the `typeId` and `side`. The
answer's `summary` holds `bestSell` (cheapest sell order: what a buyer pays
now) and `bestBuy` (highest buy order: what a seller gets now). For an
average over time, add `esi_market_history` with `days`. `esi_market_prices`
gives CCP's universe-wide adjusted and average price, which is not a Jita
price.

**"Where is it cheapest?"** Run `esi_market_orders` once per trade-hub region
above and compare `bestSell`.

**"How do I get from A to B safely?"** Resolve both systems, then
`esi_plan_route` with `preference: "Safer"`. Add `avoidSystemIds` for systems
the user names. For danger along the way, `esi_solar_system` with
`includeActivity: true` adds recent jumps and kills.

**"What is this item?"** `esi_resolve_names`, then `esi_type_info` for its
description, group, volume and attributes.

**"Who is this pilot?"** `esi_resolve_names`, `esi_character_info`, then
`esi_corporation_info` and `esi_alliance_info` with the IDs it returns.

**"What happened in this kill?"** `esi_killmail` needs the killmail ID and its
40-character hash (both are in a zKillboard or in-game link). Then resolve
the victim's and attackers' IDs to names.

## The signed-in pilot

These tools appear only when the server was started with a character's token.
If they are missing, the server is public only: say so and offer the public
tools.

| Question                                | Tool                   | Scope the token needs                                                                            |
| --------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------ |
| Who am I, where am I, what am I flying? | `esi_my_character`     | `esi-location.read_location.v1`, `esi-location.read_ship_type.v1`, `esi-location.read_online.v1` |
| How much ISK do I have?                 | `esi_wallet_balance`   | `esi-wallet.read_character_wallet.v1`                                                            |
| Where did my ISK go?                    | `esi_wallet_journal`   | `esi-wallet.read_character_wallet.v1`                                                            |
| What can I fly? What is training?       | `esi_skills`           | `esi-skills.read_skills.v1`, `esi-skills.read_skillqueue.v1`                                     |
| Where are my things?                    | `esi_assets`           | `esi-assets.read_assets.v1`                                                                      |
| How are my orders doing?                | `esi_my_market_orders` | `esi-markets.read_character_orders.v1`                                                           |
| When do my jobs finish?                 | `esi_industry_jobs`    | `esi-industry.read_character_jobs.v1`                                                            |
| What have I killed or lost?             | `esi_my_killmails`     | `esi-killmails.read_killmails.v1`                                                                |

`esi_wallet_balance`, `esi_wallet_journal`, `esi_assets`,
`esi_my_market_orders` and `esi_industry_jobs` take `owner: "corporation"`
for the pilot's corporation. That needs the corporation scope
(`esi-wallet.read_corporation_wallets.v1`, `esi-assets.read_corporation_assets.v1`,
`esi-markets.read_corporation_orders.v1`, `esi-industry.read_corporation_jobs.v1`)
and an in-game role such as Accountant or Director. An HTTP 403 means the
token or the role is missing, not that the data is empty.

`esi_my_character` returns what it could read and lists the rest under
`unavailable`; tell the user which part is missing and why.

`esi_assets` lists items by `type_id` and `location_id`: filter with `typeId`
or `locationId` first, then resolve the IDs you show. A `location_id` above
1,000,000,000,000 is a player structure, which `esi_resolve_ids` cannot name.

## Actions in the game client

`esi_set_waypoint` and `esi_open_market_window` change what the pilot sees in
a running game client. They appear only when the server was started with
writes allowed, and need `esi-ui.write_waypoint.v1` or `esi-ui.open_window.v1`.
Say what you are about to do before calling them, and call them only when the
user asked for that action. `clearOtherWaypoints: true` wipes the pilot's
current route: ask first.

## Questions no task tool answers

Faction warfare, sovereignty, incursions, wars, loyalty stores, planets,
contracts and the rest of ESI are reachable in two steps:

1. `esi_find_endpoint` with a few words (`query: "loyalty offers"`). Each
   match names its `client`, `endpoint`, the `arguments` it takes in order,
   and whether it needs the signed-in character (`requiresAuth`, `scopes`).
2. `esi_call_endpoint` with that `client`, `endpoint` and the `arguments` by
   name, for example `{ "corporationId": 1000035 }`. `characterId` defaults
   to the signed-in pilot. Unknown or missing arguments are refused with the
   list the endpoint takes: fix them rather than retrying.

Prefer a task tool when one fits: it sorts, filters and summarises, where
these return ESI's answer as it is.

## What this server does not do

It does not trade, move items, send mail or change anything but the client
window and waypoints; `esi_find_endpoint` lists read endpoints only. It cannot
read another pilot's private data. For data the tools do not cover, say so;
do not invent IDs, prices or results.
