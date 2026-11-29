import { RoutePage } from './components/Pages';
import { HomePage } from './components/HomePage';
import { normalizePath } from './routes';
import { useReady } from './useReady';

// Scroll reveals ([data-reveal]) are pure CSS scroll-driven animations - see index.css.

export interface AppProps {
  /** The page being rendered: "/" for the home page, or one of the section routes. */
  path?: string;
}

/** Server/test renderer. The browser uses ClientApp so other routes stay out of the home bundle. */
export function App({ path = '/' }: AppProps) {
  useReady();
  const route = normalizePath(path);
  return route === '/' ? <HomePage /> : <RoutePage path={route} />;
}
