// The query of a WebSocket upgrade: /ws?matchId=<id>&since=<seq> (API_SPEC "WebSocket").
// Checked before anything else, so a bad request never reaches the database.
import { z } from 'zod';
import { sinceSchema } from '../matches/schemas.js';

export interface WsParams {
  matchId: string;
  // null when the client sent no since. Only the reconnect replay (replay.ts) will read it.
  since: number | null;
}

// reason goes into the close frame (code 4000), so it must stay under 123 bytes.
export type WsParamsResult = { ok: true; params: WsParams } | { ok: false; reason: string };

const MATCH_ID_MESSAGE = 'matchId is required';

const wsQuerySchema = z.object({
  matchId: z
    .string({
      // An array means the parameter was given twice.
      error: (issue) =>
        Array.isArray(issue.input) ? 'matchId must be given once' : MATCH_ID_MESSAGE,
    })
    .min(1, MATCH_ID_MESSAGE),
  since: sinceSchema.transform(Number).optional(),
});

// A parameter as Express gives it to the REST routes: a string, or an array when it was
// given twice (which the schema refuses).
function queryValue(params: URLSearchParams, key: string): string | string[] | undefined {
  const values = params.getAll(key);
  if (values.length === 0) {
    return undefined;
  }
  return values.length === 1 ? values[0] : values;
}

export function parseWsParams(url: string | undefined): WsParamsResult {
  // request.url is only the path and query ("/ws?matchId=demo"), hence the dummy base.
  const params = URL.parse(url ?? '', 'http://localhost')?.searchParams ?? new URLSearchParams();
  const result = wsQuerySchema.safeParse({
    matchId: queryValue(params, 'matchId'),
    since: queryValue(params, 'since'),
  });
  if (!result.success) {
    // The first failing rule, as the REST routes report it.
    return { ok: false, reason: result.error.issues[0]?.message ?? 'Invalid parameters' };
  }
  return { ok: true, params: { matchId: result.data.matchId, since: result.data.since ?? null } };
}
