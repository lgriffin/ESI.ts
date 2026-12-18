import type { EndpointMap } from '../core/endpoints/EndpointDefinition';
import {
  esiEndpointScopes,
  type EsiScope,
} from '../core/endpoints/esi-scopes.generated';

/**
 * One endpoint of a domain client, as `describeEndpoints()` reports it: enough
 * to choose an endpoint and call it by name with `withMetadata()` or
 * `withSafeMode()`, whose methods take `arguments` in this order.
 */
export interface EsiEndpointDescription {
  /** The method name on `withMetadata()` and `withSafeMode()`. */
  readonly name: string;
  /** The HTTP method. */
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** The ESI path, with its parameters in braces, without a leading slash. */
  readonly path: string;
  /** Whether ESI needs an SSO token for it. */
  readonly requiresAuth: boolean;
  /** The SSO scopes ESI asks for; empty for a public endpoint. */
  readonly scopes: readonly EsiScope[];
  /** Path parameters, then query parameters, in the order the method takes them. */
  readonly arguments: readonly string[];
  /** Whether the method takes a request body after `arguments`. */
  readonly hasBody: boolean;
  /** Whether ESI has deprecated it. */
  readonly deprecated: boolean;
}

const normalise = (path: string): string =>
  path
    .split('/')
    .filter((segment) => segment !== '')
    .map((segment) => (segment.startsWith('{') ? '{}' : segment))
    .join('/');

let scopeIndex: Map<string, readonly EsiScope[]> | undefined;

function scopesOf(method: string, path: string): readonly EsiScope[] {
  if (!scopeIndex) {
    scopeIndex = new Map(
      Object.entries(esiEndpointScopes).map(([key, scopes]) => {
        const at = key.indexOf(':');
        return [`${key.slice(0, at)}:${normalise(key.slice(at + 1))}`, scopes];
      }),
    );
  }
  return scopeIndex.get(`${method}:${normalise(path)}`) ?? [];
}

/** The descriptions of every endpoint in an endpoint map, in map order. */
export function describeEndpointMap(
  endpoints: EndpointMap,
): EsiEndpointDescription[] {
  return Object.entries(endpoints).map(([name, def]) =>
    Object.freeze({
      name,
      method: def.method,
      path: def.path,
      requiresAuth: def.requiresAuth,
      scopes: scopesOf(def.method, def.path),
      arguments: Object.freeze([
        ...(def.pathParams ?? []),
        ...Object.keys(def.queryParams ?? {}),
      ]),
      hasBody: def.hasBody === true || def.bodyBuilder !== undefined,
      deprecated: def.deprecated !== undefined,
    }),
  );
}
