import type { RequestHandler } from 'express';

// Number of addresses in an X-Forwarded-For header ("a, b, c" has 3).
export function countForwardedFor(header: string | undefined): number {
  if (header === undefined) {
    return 0;
  }
  return header.split(',').filter((entry) => entry.trim() !== '').length;
}

// Deploy diagnostic (LOG_PROXY_CHAIN=true). Send one request with no X-Forwarded-For
// of your own: the count logged is the number of proxies that added an entry, which
// is the right value for TRUST_PROXY_HOPS. Only the count is logged, never an address.
export function logProxyChain(trustProxyHops: number): RequestHandler {
  return (req, _res, next) => {
    const count = countForwardedFor(req.get('x-forwarded-for'));
    console.log(
      `proxy chain: X-Forwarded-For has ${count} entries; TRUST_PROXY_HOPS=${trustProxyHops}`,
    );
    next();
  };
}
