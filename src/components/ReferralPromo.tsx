import { REFERRAL_PAGE } from '../data/referrals';
import { REFERRALS_PUBLIC } from '../lib/referralsFlag';
import { Icon } from './Icon';

/** Pricing-page teaser. Absent from the HTML until the public flag is on. */
export function ReferralPromo() {
  if (!REFERRALS_PUBLIC) return null;
  const page = REFERRAL_PAGE;
  return (
    <aside className="referral-promo" aria-labelledby="referral-promo-title">
      <p className="eyebrow">{page.eyebrow}</p>
      <h2 id="referral-promo-title">{page.promoTitle}</h2>
      <p>{page.promoText}</p>
      <a className="btn btn-gold" href="/referrals">
        {page.promoCta}
      </a>
    </aside>
  );
}

/** The one home-page referral section. No banner above it. */
export function HomeReferral() {
  if (!REFERRALS_PUBLIC) return null;
  const page = REFERRAL_PAGE;
  return (
    <section id="refer-home" className="section" aria-labelledby="refer-home-title">
      <div className="wrap">
        <header className="section-head">
          <p className="eyebrow">{page.eyebrow}</p>
          <h2 id="refer-home-title" className="section-title">
            {page.homeTitle}
          </h2>
          <p className="section-intro">{page.homeLead}</p>
        </header>
        <ol className="referral-steps">
          {page.homeSteps.map((step) => (
            <li key={step.title} className="plan">
              <span className="referral-step-icon" aria-hidden="true">
                <Icon name={step.icon} />
              </span>
              <h3>{step.title}</h3>
              <p className="plan-note">{step.text}</p>
            </li>
          ))}
        </ol>
        <h3 className="refer-home-earn">{page.earnTitle}</h3>
        <ul className="plans referral-earn">
          {page.earnRows.map((row) => (
            <li key={row.plan} className={row.plan === 'GO' ? 'plan plan-highlight' : 'plan'}>
              <h3>{row.plan}</h3>
              <p className="plan-price">
                {row.earn}
                <span className="plan-billing">{row.plan === 'Founder' ? 'once' : 'a month'}</span>
              </p>
              <p className="plan-note">{row.when}</p>
            </li>
          ))}
        </ul>
        <p className="referral-example">{page.homePayout}</p>
        <p className="referral-hero-cta">
          <a className="btn btn-gold btn-lg" href="/referrals">
            {page.homeCta}
          </a>
        </p>
      </div>
    </section>
  );
}
