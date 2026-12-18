import { EndpointDefinition } from './EndpointDefinition';
import { validatePathParam, validateQueryParam } from '../util/validation';

export interface EndpointPathResult {
  path: string;
  body: unknown;
}

export function buildEndpointPath(
  def: EndpointDefinition,
  args: unknown[],
  datasource?: string,
): EndpointPathResult {
  let argIndex = 0;
  let path = def.path;

  for (const param of def.pathParams ?? []) {
    const raw = args[argIndex++];
    const validated = validatePathParam(param, raw);
    path = path.replace(`{${param}}`, encodeURIComponent(validated));
  }

  const query = queryString(def, args, argIndex);
  argIndex = query.nextArg;
  if (query.parts.length > 0) path = withQuery(path, query.parts.join('&'));

  const body = requestBody(def, args, argIndex);

  if (datasource) {
    path = withQuery(path, `datasource=${encodeURIComponent(datasource)}`);
  }

  return { path, body };
}

/** Append `query` to `path` with `?`, or `&` when it already has a query. */
function withQuery(path: string, query: string): string {
  return path + (path.includes('?') ? '&' : '?') + query;
}

/**
 * The `key=value` pairs for the definition's query parameters, read from the
 * arguments from `firstArg` on. An undefined argument is left out.
 */
function queryString(
  def: EndpointDefinition,
  args: unknown[],
  firstArg: number,
): { parts: string[]; nextArg: number } {
  let argIndex = firstArg;
  const parts: string[] = [];
  for (const [paramName, queryKey] of Object.entries(def.queryParams ?? {})) {
    const value = args[argIndex++];
    if (value !== undefined) {
      const validated = validateQueryParam(paramName, value);
      parts.push(`${queryKey}=${encodeURIComponent(validated)}`);
    }
  }
  return { parts, nextArg: argIndex };
}

/** The request body: built by `bodyBuilder`, or the next argument as it is. */
function requestBody(
  def: EndpointDefinition,
  args: unknown[],
  argIndex: number,
): unknown {
  if (def.bodyBuilder) {
    /* eslint-disable @typescript-eslint/no-unsafe-argument */
    return def.bodyBuilder(
      ...(args.slice(argIndex) as Parameters<typeof def.bodyBuilder>),
    );
    /* eslint-enable @typescript-eslint/no-unsafe-argument */
  }
  if (def.hasBody) {
    // eslint-disable-next-line security/detect-object-injection
    return args[argIndex];
  }
  return undefined;
}
