// View transitions for the theme switch and the tabs. Where the browser supports them, the new
// theme spreads over the old one in a circle from the centre of the toggle, and the tabs
// cross-fade (the keyframes are in globals.css). Without support, or when the fan asks for
// reduced motion, both change at once.

export type Theme = 'light' | 'dark';
export const THEME_KEY = 'krikbuzz.theme';

type Point = { x: number; y: number };

export type TransitionEnv = {
  root: Pick<HTMLElement, 'dataset' | 'style'>;
  // Bound to the document. Undefined where the browser has no view transitions.
  startViewTransition?: (update: () => void) => { finished: Promise<unknown> };
  reducedMotion: boolean;
  viewport: { width: number; height: number };
  storage?: Pick<Storage, 'setItem'>;
};

const revealProperties = ['--reveal-x', '--reveal-y', '--reveal-r'] as const;
// Each transition gets a number. Only the newest may clear the reveal, because starting a
// transition skips the running one, which then finishes while the new one still runs.
let latest = 0;

function clearReveal(root: TransitionEnv['root']) {
  delete root.dataset.transition;
  for (const name of revealProperties) root.style.removeProperty(name);
}

export function nextTheme(current: string | undefined): Theme {
  return current === 'dark' ? 'light' : 'dark';
}

// The circle's final radius: far enough from its centre to cover the farthest corner.
export function revealRadius({ x, y }: Point, { width, height }: TransitionEnv['viewport']) {
  return Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
}

export function switchTheme(origin: Point, env: TransitionEnv): Theme {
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
  // Scopes the circle keyframes to this transition, so the tabs keep the plain cross-fade.
  root.dataset.transition = 'theme';
  const clear = () => {
    if (id === latest) clearReveal(root);
  };
  env.startViewTransition(apply).finished.then(clear, clear);
  return next;
}

// A tab switch: the old tab fades out as the new one fades in. `update` must change the page
// synchronously (page.tsx wraps its state update in flushSync).
export function crossFade(update: () => void, env: TransitionEnv) {
  if (!env.startViewTransition || env.reducedMotion) {
    update();
    return;
  }
  // A theme reveal still running gives way: the cross-fade must not inherit its circle.
  latest += 1;
  clearReveal(env.root);
  env.startViewTransition(update);
}

// The real browser, read at the moment of the click.
export function browserTransitionEnv(): TransitionEnv {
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
