import {
  DEFAULT_PREFS,
  applyPrefs,
  readPrefs,
  reducesMotion,
  systemReducesMotion,
  withReducedMotion,
  writePrefs,
  type Prefs,
} from './lib/prefs';
import { setSoundEnabled, soundEnabled } from './lib/sound';

/** Header and accessibility behavior for the static home page, without hydrating the whole tree. */
export function enhanceHeader(): void {
  const header = document.querySelector<HTMLElement>('#header-island .site-header');
  if (!header) return;
  const menu = header.querySelector<HTMLButtonElement>('.menu-btn');
  const nav = header.querySelector<HTMLElement>('.site-nav');
  const setMenu = (open: boolean) => {
    header.dataset.menu = open ? 'open' : 'closed';
    menu?.setAttribute('aria-expanded', String(open));
  };
  menu?.addEventListener('click', () => setMenu(header.dataset.menu !== 'open'));
  nav?.addEventListener('click', (event) => {
    if ((event.target as Element).closest('a')) setMenu(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && header.dataset.menu === 'open') {
      setMenu(false);
      menu?.focus();
    }
  });
  window.addEventListener('resize', () => {
    if (window.matchMedia('(min-width: 64rem)').matches) setMenu(false);
  });

  const root = header.querySelector<HTMLElement>('.a11y');
  if (!root) return;
  const button = root.querySelector<HTMLButtonElement>(':scope > button');
  const panel = root.querySelector<HTMLElement>('.a11y-panel');
  const setOpen = (open: boolean) => {
    if (panel) panel.hidden = !open;
    button?.setAttribute('aria-expanded', String(open));
  };
  button?.addEventListener('click', () => setOpen(panel?.hidden !== false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panel && !panel.hidden) {
      setOpen(false);
      button?.focus();
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (panel && !panel.hidden && !root.contains(event.target as Node)) setOpen(false);
  });

  let prefs: Prefs = readPrefs();
  let system = systemReducesMotion();
  let sound = soundEnabled();
  const sync = () => {
    for (const input of root.querySelectorAll<HTMLInputElement>('input[data-pref]')) {
      const pref = input.dataset.pref;
      if (pref === 'text') input.checked = Number(input.value) === prefs.text;
      if (pref === 'contrast') input.checked = prefs.contrast;
      if (pref === 'motion') input.checked = reducesMotion(prefs, system);
      if (pref === 'font') input.checked = prefs.font;
      if (pref === 'sound') input.checked = sound;
    }
  };
  const apply = () => {
    applyPrefs(prefs);
    writePrefs(prefs);
    sync();
  };
  for (const input of root.querySelectorAll<HTMLInputElement>('input[data-pref]')) {
    input.addEventListener('change', () => {
      const pref = input.dataset.pref;
      if (pref === 'text') prefs = { ...prefs, text: input.value === '3' ? 3 : input.value === '2' ? 2 : 1 };
      if (pref === 'contrast') prefs = { ...prefs, contrast: input.checked };
      if (pref === 'motion') prefs = withReducedMotion(prefs, input.checked, system);
      if (pref === 'font') prefs = { ...prefs, font: input.checked };
      if (pref === 'sound') {
        sound = input.checked;
        setSoundEnabled(sound);
      }
      apply();
    });
  }
  root.querySelector<HTMLButtonElement>('.a11y-reset')?.addEventListener('click', () => {
    prefs = { ...DEFAULT_PREFS };
    sound = false;
    setSoundEnabled(false);
    apply();
  });
  try {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    query.addEventListener('change', () => {
      system = query.matches;
      apply();
    });
  } catch {
    // The selected preference still works without a media-query listener.
  }
  sync();
}

/** The phone Telegram button is a small scroll-state enhancement, not a React tree. */
export function enhanceTelegram(): void {
  const fab = document.querySelector<HTMLElement>('#telegram-island .fab-wrap');
  if (!fab) return;
  const blockers = ['#pricing', '#feedback', '#updates', '.site-footer']
    .map((selector) => document.querySelector(selector))
    .filter((element): element is Element => element !== null);
  let frame = 0;
  const update = () => {
    frame = 0;
    const past = window.scrollY > window.innerHeight * 0.85;
    const blocked = blockers.some((element) => {
      const rect = element.getBoundingClientRect();
      return rect.top < window.innerHeight && rect.bottom > 0;
    });
    fab.toggleAttribute('data-hidden', !past || blocked);
  };
  const onScroll = () => {
    if (!frame) frame = window.requestAnimationFrame(update);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
}
