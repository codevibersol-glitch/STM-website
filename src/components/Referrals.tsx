import { useEffect, useState } from 'react';
import { REFERRAL_PAGE } from '../data/referrals';
import { DEFAULT_SITE_URL } from '../data/site';
import { api, type ReferralDashboard, type ReferralPayout, type ReferralRow } from '../lib/api';
import { referralCodeFromLocation } from '../refCapture';
import { Icon } from './Icon';

function euros(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'EUR' }).format(cents / 100);
}

function formatDay(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));
}

const cashSetupMessage = 'Cash payouts are being set up, try again soon; credit works now';

function payoutMessage(err: unknown): string {
  const code = err instanceof Error ? err.message : 'payout_failed';
  if (code === 'connect_failed' || code === 'connect_not_ready') return cashSetupMessage;
  if (code === 'stripe_live_blocked') return 'Not live yet. Stripe payouts are off, and nothing was saved.';
  return code;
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
  const [rail, setRail] = useState<'stripe_balance' | 'days' | 'stripe_connect'>('stripe_balance');
  const [amount, setAmount] = useState('');
  const [partial, setPartial] = useState(false);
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
      const amountCents = partial ? Math.round(Number(amount) * 100) : dash.availableCents;
      await api.referralPayout({
        method,
        rail: method === 'credit' ? (rail === 'days' ? 'days' : 'stripe_balance') : 'stripe_connect',
        amountCents,
        idempotencyKey: crypto.randomUUID().replace(/-/g, ''),
      });
      setAmount('');
      setPartial(false);
      await load();
    } catch (err) {
      setError(payoutMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="referral-page">
      <section id="referrals" className="referral-hero" aria-labelledby="referrals-title">
        <div className="wrap">
          <p className="eyebrow">{page.eyebrow}</p>
          <h1 id="referrals-title" className="section-title">
            {page.title}
          </h1>
          <p className="section-intro">{page.lead}</p>
          <p className="referral-hero-cta">
            {ready && email && link ? (
              <button type="button" className="btn btn-gold btn-lg" onClick={() => void copyLink()}>
                {copied ? 'Copied' : page.ctaSignedIn}
              </button>
            ) : (
              <a className="btn btn-gold btn-lg" href="/account">
                {page.ctaSignedOut}
              </a>
            )}
          </p>
        </div>
      </section>

      <section className="section" aria-labelledby="referral-steps-title">
        <div className="wrap">
          <h2 id="referral-steps-title" className="section-title">
            {page.stepsTitle}
          </h2>
          <ol className="referral-steps">
            {page.steps.map((step) => (
              <li key={step.title} className="plan">
                <span className="referral-step-icon" aria-hidden="true">
                  <Icon name={step.icon} />
                </span>
                <h3>{step.title}</h3>
                <p className="plan-note">{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="section" aria-labelledby="referral-earn-title">
        <div className="wrap">
          <h2 id="referral-earn-title" className="section-title">
            {page.earnTitle}
          </h2>
          <p className="section-intro">{page.earnIntro}</p>
          <ul className="plans referral-earn">
            {page.earnRows.map((row) => (
              <li key={row.plan} className={row.plan === 'GO' ? 'plan plan-highlight' : 'plan'}>
                <h3>{row.plan}</h3>
                <p className="plan-when">They pay {row.price}</p>
                <p className="plan-price">{row.earn}</p>
                <p className="plan-billing">{row.when}</p>
              </li>
            ))}
          </ul>
          <p className="referral-example">
            <strong>
              {page.exampleTitle} = {page.exampleEarn}
            </strong>{' '}
            {page.exampleNote}
          </p>
          <p>{page.paidBody}</p>
        </div>
      </section>

      <section className="section" aria-labelledby="referral-payout-title">
        <div className="wrap">
          <h2 id="referral-payout-title" className="section-title">
            {page.takeTitle}
          </h2>
          <p className="section-intro">{page.takeIntro}</p>
          <div className="referral-pay">
            <article className="plan">
              <h3>{page.creditTitle}</h3>
              <p className="plan-note">{page.creditBody}</p>
            </article>
            <article className="plan plan-highlight">
              <h3>{page.cashTitle}</h3>
              <p className="plan-note">{page.cashBody}</p>
            </article>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="referral-rules-title">
        <div className="wrap">
          <h2 id="referral-rules-title" className="section-title">
            {page.rulesTitle}
          </h2>
          <ul className="referral-rules">
            {page.rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
          <div className="faq">
            <details>
              <summary>
                <span>{page.cookieTitle}</span>
                <Icon name="chevron" className="icon faq-marker" />
              </summary>
              <p className="faq-answer">{page.cookieBody}</p>
            </details>
            <details id="referral-terms">
              <summary>
                <span>{page.termsTitle}</span>
                <Icon name="chevron" className="icon faq-marker" />
              </summary>
              <ul>
                {page.terms.map((term) => (
                  <li key={term}>{term}</li>
                ))}
              </ul>
            </details>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="referral-faq-title">
        <div className="wrap">
          <h2 id="referral-faq-title" className="section-title">
            {page.faqTitle}
          </h2>
          <div className="faq">
            {page.faq.map((item) => (
              <details key={item.q}>
                <summary>
                  <span>{item.q}</span>
                  <Icon name="chevron" className="icon faq-marker" />
                </summary>
                <p className="faq-answer">{item.a}</p>
              </details>
            ))}
          </div>
          <p className="section-intro">{page.support}</p>
        </div>
      </section>

      {ready && email && dash ? (
        <section id="your-link" className="section referral-dash" aria-labelledby="your-link-title">
          <div className="wrap">
            <h2 id="your-link-title" className="section-title">
              Your link
            </h2>
            <p className="section-intro">
              Signed in as <strong>{email}</strong>
            </p>
            <article className="plan plan-highlight referral-link-card">
              <p className="plan-when">Your code</p>
              <p className="plan-price">{dash.code}</p>
              <p>
                <a href={link}>{link}</a>
              </p>
              <p className="plan-note">{page.shareText}</p>
              <button type="button" className="btn btn-gold" onClick={() => void copyLink()}>
                {copied ? 'Copied' : page.ctaSignedIn}
              </button>
            </article>
            <ul className="referral-stats">
              <li className="plan"><span>Clicks</span> <strong>{dash.clicks30d}</strong></li>
              <li className="plan"><span>Sign-ups</span> <strong>{dash.signups}</strong></li>
              <li className="plan"><span>Paying</span> <strong>{dash.paying}</strong></li>
              <li className="plan"><span>Pending</span> <strong>{euros(dash.pendingCents)}</strong></li>
              <li className="plan"><span>Available</span> <strong>{euros(dash.availableCents)}</strong></li>
              <li className="plan"><span>Paid out</span> <strong>{euros(dash.paidCents)}</strong></li>
            </ul>
            {dash.nextReleaseAt ? <p>Next release {formatDay(dash.nextReleaseAt)}</p> : null}

            <h2 className="section-title">People you referred</h2>
            {rows.length === 0 ? (
              <p>No sign-ups yet.</p>
            ) : (
              <div className="referral-table-wrap">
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
                        <td>{formatDay(row.signedUpAt)}</td>
                        <td>{row.plan ?? '—'}</td>
                        <td>{row.status}</td>
                        <td>{euros(row.earnedCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <h2 className="section-title">Withdraw</h2>
            <p className="section-intro">Pick one. Neither is selected for you.</p>
            <div className="referral-pay">
              <button type="button" className={method === 'credit' ? 'plan plan-highlight' : 'plan'} onClick={() => { setMethod('credit'); setPartial(false); setAmount(''); }}>
                <h3>{page.creditTitle}</h3>
                <p className="plan-note">From the credit minimum. Applied to a later invoice, or as extra days.</p>
              </button>
              <button type="button" className={method === 'cash' ? 'plan plan-highlight' : 'plan'} onClick={() => { setMethod('cash'); setRail('stripe_connect'); setPartial(false); setAmount(''); }}>
                <h3>{page.cashTitle}</h3>
                <p className="plan-note">From the cash minimum. Stripe sends it in EUR to your connected account.</p>
              </button>
            </div>
            {method ? (
              <div className="account-form referral-withdraw">
                {(() => {
                  const minCents = method === 'cash' ? dash.minimums.cashCents : dash.minimums.creditCents;
                  const available = dash.availableCents;
                  const typed = Math.round(Number(amount) * 100);
                  const short = available < minCents;
                  const partialBad = partial && (!Number.isFinite(typed) || typed < minCents || typed > available);
                  const blocked = short || partialBad;
                  return (
                    <>
                      <p>
                        Withdraw all {euros(available)}.
                        {short ? ` You need ${euros(minCents - available)} more for ${method === 'cash' ? 'cash' : 'credit'}.` : ''}
                      </p>
                      <label className="check-row">
                        <input type="checkbox" checked={partial} onChange={(e) => { setPartial(e.target.checked); if (!e.target.checked) setAmount(''); }} />
                        Withdraw a smaller amount
                      </label>
                      {partial ? (
                        <label>
                          Partial amount in EUR
                          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                        </label>
                      ) : null}
                      {method === 'credit' ? (
                        <label>
                          Apply as
                          <select value={rail === 'days' ? 'days' : 'stripe_balance'} onChange={(e) => setRail(e.target.value === 'days' ? 'days' : 'stripe_balance')}>
                            <option value="stripe_balance">Stripe balance on the next invoice</option>
                            <option value="days">Extra days on a monthly plan</option>
                          </select>
                        </label>
                      ) : dash.connect?.payoutsEnabled ? (
                        <p className="plan-note">Cash is sent in EUR to your Stripe account.</p>
                      ) : (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            void api.referralConnect().then((res) => {
                              window.location.href = res.url;
                            }).catch((err: unknown) => setError(payoutMessage(err)));
                          }}
                        >
                          Set up cash payouts
                        </button>
                      )}
                      <button type="button" className="btn btn-gold" disabled={busy || blocked} onClick={() => void withdraw()}>
                        {partial ? 'Request withdrawal' : 'Withdraw all'}
                      </button>
                      {error ? <p className="form-error">{error}</p> : null}
                    </>
                  );
                })()}
              </div>
            ) : null}
            {payouts.length > 0 ? (
              <ul className="referral-history">
                {payouts.map((row) => (
                  <li key={row.id}>
                    {euros(row.amountCents)} · {row.method} · {row.status}
                    {row.firstCash ? ' · first cash payout' : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No withdrawals yet.</p>
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function referralPrefill(): string {
  if (typeof window === 'undefined') return '';
  return referralCodeFromLocation() ?? '';
}
