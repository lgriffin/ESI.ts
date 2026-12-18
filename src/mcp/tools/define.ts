/**
 * Helpers the tool modules share: typed definition, the signed-in
 * character, and the owner (character or corporation) a tool reads for.
 */
import { z } from 'zod';
import { EsiConfigurationError } from '../../errors';
import type {
  EsiMcpCharacter,
  EsiMcpToolContext,
  EsiMcpToolDefinition,
} from '../types';

/** Declares a tool, keeping its argument types for `run`. */
export function defineTool<Shape extends z.ZodRawShape>(
  definition: EsiMcpToolDefinition<Shape>,
): EsiMcpToolDefinition<Shape> {
  return definition;
}

/**
 * The signed-in character. The server registers `character` and `write`
 * tools only when it has one, so this throws only if a tool is run outside
 * the server with the wrong context.
 */
export function signedIn(context: EsiMcpToolContext): EsiMcpCharacter {
  if (!context.character) {
    throw new EsiConfigurationError(
      'NO_AUTH_TOKEN',
      'This tool acts for a signed-in character, and the server has none.',
    );
  }
  return context.character;
}

/** The `owner` argument of tools that read a character's or its corporation's data. */
export const ownerArgument = z
  .enum(['character', 'corporation'])
  .default('character')
  .describe(
    "Whose data to read: the signed-in character's own, or its corporation's (needs the matching corporation role in game).",
  );

/** The ID to read for: the character's own, or its corporation's. */
export async function ownerId(
  owner: 'character' | 'corporation',
  context: EsiMcpToolContext,
): Promise<number> {
  const { characterId } = signedIn(context);
  if (owner === 'character') return characterId;
  const info =
    await context.client.characters.getCharacterPublicInfo(characterId);
  return info.corporation_id;
}

/** A positive EVE ID: type, system, region, character and so on. */
export const id = (what: string): z.ZodNumber =>
  z.number().int().positive().describe(what);
