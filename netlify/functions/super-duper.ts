import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureMigrated } from '../../api/src/app.ts';
import { userFromSession } from '../../api/src/lib/auth.ts';

/** Serves the owner page. Anonymous callers get 401. Any other signed-in account gets 403. */
export default async (req: Request) => {
  await ensureMigrated();
  const cookie = req.headers.get('cookie') ?? '';
  const match = /(?:^|; )stm_session=([^;]+)/.exec(cookie);
  const sessionId = match?.[1] ? decodeURIComponent(match[1]) : undefined;
  const user = await userFromSession(sessionId);
  if (!user?.superRoot) {
    const status = user ? 403 : 401;
    return new Response('<!doctype html><title>Not allowed</title><meta name="robots" content="noindex"><p>This owner area is closed.</p>', {
      status,
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' },
    });
  }
  const html = await spaShell();
  if (!html) return new Response('Super Duper is not built.', { status: 503 });
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
  });
};

async function spaShell(): Promise<string | null> {
  const candidates = [join(process.cwd(), 'dist', 'index.html'), join(process.cwd(), '..', '..', 'dist', 'index.html')];
  for (const path of candidates) {
    try {
      const html = await readFile(path, 'utf8');
      return html.replace(/<div id="root">[\s\S]*?<\/div>/, '<div id="root"></div>');
    } catch {
      // Try the next place the publish directory might sit.
    }
  }
  return null;
}
