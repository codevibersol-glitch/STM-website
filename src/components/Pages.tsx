import type { ReactNode } from 'react';
import { Account } from './Account';
import { SuperDuper } from './SuperDuper';
import { Referrals } from './Referrals';
import { ForeverPlanner } from './ForeverPlanner';
import { HowItWorks } from './HowItWorks';
import { InstallGuide } from './InstallGuide';
import { Characters, Commitment, Faq, Features, Feedback, Fighter, FloatingTelegram, Footer, Gallery, How, Pricing, Results, TimeBack, Versions, Who } from './Sections';
import { WhatsNew } from './WhatsNew';
import { Header } from './Header';
import { Tabs } from './Tabs';
import { FOOTER, GUIDE_COPY, SKIP_LINK } from '../data/copy';
import { REFERRAL_PAGE } from '../data/referrals';
import { RISK_ANSWER } from '../data/site';
import { SHOTS } from '../data/shots';
import { normalizePath } from '../routes';

/** The frame every page shares: skip link, the same site nav, main, footer. */
export function PageShell({ path, children }: { path: string; children: ReactNode }) {
  return (
    <>
      <a className="skip-link" href="#main">
        {SKIP_LINK}
      </a>
      <Header homeHref="/" path={path} />
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <Footer />
      <FloatingTelegram />
    </>
  );
}

/** The six working models, on their own page. */
export function PlayPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <HowItWorks />
    </PageShell>
  );
}

/** WoW Forever talent calculator for all nine classes. */
export function TalentsPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <section id="talents" className="section" aria-labelledby="talents-title">
        <div className="wrap">
          <p className="eyebrow">Talents</p>
          <h1 id="talents-title" className="section-title">
            WoW Forever talent calculator
          </h1>
          <p className="section-intro">
            Spend points for every class, on Horde and Alliance. The row rules and the point cap are the ones in the Forever client. A link shares the build. Leveling orders are the plans people saved most often, not a measured route.
          </p>
          <ForeverPlanner />
        </div>
      </section>
    </PageShell>
  );
}

/** The desktop update, as a quest log. */
export function NewPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <WhatsNew />
    </PageShell>
  );
}

/** How to run STM-Setup.exe past the unsigned-publisher warning. */
export function InstallPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <InstallGuide />
    </PageShell>
  );
}

/** The fighter builder, on its own page: the whole build-your-fighter flow. */
export function BuilderPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <Fighter />
    </PageShell>
  );
}

/** The character models, on their own page: gear, talents and spells on the dashboard. */
export function CharactersPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <Characters />
    </PageShell>
  );
}

/** The buying plans, on their own page. */
export function PricingPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <Pricing />
    </PageShell>
  );
}

/** The referral program, public, with a signed-in dashboard after load. */
export function ReferralsPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <Referrals />
    </PageShell>
  );
}

/** Program terms, including how a saved referral code is chosen. */
export function TermsPage({ path }: { path: string }) {
  const page = REFERRAL_PAGE;
  return (
    <PageShell path={path}>
      <section id="terms" className="section">
        <div className="wrap">
          <h1 id="terms-title" className="section-title">Terms</h1>
          <p className="section-intro">{page.lead}</p>
          <ul>
            {page.terms.map((term) => (
              <li key={term}>{term}</li>
            ))}
          </ul>
          <p>{page.cookieBody}</p>
          <p>{RISK_ANSWER}</p>
        </div>
      </section>
    </PageShell>
  );
}

/** What the account and the optional referral cookie store. */
export function PrivacyPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <section id="privacy" className="section">
        <div className="wrap">
          <h1 id="privacy-title" className="section-title">Privacy</h1>
          <p>{FOOTER.privacy}</p>
        </div>
      </section>
    </PageShell>
  );
}

/** Account, billing and license key. */
export function AccountPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <Account />
    </PageShell>
  );
}

/** The questions and answers, on their own page. */
export function FaqPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <Faq />
    </PageShell>
  );
}

/** The measured results, on their own page. */
export function ResultsPage({ path }: { path: string }) {
  return (
    <PageShell path={path}>
      <Results />
      <TimeBack />
    </PageShell>
  );
}

/** Who it is for, the versions, the pictures and the feedback template. */
export function GuidePage({ path }: { path: string }) {
  const tabs = [
    { id: 'guide-versions', label: 'Versions', panel: <Versions /> },
    { id: 'guide-install', label: 'Install', panel: <InstallGuide standalone={false} /> },
    { id: 'guide-who', label: 'Who', panel: <Who /> },
    { id: 'guide-how', label: 'How', panel: <How /> },
    { id: 'guide-features', label: 'Features', panel: <Features /> },
    ...(SHOTS.length > 0 ? [{ id: 'guide-pictures', label: 'Pictures', panel: <Gallery /> }] : []),
    { id: 'guide-commitment', label: 'Commitment', panel: <Commitment /> },
    { id: 'guide-feedback', label: 'Feedback', panel: <Feedback /> },
  ];
  return (
    <PageShell path={path}>
      <section className="section section-tight" aria-labelledby="guide-title">
        <div className="wrap">
          <header className="section-head">
            <p className="eyebrow">{GUIDE_COPY.eyebrow}</p>
            <h1 id="guide-title" className="section-title">{GUIDE_COPY.title}</h1>
            <p className="section-intro">{GUIDE_COPY.intro}</p>
          </header>
          <Tabs label="The guide" tabs={tabs} />
        </div>
      </section>
    </PageShell>
  );
}

/** The client and server use the same route map; only the client loads this module on demand. */
export function RoutePage({ path }: { path: string }) {
  const route = normalizePath(path);
  if (route === '/play') return <PlayPage path={route} />;
  if (route === '/talents') return <TalentsPage path={route} />;
  if (route === '/new') return <NewPage path={route} />;
  if (route === '/install') return <InstallPage path={route} />;
  if (route === '/builder') return <BuilderPage path={route} />;
  if (route === '/characters') return <CharactersPage path={route} />;
  if (route === '/pricing') return <PricingPage path={route} />;
  if (route === '/account' || route === '/login') return <AccountPage path={route} />;
  if (route === '/referrals') return <ReferralsPage path={route} />;
  if (route === '/terms') return <TermsPage path={route} />;
  if (route === '/privacy') return <PrivacyPage path={route} />;
  if (route === '/super-duper') {
    return (
      <PageShell path={route}>
        <SuperDuper />
      </PageShell>
    );
  }
  if (route === '/faq') return <FaqPage path={route} />;
  if (route === '/results') return <ResultsPage path={route} />;
  if (route === '/guide') return <GuidePage path={route} />;
  return <PlayPage path="/play" />;
}
