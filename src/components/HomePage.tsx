import { SKIP_LINK } from '../data/copy';
import { Header } from './Header';
import { ReferralPromo } from './ReferralPromo';
import { Doors, FloatingTelegram, Footer, Hero } from './Sections';

/** The home page is small enough to stay in the initial client chunk. */
export function HomePage() {
  return (
    <>
      <a className="skip-link" href="#main">{SKIP_LINK}</a>
      <div id="header-island"><Header path="/" /></div>
      <main id="main" tabIndex={-1}>
        <Hero />
        <ReferralPromo />
        <Doors />
      </main>
      <Footer />
      <div id="telegram-island"><FloatingTelegram /></div>
    </>
  );
}
