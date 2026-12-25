import { describe, expect, it, vi } from 'vitest';
import {
  crossFade,
  revealRadius,
  switchTheme,
  THEME_KEY,
  type TransitionEnv,
} from './view-transitions';

function fakeRoot(theme?: string) {
  const props = new Map<string, string>();
  const dataset: DOMStringMap = theme ? { theme } : {};
  const style = {
    setProperty: (name: string, value: string) => props.set(name, value),
    removeProperty: (name: string) => {
      props.delete(name);
      return '';
    },
  } as unknown as CSSStyleDeclaration;
  return { root: { dataset, style }, props };
}

// A view transition whose `finished` the test settles by hand.
function fakeTransitions() {
  const calls: { update: () => void; finish: () => void }[] = [];
  const start = vi.fn((update: () => void) => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    calls.push({ update, finish });
    return { finished };
  });
  const call = (index: number) => {
    const found = calls[index];
    if (!found) throw new Error(`No transition ${index}`);
    return found;
  };
  return { start, call };
}

const viewport = { width: 390, height: 844 };
const origin = { x: 300, y: 30 };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('switchTheme', () => {
  it('switches at once and saves the choice where view transitions are missing', () => {
    const { root, props } = fakeRoot('light');
    const storage = { setItem: vi.fn() };
    const env: TransitionEnv = { root, reducedMotion: false, viewport, storage };

    expect(switchTheme(origin, env)).toBe('dark');
    expect(root.dataset.theme).toBe('dark');
    expect(storage.setItem).toHaveBeenCalledWith(THEME_KEY, 'dark');
    expect(root.dataset.transition).toBeUndefined();
    expect(props.size).toBe(0);
  });

  it('switches at once under reduced motion, without starting a transition', () => {
    const { root } = fakeRoot('dark');
    const { start } = fakeTransitions();

    switchTheme(origin, { root, startViewTransition: start, reducedMotion: true, viewport });

    expect(start).not.toHaveBeenCalled();
    expect(root.dataset.theme).toBe('light');
  });

  it('reveals the new theme in a circle from the toggle, then cleans up', async () => {
    const { root, props } = fakeRoot('light');
    const { start, call } = fakeTransitions();
    const storage = { setItem: vi.fn() };

    switchTheme(origin, {
      root,
      startViewTransition: start,
      reducedMotion: false,
      viewport,
      storage,
    });

    // The browser captures the old theme first, then runs the update.
    expect(root.dataset.theme).toBe('light');
    expect(root.dataset.transition).toBe('theme');
    expect(props.get('--reveal-x')).toBe('300px');
    expect(props.get('--reveal-y')).toBe('30px');
    expect(props.get('--reveal-r')).toBe(`${Math.hypot(300, 814)}px`);

    call(0).update();
    expect(root.dataset.theme).toBe('dark');
    expect(storage.setItem).toHaveBeenCalledWith(THEME_KEY, 'dark');

    call(0).finish();
    await settle();
    expect(root.dataset.transition).toBeUndefined();
    expect(props.size).toBe(0);
  });

  it('keeps the newer reveal when an older, skipped transition finishes', async () => {
    const { root, props } = fakeRoot('light');
    const { start, call } = fakeTransitions();
    const env: TransitionEnv = { root, startViewTransition: start, reducedMotion: false, viewport };

    switchTheme(origin, env);
    call(0).update();
    switchTheme({ x: 10, y: 10 }, env);
    call(0).finish();
    await settle();

    expect(root.dataset.transition).toBe('theme');
    expect(props.get('--reveal-x')).toBe('10px');

    call(1).update();
    call(1).finish();
    await settle();
    expect(root.dataset.theme).toBe('light');
    expect(root.dataset.transition).toBeUndefined();
  });

  it('still switches when storage refuses the write', () => {
    const { root } = fakeRoot();
    const storage = {
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    expect(switchTheme(origin, { root, reducedMotion: false, viewport, storage })).toBe('dark');
    expect(root.dataset.theme).toBe('dark');
  });
});

describe('revealRadius', () => {
  it('reaches the farthest corner of the viewport', () => {
    expect(revealRadius({ x: 0, y: 0 }, viewport)).toBe(Math.hypot(390, 844));
    expect(revealRadius({ x: 195, y: 422 }, viewport)).toBe(Math.hypot(195, 422));
    expect(revealRadius({ x: 370, y: 820 }, viewport)).toBe(Math.hypot(370, 820));
  });
});

describe('crossFade', () => {
  it('changes the tab at once without view transitions or under reduced motion', () => {
    const { root } = fakeRoot('light');
    const { start } = fakeTransitions();
    const update = vi.fn();

    crossFade(update, { root, reducedMotion: false, viewport });
    crossFade(update, { root, startViewTransition: start, reducedMotion: true, viewport });

    expect(update).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled();
  });

  it('runs the update inside a view transition', () => {
    const { root } = fakeRoot('light');
    const { start, call } = fakeTransitions();
    const update = vi.fn();

    crossFade(update, { root, startViewTransition: start, reducedMotion: false, viewport });
    expect(update).not.toHaveBeenCalled();

    call(0).update();
    expect(update).toHaveBeenCalledOnce();
  });

  it('takes over from a running theme reveal without inheriting its circle', async () => {
    const { root, props } = fakeRoot('light');
    const { start, call } = fakeTransitions();
    const env: TransitionEnv = { root, startViewTransition: start, reducedMotion: false, viewport };

    switchTheme(origin, env);
    call(0).update();
    crossFade(() => {}, env);
    expect(root.dataset.transition).toBeUndefined();
    expect(props.size).toBe(0);

    // The skipped reveal finishing later leaves the theme it already applied.
    call(0).finish();
    await settle();
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.transition).toBeUndefined();
  });
});
