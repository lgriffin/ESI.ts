/**
 * Tools that change something: they act on the game client the signed-in
 * character is logged in to. The server registers them only with
 * `allowWrites`, and marks them as not read-only so an MCP client can ask
 * the user before each call.
 */
import { z } from 'zod';
import { defineTool, id, signedIn } from './define';

const setWaypoint = defineTool({
  name: 'esi_set_waypoint',
  title: 'Set an autopilot waypoint',
  description:
    "Sets an autopilot waypoint in the signed-in character's game client. The character must be logged in.",
  access: 'write',
  inputSchema: {
    destinationId: id('The solar system, station or structure ID.'),
    clearOtherWaypoints: z
      .boolean()
      .default(false)
      .describe('Clear the existing route first.'),
    addToBeginning: z
      .boolean()
      .default(false)
      .describe('Put the waypoint first instead of last.'),
  },
  async run({ destinationId, clearOtherWaypoints, addToBeginning }, context) {
    const me = signedIn(context);
    await me.client.ui.setAutopilotWaypoint(
      destinationId,
      addToBeginning,
      clearOtherWaypoints,
    );
    return { done: true, destinationId };
  },
});

const openMarketWindow = defineTool({
  name: 'esi_open_market_window',
  title: 'Open the market window',
  description:
    "Opens the market details window for an item type in the signed-in character's game client. The character must be logged in.",
  access: 'write',
  inputSchema: { typeId: id('The item type ID.') },
  async run({ typeId }, context) {
    const me = signedIn(context);
    await me.client.ui.openMarketDetailsWindow(typeId);
    return { done: true, typeId };
  },
});

/** Every tool that changes something. */
export const writeTools = [setWaypoint, openMarketWindow] as const;
