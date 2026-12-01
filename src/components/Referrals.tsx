import { useEffect, useState } from 'react';
import { REFERRAL_PAGE } from '../data/referrals';
import { DEFAULT_SITE_URL } from '../data/site';
import { api, type ReferralDashboard, type ReferralPayout, type ReferralRow } from '../lib/api';
import { referralCodeFromLocation } from '../refCapture';

function euros(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'EUR' }).format(cents / 100);
}

export function Referrals() {
  const [ready, setReady] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [dash, setDash] = useState<ReferralDashboard | null>(null);
  const [rows, setRows] = useState<ReferralRow[]>([]);
  const [payouts, setPayouts] = useState<ReferralPayout[]>([]);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<'credit' | 'cash' | null>(null);
  const [rail, setRail] = useState<'stripe_balance' | 'days' | 'bank' | 'paypal' | 'crypto'>('stripe_balance');
  const [amount, setAmount] = useState('');
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const page = REFERRAL_PAGE;

  const load = async () => {
    const me = await api.me();
    setEmail(me.user?.email ?? null);
    if (!me.user) {
      setDash(null);
      return;
    }
    const [board, referred, history] = await Promise.all([
      api.referralMe(),
      api.referralReferred(),
      api.referralPayouts(),
    ]);
    setDash(board);
    setRows(referred.referred);
    setPayouts(history.payouts);
  };

  useEffect(() => {
    void load()
      .catch(() => undefined)
      .finally(() => setReady(true));
  }, []);

  const link = dash?.code ? `${DEFAULT_SITE_URL}/r/${dash.code}` : '';

  const copyLink = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(`${page.shareText} ${link}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const withdraw = async () => {
    if (!dash || !method) return;
    setBusy(true);
    setError(null);
    try {
      const amountCents = Math.round(Number(amount) * 100);
      if (method === 'cash' && detail.trim()) {
        await api.referralProfile({
          preferredMethod: 'cash',
          cashRail: rail === 'bank' || rail === 'paypal' || rail === 'crypto' ? rail : 'paypal',
          cashDetail: detail.trim(),
        });
      }
      await api.referralPayout({
        method,
        rail: method === 'credit' ? (rail === 'days' ? 'days' : 'stripe_balance') : rail === 'days' || rail === 'stripe_balance' ? 'paypal' : rail,
        amountCents,
        idempotencyKey: crypto.randomUUID().replace(/-/g, ''),
      });
      setAmount('');
      setDetail('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'payout_failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="referrals" className="section" aria-labelledby="referrals-title">
      <div className="wrap">
        <p className="eyebrow">{page.eyebrow}</p>
        <h1 id="referrals-title" className="section-title">
          {page.title}
        </h1>
        <p className="section-intro">{page.lead}</p>
        <p>
          <a className="btn btn-gold btn-lg" href={email ? '#your-link' : '/account'}>
            {email ? page.ctaSignedIn : page.ctaSignedOut}
          </a>
        </p>

        <h2>{page.stepsTitle}</h2>
        <ol className="referral-steps">
          {page.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>

        <h2>{page.earnTitle}</h2>
        <p>{page.earnIntro}</p>
        <table className="referral-table">
          <caption className="sr-only">{page.earnTitle}</caption>
          <thead>
            <tr>
              <th scope="col">Plan</th>
              <th scope="col">They pay</th>
              <th scope="col">You earn</th>
              <th scope="col">When</th>
            </tr>
          </thead>
          <tbody>
            {page.earnRows.map((row) => (
              <tr key={row.plan}>
                <th scope="row">{row.plan}</th>
                <td>{row.price}</td>
                <td>{row.earn}</td>
                <td>{row.when}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <h2>{page.paidTitle}</h2>
        <p>{page.paidBody}</p>

        <h2>{page.takeTitle}</h2>
        <p>{page.takeIntro}</p>
        <div className="referral-choice">
          <article>
            <h3>{page.creditTitle}</h3>
            <p>{page.creditBody}</p>
          </article>
          <article>
            <h3>{page.cashTitle}</h3>
            <p>{page.cashBody}</p>
          </article>
        </div>

        <h2>{page.rulesTitle}</h2>
        <ul>
          {page.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>

        <h2>{page.cookieTitle}</h2>
        <p>{page.cookieBody}</p>

        <h2 id="referral-terms">{page.termsTitle}</h2>
        <ul>
          {page.terms.map((term) => (
            <li key={term}>{term}</li>
          ))}
        </ul>

        <h2>{page.faqTitle}</h2>
        <div className="faq-list">
          {page.faq.map((item) => (
            <details key={item.q} className="faq-item">
              <summary>{item.q}</summary>
              <p className="faq-answer">{item.a}</p>
            </details>
          ))}
        </div>
        <p>{page.support}</p>

        {ready && email && dash ? (
          <div id="your-link" className="referral-dash">
            <h2>Your link</h2>
            <p>
              Signed in as <strong>{email}</strong>. Code <code>{dash.code}</code>
            </p>
            <p>
              <a href={link}>{link}</a>
            </p>
            <p className="plan-note">{page.shareText}</p>
            <button type="button" className="btn btn-gold" onClick={() => void copyLink()}>
              {copied ? 'Copied' : 'Copy link and share text'}
            </button>
            <h2>Your numbers</h2>
            <ul className="referral-numbers">
              <li>Clicks in the last month: {dash.clicks30d}</li>
              <li>Sign-ups: {dash.signups}</li>
              <li>Paying: {dash.paying}</li>
              <li>Active subscriptions: {dash.activeSubscriptions}</li>
              <li>Pending: {euros(dash.pendingCents)}</li>
              <li>Available: {euros(dash.availableCents)}</li>
              <li>Paid out: {euros(dash.paidCents)}</li>
              <li>Lifetime earned: {euros(dash.lifetimeCents)}</li>
            </ul>
            {dash.nextReleaseAt ? <p>Next release {new Date(dash.nextReleaseAt).toLocaleDateString()}</p> : null}
            <h2>People you referred</h2>
            {rows.length === 0 ? (
              <p>No sign-ups yet.</p>
            ) : (
              <table className="referral-table">
                <caption className="sr-only">People you referred</caption>
                <thead>
                  <tr>
                    <th scope="col">Account</th>
                    <th scope="col">Signed up</th>
                    <th scope="col">Plan</th>
                    <th scope="col">Status</th>
                    <th scope="col">Earned</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={`${row.emailMask}-${row.signedUpAt}`}>
                      <td>{row.emailMask}</td>
                      <td>{new Date(row.signedUpAt).toLocaleDateString()}</td>
                      <td>{row.plan ?? '—'}</td>
                      <td>{row.status}</td>
                      <td>{euros(row.earnedCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <h2>Withdraw</h2>
            <p>Pick one. Neither is selected for you.</p>
            <div className="referral-choice">
              <button type="button" className={method === 'credit' ? 'btn btn-gold' : 'btn btn-ghost'} onClick={() => setMethod('credit')}>
                Account credit
              </button>
              <button type="button" className={method === 'cash' ? 'btn btn-gold' : 'btn btn-ghost'} onClick={() => { setMethod('cash'); setRail('paypal'); }}>
                Cash
              </button>
            </div>
            {method ? (
              <div className="account-form">
                <label>
                  Amount in EUR
                  <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </label>
                {method === 'credit' ? (
                  <label>
                    Apply as
                    <select value={rail === 'days' ? 'days' : 'stripe_balance'} onChange={(e) => setRail(e.target.value === 'days' ? 'days' : 'stripe_balance')}>
                      <option value="stripe_balance">Stripe balance on the next invoice</option>
                      <option value="days">Extra days on a monthly plan</option>
                    </select>
                  </label>
                ) : (
                  <>
                    <label>
                      Pay to
                      <select value={rail === 'bank' || rail === 'crypto' ? rail : 'paypal'} onChange={(e) => setRail(e.target.value as 'bank' | 'paypal' | 'crypto')}>
                        <option value="bank">Bank or Wise</option>
                        <option value="paypal">PayPal</option>
                        <option value="crypto">Crypto address</option>
                      </select>
                    </label>
                    <label>
                      Details
                      <input value={detail} autoComplete="off" onChange={(e) => setDetail(e.target.value)} />
                    </label>
                    {dash.profile?.cashMask ? <p>Saved details: {dash.profile.cashMask}</p> : null}
                  </>
                )}
                <button type="button" className="btn btn-gold" disabled={busy} onClick={() => void withdraw()}>
                  Request withdrawal
                </button>
                {error ? <p className="form-error">{error}</p> : null}
              </div>
            ) : null}
            <h2>Payout history</h2>
            {payouts.length === 0 ? (
              <p>No withdrawals yet.</p>
            ) : (
              <ul>
                {payouts.map((row) => (
                  <li key={row.id}>
                    {euros(row.amountCents)} · {row.method} · {row.status}
                    {row.firstCash ? ' · first cash payout' : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function referralPrefill(): string {
  if (typeof window === 'undefined') return '';
  return referralCodeFromLocation() ?? '';
}
