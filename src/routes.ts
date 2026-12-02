import { SITE_DESCRIPTION, SITE_TITLE } from './data/site.ts';

/** Routes the site actually ships. The client and the prerender must agree on these. */
export const ROUTES = ['/', '/play', '/talents', '/new', '/builder', '/characters', '/results', '/pricing', '/account', '/faq', '/guide', '/install', '/referrals', '/terms', '/privacy', '/login'] as const;

export type RoutePath = (typeof ROUTES)[number];

export interface RouteMeta {
  path: RoutePath;
  title: string;
  description: string;
  indexable: boolean;
  priority: number;
}

/** One source for document metadata, canonicals, structured data and the sitemap. */
export const ROUTE_META: readonly RouteMeta[] = [
  { path: '/', title: SITE_TITLE, description: SITE_DESCRIPTION, indexable: true, priority: 1 },
  {
    path: '/play',
    title: 'How STM Works: WoW Accessibility Addon | STM',
    description: 'See how STM plays WoW Forever: route planning, scoring, danger maps, the dashboard, fight reviews and Telegram control.',
    indexable: true,
    priority: 0.8,
  },
  {
    path: '/talents',
    title: 'WoW: Forever Talent Calculator | STM',
    description: 'Build and share WoW Forever talent plans for all nine classes, with the leveling orders players save most often.',
    indexable: true,
    priority: 0.8,
  },
  {
    path: '/new',
    title: 'STM Updates: Auto Talents, Installer and Routes | STM',
    description: 'The latest STM update for WoW Forever: automatic talents, the plan builder, Windows installer, routes and profession pairs.',
    indexable: true,
    priority: 0.7,
  },
  {
    path: '/builder',
    title: 'STM Fighter Builder: Warrior and Rogue | STM',
    description: 'Turn a free warrior or rogue figure and name a vanilla armour set. The figure is not a World of Warcraft model.',
    indexable: true,
    priority: 0.6,
  },
  {
    path: '/characters',
    title: 'STM Character Dashboard: Gear, Talents and Spells | STM',
    description: 'See gear, talents and spells on the STM dashboard, with sample character models and a live-style leveling view.',
    indexable: true,
    priority: 0.6,
  },
  {
    path: '/results',
    title: 'STM Measured Leveling Results | STM',
    description: 'Measured STM results for WoW Forever: XP per hour, hours of play, kills and analysed deaths, with sources.',
    indexable: true,
    priority: 0.8,
  },
  {
    path: '/pricing',
    title: 'STM Pricing: FLEX, GO and Founder | STM',
    description: 'Compare STM plans: FLEX for grinding, GO for full access and Founder for lifetime access. Pay with card or crypto.',
    indexable: true,
    priority: 0.9,
  },
  {
    path: '/account',
    title: 'STM Account and License Key | STM',
    description: 'Create an STM account, pay with card or crypto, and copy your license key.',
    indexable: false,
    priority: 0,
  },
  {
    path: '/faq',
    title: 'STM FAQ: Accessibility, Gameplay and Account Risk | STM',
    description: 'Answers about the STM accessibility addon, how it plays, what it costs, buying, setup and account risk.',
    indexable: true,
    priority: 0.8,
  },
  {
    path: '/guide',
    title: 'STM Guide: WoW Accessibility and Setup | STM',
    description: 'Who STM is for, how it plays WoW Forever, how to install it, and how the accessibility addon and leveling tool helps.',
    indexable: true,
    priority: 0.8,
  },
  {
    path: '/install',
    title: 'Install STM on Windows: Setup and First Launch | STM',
    description: 'Install STM-Setup.exe on Windows, including the unsigned-publisher warning, administrator rights and first launch.',
    indexable: true,
    priority: 0.8,
  },
  {
    path: '/referrals',
    title: 'STM Referral Program | STM',
    description: 'Refer a new STM account and earn a share of FLEX, GO and Founder payments for as long as they stay subscribed.',
    indexable: true,
    priority: 0.6,
  },
  {
    path: '/terms',
    title: 'STM Referral Terms | STM',
    description: 'The STM referral program terms: rate, hold, credit, cash, and the rules for a new account.',
    indexable: true,
    priority: 0.3,
  },
  {
    path: '/privacy',
    title: 'STM Privacy | STM',
    description: 'What an STM account stores, and the optional referral cookie that is set only after you agree.',
    indexable: true,
    priority: 0.3,
  },
  {
    path: '/login',
    title: 'STM Sign In | STM',
    description: 'Sign in to an STM account, or create one, to copy a key and manage a plan.',
    indexable: false,
    priority: 0,
  },
] as const satisfies readonly RouteMeta[];

export const INDEXABLE_ROUTES: readonly RouteMeta[] = ROUTE_META.filter((route) => route.indexable);

export function routeMeta(path: string): RouteMeta {
  const normalized = normalizePath(path);
  return ROUTE_META.find((route) => route.path === normalized) ?? ROUTE_META[0]!;
}

/**
 * The address the browser is on, reduced to a route.
 * Netlify serves `/builder` and `/builder.html` as the same file, so both have to hydrate as the builder.
 */
export function normalizePath(path: string): string {
  const bare = path.split('?')[0]?.split('#')[0] ?? '/';
  let p = bare.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

export function isRoute(path: string): path is RoutePath {
  return (ROUTES as readonly string[]).includes(normalizePath(path));
}
