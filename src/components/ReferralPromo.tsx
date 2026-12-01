import { REFERRAL_PAGE } from '../data/referrals';
import { REFERRALS_PUBLIC } from '../lib/referralsFlag';

/** Home and pricing teaser. Absent from the HTML until the public flag is on. */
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
