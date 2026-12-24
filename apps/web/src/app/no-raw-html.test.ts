// User text (chat, names, commentary) reaches the page only as React text, never as HTML. The one
// raw-HTML use is the theme script in layout.tsx: a constant that must run before first paint.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const here = fileURLToPath(new URL('.', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

it('uses raw HTML only for the constant theme script', () => {
  const raw = sources(here).filter((file) =>
    /dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML/.test(readFileSync(file, 'utf8')),
  );
  expect(raw.map((file) => file.slice(here.length))).toEqual(['layout.tsx']);

  const layout = readFileSync(join(here, 'layout.tsx'), 'utf8');
  const script = layout.slice(
    layout.indexOf('const themeScript'),
    layout.indexOf('export default'),
  );
  expect(script).toContain('document.documentElement.dataset.theme');
  expect(script).not.toContain('${');
});
