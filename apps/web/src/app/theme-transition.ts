// The theme switch. Where the browser supports view transitions, the new theme spreads over the
// old one in a circle from the centre of the toggle (the keyframes are in globals.css). Without
// support, or when the fan asks for reduced motion, the theme changes at once.

export type Theme = 'light' | 'dark';
export const THEME_KEY = 'krikbuzz.theme';

type Point = { x: number; y: number };

export type ThemeEnv = {
  root: Pick<HTMLElement, 'dataset' | 'style'>;
  // Bound to the document. Undefined where the browser has no view transitions.
  startViewTransition?: (update: () => void) => { finished: Promise<unknown> };
  reducedMotion: boolean;
  viewport: { width: number; height: number };
  storage?: Pick<Storage, 'setItem'>;
};

const revealProperties = ['--reveal-x', '--reveal-y', '--reveal-r'] as const;
// Each switch gets a number. Only the newest may clear the reveal properties, because starting a
// second transition skips the first, and the first then finishes while the second still runs.
let latest = 0;

export function nextTheme(current: string | undefined): Theme {
  return current === 'dark' ? 'light' : 'dark';
}

// The circle's final radius: far enough from its centre to cover the farthest corner.
export function revealRadius({ x, y }: Point, { width, height }: ThemeEnv['viewport']) {
  return Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
}

export function switchTheme(origin: Point, env: ThemeEnv): Theme {
  const { root } = env;
  const next = nextTheme(root.dataset.theme);
  const apply = () => {
    root.dataset.theme = next;
    try {
      env.storage?.setItem(THEME_KEY, next);
    } catch {
      // The selection still applies to this page.
    }
  };

  if (!env.startViewTransition || env.reducedMotion) {
    apply();
    return next;
  }

  const id = ++latest;
  root.style.setProperty('--reveal-x', `${origin.x}px`);
  root.style.setProperty('--reveal-y', `${origin.y}px`);
  root.style.setProperty('--reveal-r', `${revealRadius(origin, env.viewport)}px`);
  // Scopes the circle keyframes to this transition, so other view transitions keep the default.
  root.dataset.transition = 'theme';
  const clear = () => {
    if (id !== latest) return;
    delete root.dataset.transition;
    for (const name of revealProperties) root.style.removeProperty(name);
  };
  env.startViewTransition(apply).finished.then(clear, clear);
  return next;
}

// The real browser, read at the moment of the click.
export function browserThemeEnv(): ThemeEnv {
  let storage: Storage | undefined;
  try {
    storage = localStorage;
  } catch {
    // Storage is blocked: the theme lasts until reload.
  }
  return {
    root: document.documentElement,
    startViewTransition: document.startViewTransition
      ? (update) => document.startViewTransition(update)
      : undefined,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    viewport: { width: innerWidth, height: innerHeight },
    storage,
  };
}
