import { HomePage } from './components/HomePage';
import { normalizePath } from './routes';
import { useReady } from './useReady';

export type PagesModule = typeof import('./components/Pages');

/** Browser renderer: home stays lean; other route modules are fetched before hydration. */
export function ClientApp({ path, pages }: { path: string; pages?: PagesModule }) {
  useReady();
  const route = normalizePath(path);
  if (route === '/') return <HomePage />;
  if (!pages) return null;
  const RoutePage = pages.RoutePage;
  return <RoutePage path={route} />;
}
