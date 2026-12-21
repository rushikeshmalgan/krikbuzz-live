import type { RequestHandler } from 'express';

// CORS for the web app, which runs on another origin (Vercel) than the API (Render).
// Only exact origins from CORS_ORIGIN get the Access-Control-* headers.
// No library: the rules we need fit in a few lines, and every line can be explained.
export function cors(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);

  return (req, res, next) => {
    const origin = req.headers.origin;

    // No Origin header: not a cross-origin browser request (curl, test runners,
    // server-to-server). Nothing to add, nothing to refuse.
    if (origin === undefined) {
      next();
      return;
    }

    // The answer depends on the Origin header, so caches must keep one copy per origin.
    res.vary('Origin');
    const isAllowed = allowed.has(origin);
    if (isAllowed) {
      res.set('Access-Control-Allow-Origin', origin);
      // Lets the web app read Retry-After on a 429.
      res.set('Access-Control-Expose-Headers', 'Retry-After');
    }

    // A preflight is the browser asking "may I send this?" before a POST with JSON
    // or an Authorization header. It never reaches the routes.
    const isPreflight =
      req.method === 'OPTIONS' && req.headers['access-control-request-method'] !== undefined;
    if (isPreflight) {
      if (isAllowed) {
        res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        // The browser may reuse this answer for 10 minutes.
        res.set('Access-Control-Max-Age', '600');
      }
      // An unknown origin gets 204 without allow headers: the browser then refuses.
      res.status(204).end();
      return;
    }

    // Unknown origins are not refused here: the browser enforces CORS by not showing
    // them the response. The API itself still requires tokens where it matters.
    next();
  };
}
