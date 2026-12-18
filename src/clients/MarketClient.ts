import { ApiClient } from '../core/ApiClient';
import { BaseEsiClient } from './BaseEsiClient';
import { marketEndpoints } from '../core/endpoints/marketEndpoints';
import {
  MarketOrder,
  CharacterMarketOrder,
  CharacterMarketOrderHistory,
  CorporationMarketOrder,
  CorporationMarketOrderHistory,
  StructureMarketOrder,
  MarketHistory,
  MarketGroup,
  MarketPrice,
} from '../types/api-responses';
import { PageResult } from '../core/pagination/AsyncPaginationIterator';

/** Narrows a regional order book request to one type, one side, or both. */
export interface MarketOrdersOptions {
  /** Only orders for this type. Omit for every type. */
  typeId?: number | undefined;
  /** Which side of the book: `buy`, `sell` or `all` (the default). */
  orderType?: 'buy' | 'sell' | 'all' | undefined;
}

export class MarketClient extends BaseEsiClient<typeof marketEndpoints> {
  constructor(client: ApiClient) {
    super(client, marketEndpoints);
  }

  /**
   * Retrieves all active market orders placed by a character.
   *
   * @param characterId - The ID of the character whose orders to fetch
   * @returns A list of the character's open market orders
   * @requires Authentication
   */
  getCharacterOrders(characterId: number): Promise<CharacterMarketOrder[]> {
    return this.api.getCharacterOrders(characterId);
  }

  /**
   * Retrieves the history of expired and cancelled market orders for a character.
   *
   * @param characterId - The ID of the character whose order history to fetch
   * @returns A list of the character's historical market orders
   * @requires Authentication
   */
  getCharacterOrderHistory(
    characterId: number,
  ): Promise<CharacterMarketOrderHistory[]> {
    return this.api.getCharacterOrderHistory(characterId);
  }

  /**
   * Retrieves all active market orders placed by members of a corporation.
   *
   * @param corporationId - The ID of the corporation whose orders to fetch
   * @returns A list of the corporation's open market orders
   * @requires Authentication
   */
  getCorporationOrders(
    corporationId: number,
  ): Promise<CorporationMarketOrder[]> {
    return this.api.getCorporationOrders(corporationId);
  }

  /**
   * Retrieves the history of expired and cancelled market orders for a corporation.
   *
   * @param corporationId - The ID of the corporation whose order history to fetch
   * @returns A list of the corporation's historical market orders
   * @requires Authentication
   */
  getCorporationOrderHistory(
    corporationId: number,
  ): Promise<CorporationMarketOrderHistory[]> {
    return this.api.getCorporationOrderHistory(corporationId);
  }

  /**
   * Retrieves the daily price and volume history for a specific item type in a region.
   *
   * @param regionId - The ID of the region to fetch market history for
   * @param typeId - The type ID of the item to get history for
   * @returns A list of daily market history entries with price and volume data
   */
  getMarketHistory(regionId: number, typeId: number): Promise<MarketHistory[]> {
    return this.api.getMarketHistory(regionId, typeId);
  }

  /**
   * Retrieves active market orders in a region: every type and both sides of
   * the book by default, or one type and one side when `options` says so.
   * ESI filters by `type_id` and `order_type` itself, so a narrow request
   * fetches only the orders asked for.
   *
   * @param regionId - The ID of the region to fetch orders for
   * @param options - The type and the side of the book to ask for
   * @returns Every matching market order in the region: the pipeline fetches each page ESI reports in `X-Pages`
   */
  getMarketOrders(
    regionId: number,
    options: MarketOrdersOptions = {},
  ): Promise<MarketOrder[]> {
    return this.api.getMarketOrders(
      regionId,
      options.orderType ?? 'all',
      options.typeId,
    );
  }

  /**
   * Retrieves the list of type IDs that have active market orders in a region.
   *
   * @param regionId - The ID of the region to check for active types
   * @returns A list of type IDs with active orders in the region
   */
  getMarketTypes(regionId: number): Promise<number[]> {
    return this.api.getMarketTypes(regionId);
  }

  /**
   * Retrieves the list of all market group IDs used to categorize items on the market.
   *
   * @returns A list of all market group IDs
   */
  getMarketGroups(): Promise<number[]> {
    return this.api.getMarketGroups();
  }

  /**
   * Retrieves detailed information about a specific market group, including its name, description, and contained types.
   *
   * @param marketGroupId - The ID of the market group to look up
   * @returns The market group details including name, description, types, and optional parent group
   */
  getMarketGroupInformation(marketGroupId: number): Promise<MarketGroup> {
    return this.api.getMarketGroupInformation(marketGroupId);
  }

  /**
   * Retrieves the global average and adjusted prices for all tradeable item types.
   *
   * @returns A list of item types with their average and adjusted market prices
   */
  getMarketPrices(): Promise<MarketPrice[]> {
    return this.api.getMarketPrices();
  }

  /**
   * Retrieves all active market orders listed in a specific player-owned structure.
   *
   * @param structureId - The ID of the structure to fetch orders for
   * @returns A list of active market orders in the structure
   * @requires Authentication
   */
  getMarketOrdersInStructure(
    structureId: number,
  ): Promise<StructureMarketOrder[]> {
    return this.api.getMarketOrdersInStructure(structureId);
  }

  fetchAllMarketOrders(
    regionId: number,
    concurrency?: number,
  ): Promise<MarketOrder[]> {
    return this.fetchAllEndpoint<MarketOrder>(
      'getMarketOrders',
      [regionId, 'all'],
      concurrency,
    );
  }

  fetchAllMarketTypes(
    regionId: number,
    concurrency?: number,
  ): Promise<number[]> {
    return this.fetchAllEndpoint<number>(
      'getMarketTypes',
      [regionId],
      concurrency,
    );
  }

  fetchAllCharacterOrderHistory(
    characterId: number,
    concurrency?: number,
  ): Promise<CharacterMarketOrderHistory[]> {
    return this.fetchAllEndpoint<CharacterMarketOrderHistory>(
      'getCharacterOrderHistory',
      [characterId],
      concurrency,
    );
  }

  fetchAllCorporationOrders(
    corporationId: number,
    concurrency?: number,
  ): Promise<CorporationMarketOrder[]> {
    return this.fetchAllEndpoint<CorporationMarketOrder>(
      'getCorporationOrders',
      [corporationId],
      concurrency,
    );
  }

  fetchAllCorporationOrderHistory(
    corporationId: number,
    concurrency?: number,
  ): Promise<CorporationMarketOrderHistory[]> {
    return this.fetchAllEndpoint<CorporationMarketOrderHistory>(
      'getCorporationOrderHistory',
      [corporationId],
      concurrency,
    );
  }

  fetchAllMarketOrdersInStructure(
    structureId: number,
    concurrency?: number,
  ): Promise<StructureMarketOrder[]> {
    return this.fetchAllEndpoint<StructureMarketOrder>(
      'getMarketOrdersInStructure',
      [structureId],
      concurrency,
    );
  }

  streamMarketOrders(
    regionId: number,
  ): AsyncGenerator<PageResult<MarketOrder>, void, undefined> {
    return this.streamEndpoint<MarketOrder>('getMarketOrders', regionId, 'all');
  }

  streamMarketTypes(
    regionId: number,
  ): AsyncGenerator<PageResult<number>, void, undefined> {
    return this.streamEndpoint<number>('getMarketTypes', regionId);
  }

  streamCharacterOrderHistory(
    characterId: number,
  ): AsyncGenerator<PageResult<CharacterMarketOrderHistory>, void, undefined> {
    return this.streamEndpoint<CharacterMarketOrderHistory>(
      'getCharacterOrderHistory',
      characterId,
    );
  }

  streamCorporationOrders(
    corporationId: number,
  ): AsyncGenerator<PageResult<CorporationMarketOrder>, void, undefined> {
    return this.streamEndpoint<CorporationMarketOrder>(
      'getCorporationOrders',
      corporationId,
    );
  }

  streamCorporationOrderHistory(
    corporationId: number,
  ): AsyncGenerator<
    PageResult<CorporationMarketOrderHistory>,
    void,
    undefined
  > {
    return this.streamEndpoint<CorporationMarketOrderHistory>(
      'getCorporationOrderHistory',
      corporationId,
    );
  }

  streamMarketOrdersInStructure(
    structureId: number,
  ): AsyncGenerator<PageResult<StructureMarketOrder>, void, undefined> {
    return this.streamEndpoint<StructureMarketOrder>(
      'getMarketOrdersInStructure',
      structureId,
    );
  }
}
