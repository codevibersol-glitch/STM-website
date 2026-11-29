import { useEffect } from 'react';

/** Marks the root once this page's React tree has committed, so tests can tell hydration finished. */
export function useReady() {
  useEffect(() => {
    document.getElementById('root')?.setAttribute('data-ready', 'true');
  }, []);
}
