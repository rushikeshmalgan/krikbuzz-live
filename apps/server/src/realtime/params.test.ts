import { describe, expect, it } from 'vitest';
import { parseWsParams } from './params.js';

const SINCE_MESSAGE = 'since must be a non-negative integer';

describe('parseWsParams', () => {
  it('reads matchId and since', () => {
    expect(parseWsParams('/ws?matchId=demo&since=1042')).toEqual({
      ok: true,
      params: { matchId: 'demo', since: 1042 },
    });
  });

  it('stores a missing since as null: the replay decides what that means', () => {
    expect(parseWsParams('/ws?matchId=demo')).toEqual({
      ok: true,
      params: { matchId: 'demo', since: null },
    });
  });

  it('accepts since=0 and the largest 15-digit seq, like the REST feed', () => {
    expect(parseWsParams('/ws?matchId=demo&since=0')).toMatchObject({ params: { since: 0 } });
    expect(parseWsParams('/ws?matchId=demo&since=999999999999999')).toMatchObject({
      params: { since: 999_999_999_999_999 },
    });
  });

  it('ignores other parameters', () => {
    expect(parseWsParams('/ws?matchId=demo&token=abc')).toEqual({
      ok: true,
      params: { matchId: 'demo', since: null },
    });
  });

  it.each([
    ['no query at all', '/ws'],
    ['no matchId', '/ws?since=5'],
    ['an empty matchId', '/ws?matchId=&since=5'],
    ['no URL', undefined],
  ])('refuses %s: matchId is required', (_label, url) => {
    expect(parseWsParams(url)).toEqual({ ok: false, reason: 'matchId is required' });
  });

  it('refuses matchId given twice', () => {
    expect(parseWsParams('/ws?matchId=demo&matchId=other')).toEqual({
      ok: false,
      reason: 'matchId must be given once',
    });
  });

  it.each(['-1', '1.5', '1e3', 'abc', '', ' 1', '0x10', '1234567890123456'])(
    'refuses since=%j, with the same rule and message as the REST feed',
    (since) => {
      expect(parseWsParams(`/ws?matchId=demo&since=${encodeURIComponent(since)}`)).toEqual({
        ok: false,
        reason: SINCE_MESSAGE,
      });
    },
  );

  it('refuses since given twice', () => {
    expect(parseWsParams('/ws?matchId=demo&since=1&since=2')).toEqual({
      ok: false,
      reason: SINCE_MESSAGE,
    });
  });

  it('keeps every reason within the 123 bytes a close frame allows', () => {
    const urls = ['/ws', '/ws?matchId=a&matchId=b', '/ws?matchId=demo&since=x'];

    for (const url of urls) {
      const result = parseWsParams(url);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(Buffer.byteLength(result.reason)).toBeLessThanOrEqual(123);
      }
    }
  });
});
