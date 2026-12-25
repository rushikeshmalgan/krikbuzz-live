// The web app's static export (apps/web/out, written by `npm run build`), served by this server
// on its own origin: one link then has the app at /, the API at /api/* and the WebSocket at /ws.
// createApp mounts it after every API route, and unknown /api paths get their JSON 404 first.
import { existsSync } from 'node:fs';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type RequestHandler, type Response } from 'express';

// Where the export is, from this file: src/http (tests) and dist/http (the built server) are
// both three folders below apps/.
export const DEFAULT_WEB_DIR = fileURLToPath(new URL('../../../web/out', import.meta.url));

// The folder if it holds an index.html, else null. In local dev and tests the web app is not
// exported, and the server then serves the API alone, as it did before.
export function findWebDir(dir: string = DEFAULT_WEB_DIR): string | null {
  return existsSync(join(dir, 'index.html')) ? dir : null;
}

// Next.js puts a content hash in every file name under _next/static, so a new build brings new
// names: those may be cached for a year. Other files (index.html, icon.svg) keep their names
// from build to build, so the browser checks them on every visit.
function setCacheHeaders(res: Response, filePath: string): void {
  const hashed = filePath.includes(`${sep}_next${sep}static${sep}`);
  res.set('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
}

// The export's files, then index.html for any other page path, so a reload or a shared link
// opens the app. Only GET and HEAD get it. A path with a file extension or under /_next/ is a
// missing file (say, an old chunk asked for by a page from before a deploy): it goes on to the
// JSON 404 rather than getting HTML in place of a script.
export function serveWebApp(webDir: string): RequestHandler[] {
  const files = express.static(webDir, { cacheControl: false, setHeaders: setCacheHeaders });
  const page: RequestHandler = (req, res, next) => {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (!isRead || req.path.startsWith('/_next/') || extname(req.path) !== '') {
      next();
      return;
    }
    res.sendFile(join(webDir, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } });
  };
  return [files, page];
}
