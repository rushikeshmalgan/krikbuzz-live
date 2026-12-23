// Query and body validation for the matches routes. Each rule has a readable message,
// because the API returns the first failing rule's message to the client.
import { z } from 'zod';

const SINCE_MESSAGE = 'since must be a non-negative integer';

// ?since=<seq>, the same rule for the REST feed and the WebSocket (realtime/params.ts).
// Digits only (no sign, decimal point or exponent), at most 15 of them: every 15-digit
// number is exact in a JSON number, so the seq a client sends back is the seq it was
// given. z.string() also rejects ?since=1&since=2 (an array).
export const sinceSchema = z.string({ error: SINCE_MESSAGE }).regex(/^\d{1,15}$/, SINCE_MESSAGE);

export const ballsQuerySchema = z.object({
  since: sinceSchema.default('0').transform(Number),
});

const ACTION_MESSAGE = 'action must be one of: start, stop, reset';

export const SIMULATE_ACTIONS = ['start', 'stop', 'reset'] as const;
export type SimulateAction = (typeof SIMULATE_ACTIONS)[number];

// The body is optional (API_SPEC ASSUMPTION): no body means { "action": "start" }.
export const simulateBodySchema = z.object(
  { action: z.enum(SIMULATE_ACTIONS, { error: ACTION_MESSAGE }).default('start') },
  { error: 'Request body must be a JSON object' },
);
