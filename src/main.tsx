// Fonts are self-hosted (bundled from @fontsource) and only the Latin subsets are shipped.
import '@fontsource/atkinson-hyperlegible/latin-400.css';
import '@fontsource/atkinson-hyperlegible/latin-700.css';
// Cinematic headings. Latin only, weights 800 and 900. Decorative black is for the wordmark on wide screens.
import '@fontsource/cinzel/latin-800.css';
import '@fontsource/cinzel/latin-900.css';
import '@fontsource/cinzel-decorative/latin-900.css';
// Declared for the toolbar's dyslexia-friendly font; the browser only downloads it once it is chosen.
import '@fontsource/opendyslexic/latin-400.css';
import '@fontsource/opendyslexic/latin-700.css';
import './styles/index.css';
import { normalizePath } from './routes';
import type { ReactNode } from 'react';

/**
 * The app boot. Everything below is a dynamic import on purpose: the prerendered HTML already shows
 * the page, so the JavaScript can wait for the browser to go idle instead of sitting on the first
 * screen's critical path. The home page hydrates only its interactive islands.
 */
async function hydrateHome(): Promise<void> {
  const { enhanceHeader, enhanceTelegram } = await import('./home-enhancements');
  enhanceHeader();
  enhanceTelegram();
  document.getElementById('root')?.setAttribute('data-ready', 'true');

  if (window.innerWidth >= 768) {
    const [{ hydrateRoot }, { StrictMode, startTransition }, { MapHero }, { HeroFilm }] = await Promise.all([
      import('react-dom/client'),
      import('react'),
      import('./components/MapHero'),
      import('./components/HeroFilm'),
    ]);
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const island = (id: string, content: ReactNode) => {
      const node = document.getElementById(id);
      if (node) startTransition(() => { hydrateRoot(node, <StrictMode>{content}</StrictMode>); });
    };
    island('map-island', <MapHero />);
    await frame();
    island('film-island', <HeroFilm />);
  }
}

async function boot(): Promise<void> {
  const { offerReferralCapture } = await import('./refCapture');
  void offerReferralCapture();
  const path = window.location.pathname;
  if (normalizePath(path) === '/') {
    await hydrateHome();
    return;
  }
  const [{ ClientApp }, { startTransition, StrictMode }, { hydrateRoot, createRoot }, pageModules] = await Promise.all([
    import('./ClientApp'),
    import('react'),
    import('react-dom/client'),
    import('./components/Pages'),
  ]);
  const root = document.getElementById('root');
  if (!root) return;
  const app = (
    <StrictMode>
      <ClientApp path={path} pages={pageModules} />
    </StrictMode>
  );
  // The build prerenders the page, so it is hydrated - as a transition, which React splits into
  // small slices that never block a tap or a scroll. The dev server starts empty and renders.
  if (root.firstElementChild) startTransition(() => void hydrateRoot(root, app));
  else createRoot(root).render(app);
}

const ric = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
if (typeof ric.requestIdleCallback === 'function') {
  ric.requestIdleCallback(() => void boot(), { timeout: 4000 });
} else if (document.readyState === 'complete') {
  window.setTimeout(() => void boot(), 0);
} else {
  window.addEventListener('load', () => window.setTimeout(() => void boot(), 0), { once: true });
}
