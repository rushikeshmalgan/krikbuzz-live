// Body validation for POST /api/matches/:id/predictions. Each rule has a readable message,
// because the API returns the first failing rule's message to the client.
import { z } from 'zod';

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

const OVER_MESSAGE = 'over must be an integer from 1 to 5';

// { innings, over, bucket } is the brief's body. The client never sends the cycle: the
// server fills it in from the match. Overs are 1-based, 5 to an innings.
export const predictionBodySchema = z.object(
  {
    innings: z.union([z.literal(1), z.literal(2)], { error: 'innings must be 1 or 2' }),
    over: z
      .number({ error: OVER_MESSAGE })
      .int({ error: OVER_MESSAGE })
      .min(1, { error: OVER_MESSAGE })
      .max(5, { error: OVER_MESSAGE }),
    bucket: z.enum(BUCKETS, { error: 'bucket must be one of: 0-5, 6-10, 11+' }),
  },
  { error: 'Request body must be a JSON object' },
);
