@ARCH-15
Feature: The MCP Server
  `@lgriffin/esi.ts/mcp` is a Model Context Protocol server for AI agents,
  built by hand over the custom clients. Each tool wraps one or two domain
  client calls, names and types every argument, and answers with a JSON
  object an agent can reason over. The server decides at construction which
  tools it offers: public tools always, the signed-in character's tools when
  it has an identity, and the tools that act on the game client only when
  writes are allowed as well.

  The scenarios drive the server through a real MCP client over the SDK's
  in-memory transport, and mock ESI at the HTTP seam, so each one runs the
  protocol, the tool, the custom client and the request pipeline.

  # ── Tool catalogue ──────────────────────────────────────────────────

  Rule: The MCP server shall list every public tool with a title, a description, and an input schema that names and types each of its arguments.
    An agent chooses a tool by its description and fills its arguments from
    the schema. An argument without a name and a type is one the agent has
    to guess, which is the failure a generic list-or-load tool invites.

    Scenario: A server without an identity lists the fifteen public tools
      Given an MCP server with no identity
      When the agent lists the MCP tools
      Then the MCP tool list shall be exactly the public tools

    Scenario: The market orders tool types its region, type and side
      Given an MCP server with no identity
      When the agent lists the MCP tools
      Then the "esi_market_orders" tool shall require integer arguments regionId and typeId
      And every listed MCP tool shall have a title and a description

  @TEST-11
  Rule: If the MCP server has no identity, then the MCP server shall not list a character or write tool.
    A tool the server cannot run is one the agent will call and fail. With
    no character to act for, the character and write tools are left out of
    the list rather than listed and refused.

    Scenario: A public server offers no tool that needs a token
      Given an MCP server with no identity
      When the agent lists the MCP tools
      Then no character or write MCP tool shall be listed

  Rule: Where the MCP server has an identity, the MCP server shall list the character tools marked read-only beside the public tools.
    The character tools read the signed-in character's wallet, skills,
    assets, orders, jobs and killmails. They change nothing, and say so in
    their annotations, so an MCP client can run them without asking.

    Scenario: A signed-in server adds the eight character tools
      Given an MCP server signed in as the pilot
      When the agent lists the MCP tools
      Then the MCP tool list shall be the public and character tools
      And every listed MCP tool shall be marked read-only

  @TEST-11
  Rule: If the MCP server has an identity and writes are not allowed, then the MCP server shall not list a write tool.
    Writes are opt-in because they act on the player's running game client.
    An identity alone grants reads.

    Scenario: A signed-in server without allowWrites offers no write tool
      Given an MCP server signed in as the pilot
      When the agent lists the MCP tools
      Then no write MCP tool shall be listed

  Rule: Where writes are allowed for an MCP server with an identity, the MCP server shall list the write tools marked as not read-only.
    The annotation is what lets an MCP client ask the user before a tool
    that changes something runs.

    Scenario: A server allowed to write lists the waypoint and window tools
      Given an MCP server signed in as the pilot that may write
      When the agent lists the MCP tools
      Then the write MCP tools shall be listed and marked as not read-only

  # ── Construction ────────────────────────────────────────────────────

  Rule: If the MCP server is built with an out-of-range maxItems, an identity without a character ID, or allowWrites without an identity, then createEsiMcpServer shall throw an EsiConfigurationError naming the problem.
    Each of these would build a server that fails later, on an agent's
    call, with nothing to point back at the configuration. Failing at
    construction puts the error where the mistake is.

    Scenario Outline: A misconfigured server is refused at construction
      When an MCP server is built with <problem>
      Then building the MCP server shall fail with a configuration error mentioning "<words>"

      Examples:
        | problem                             | words          |
        | maxItems 0                          | maxItems       |
        | maxItems 501                        | maxItems       |
        | an identity without a character ID  | characterId    |
        | allowWrites and no identity         | allowWrites    |

  # ── Answers ─────────────────────────────────────────────────────────

  Rule: When the market orders tool is called for one type in one region, the MCP server shall ask ESI for that type and side only and answer with the orders best price first and the best buy and sell prices.
    "What does Tritanium sell for in Jita" is the commonest market question.
    ESI filters the order book by type and side itself; the tool sorts sells
    cheapest first and buys dearest first, and summarises the best of each.

    Scenario: Tritanium orders in The Forge come back best price first
      Given an MCP server with no identity
      And Tritanium has three sell orders and two buy orders in The Forge
      When the agent calls "esi_market_orders" for Tritanium in The Forge
      Then ESI shall have been asked for type_id 34 and order_type "all" in The Forge
      And the MCP result shall summarise a best sell of 4.1 and a best buy of 3.9
      And the MCP result orders shall be priced 4.1, 4.2, 4.5, 3.9, 3.8

  Rule: When a list tool's answer holds more items than its limit argument or the server's maxItems, the MCP server shall return a page no longer than the smaller of the two, with the total and the offset of the next page.
    An MCP result lands in the agent's context window whole, and ESI lists
    run to thousands of entries. Paging keeps one answer small and tells the
    agent how to read on.

    Scenario: Five prices on a server capped at two return the first two
      Given an MCP server with no identity and at most 2 items per result
      And ESI lists 5 market prices
      When the agent calls "esi_market_prices" with no arguments
      Then the MCP result shall hold 2 prices of 5 with the next page at offset 2

    Scenario: A limit below the cap returns that many
      Given an MCP server with no identity and at most 50 items per result
      And ESI lists 5 market prices
      When the agent calls "esi_market_prices" with limit 3
      Then the MCP result shall hold 3 prices of 5 with the next page at offset 3

    Scenario: A limit above the cap is held to the cap
      Given an MCP server with no identity and at most 2 items per result
      And ESI lists 5 market prices
      When the agent calls "esi_market_prices" with limit 10
      Then the MCP result shall hold 2 prices of 5 with the next page at offset 2

    Scenario: The last page carries no next offset
      Given an MCP server with no identity and at most 2 items per result
      And ESI lists 5 market prices
      When the agent calls "esi_market_prices" with offset 4
      Then the MCP result shall hold 1 prices of 5 and no next page

  Rule: When a character tool is called, the MCP server shall send the identity's access token as a bearer token on a request for the identity's own character.
    The character tools go through `client.as(identity)`, so the token
    comes from the identity at the moment of the call, and the character
    is the identity's, never one an agent names.

    Scenario: The wallet balance is read for the signed-in character with its token
      Given an MCP server signed in as the pilot
      And the pilot has 1500000.5 ISK
      When the agent calls "esi_wallet_balance" with no arguments
      Then the last ESI request shall carry the pilot's bearer token for the pilot's wallet
      And the MCP result shall report a balance of 1500000.5

  Rule: When a character tool is called for the corporation, the MCP server shall read the corporation the signed-in character belongs to.
    A corporation tool needs the corporation's ID, which the agent should
    not have to know: the server looks it up from the character's public
    information.

    Scenario: Corporation wallet divisions are read for the pilot's corporation
      Given an MCP server signed in as the pilot
      And the pilot belongs to its corporation with two wallet divisions
      When the agent calls "esi_wallet_balance" for the corporation
      Then the MCP result shall list 2 wallet divisions for the pilot's corporation

  @TEST-11
  Rule: If a public tool is called on an MCP server with an identity, then the MCP server shall not send an Authorization header.
    Public tools run on the application's own client, not the identity's
    view, so a public lookup is never attributed to the character.

    Scenario: Server status on a signed-in server is sent without a token
      Given an MCP server signed in as the pilot
      And ESI reports the server online
      When the agent calls "esi_server_status" with no arguments
      Then the last ESI request shall carry no Authorization header

  Rule: When a section of the signed-in character's status is refused by ESI, the MCP server shall answer with the other sections and list the refused section as unavailable.
    A token rarely carries every scope. Answering with what the token can
    read, and naming what it cannot, beats failing the whole call.

    Scenario: A token without the location scope still reports the ship
      Given an MCP server signed in as the pilot
      And ESI refuses the pilot's location but reports the rest
      When the agent calls "esi_my_character" with no arguments
      Then the MCP result shall report the pilot's ship and list location as unavailable

  # ── Failures ────────────────────────────────────────────────────────

  Rule: If ESI answers a tool's request with an error status, then the MCP server shall answer with an error result naming the HTTP status and whether trying again can succeed.
    The agent reads the result, not an exception. A 404 means the arguments
    are wrong and retrying is pointless; a 503 that outlasted the client's
    own retries may clear later.

    Scenario: An unknown type is a 404 that a retry cannot fix
      Given an MCP server with no identity
      And ESI does not know type 999999999
      When the agent calls "esi_type_info" for type 999999999
      Then the MCP result shall be an error of kind "esi" with status 404 that is not retryable

    Scenario: An outage that outlasts the retries is a retryable 503
      Given an MCP server with no identity
      And ESI answers every server status request with 503
      When the agent calls "esi_server_status" with no arguments
      Then the MCP result shall be an error of kind "esi" with status 503 that is retryable

  @TEST-11 @SEC-02
  Rule: If an error ESI returns quotes the signed-in character's access token, then the MCP server shall not include the token in the tool result.
    Error text reaches the agent's context, and from there logs and
    transcripts. The library already redacts URLs; the server also removes
    anything token-shaped from the message.

    Scenario: A 400 echoing the bearer token is redacted
      Given an MCP server signed in as the pilot
      And ESI answers the pilot's skills request with a 400 quoting the token
      When the agent calls "esi_skills" with no arguments
      Then the MCP result shall not contain the pilot's access token

  Rule: If a tool is called with an argument its input schema refuses, then the MCP server shall answer with an error result without sending a request to ESI.
    Validation runs before the tool, so an agent's malformed call costs no
    request against the error budget.

    Scenario: A negative type ID is refused before any request
      Given an MCP server with no identity
      When the agent calls "esi_type_info" for type -1
      Then the MCP result shall be an error mentioning "typeId"
      And no request shall have been sent

  # ── Every read endpoint by name ─────────────────────────────────────

  Rule: When the agent searches with esi_find_endpoint, the MCP server shall list the GET endpoints of the custom clients whose client, endpoint and path names hold every word of the query.
    The task tools cover the common questions. For the rest, the agent finds
    an endpoint in the clients' own catalogue and calls it by name. Only GET
    endpoints are listed, so the search cannot lead the agent to a change.

    Scenario: Searching for market history finds the history endpoint and its arguments
      Given an MCP server with no identity
      When the agent searches the endpoints for "market history"
      Then the MCP result shall list the market client's getMarketHistory endpoint taking regionId and typeId

    Scenario: Searching for an endpoint that changes the game finds nothing
      Given an MCP server with no identity
      When the agent searches the endpoints for "waypoint"
      Then the MCP result shall list no endpoint

  Rule: When the agent calls esi_call_endpoint with a client and endpoint name, the MCP server shall call that endpoint through the custom client, with the named arguments as its path and query parameters, and return the answer one page at a time.

    Scenario: The agent reads Tritanium's history in The Forge by endpoint name
      Given an MCP server with no identity and at most 2 items per result
      And Tritanium has three days of history in The Forge
      When the agent calls the market client's getMarketHistory endpoint for Tritanium in The Forge
      Then ESI shall have been asked for the history of type_id 34 in The Forge
      And the MCP result shall hold 2 history days of 3 with the next page at offset 2

  @TEST-11
  Rule: If esi_call_endpoint is given an argument the endpoint does not take, then the MCP server shall return a configuration error naming the endpoint's arguments and send no request.

    Scenario: A misspelt argument is refused before any request
      Given an MCP server with no identity
      When the agent calls the market client's getMarketHistory endpoint with an argument named region
      Then the MCP result shall be an error mentioning "takes regionId, typeId"
      And no request shall have been sent
