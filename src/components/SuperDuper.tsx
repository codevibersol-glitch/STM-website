import { useEffect, useState } from 'react';
import { api, type SuperCustomer, type SuperCustomerRow, type SuperOverview, type SuperPayout } from '../lib/api';
import { NotFound } from '../NotFound';

function money(cents: number | null | undefined): string {
  const value = cents ?? 0;
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}€${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

const TABS = [
  ['overview', 'Overview'],
  ['customers', 'Customers'],
  ['players', 'Players and tool'],
  ['referrals', 'Referrals'],
  ['controls', 'Controls'],
  ['audit', 'Audit'],
] as const;

type DeskTab = (typeof TABS)[number][0];

function tabFromLocation(): DeskTab {
  if (typeof window === 'undefined') return 'overview';
  const name = window.location.hash.replace('#', '');
  return TABS.some((tab) => tab[0] === name) ? (name as DeskTab) : 'overview';
}

function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function SuperDuper() {
  const [data, setData] = useState<SuperOverview | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [days, setDays] = useState('7');
  const [plan, setPlan] = useState<'flex' | 'go' | 'founder'>('go');
  const [banner, setBanner] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [detail, setDetail] = useState<SuperCustomer | null>(null);
  const [picked, setPicked] = useState<SuperCustomerRow | null>(null);
  const [tab, setTab] = useState<DeskTab>(tabFromLocation);

  function chooseTab(next: DeskTab) {
    setTab(next);
    if (typeof window === 'undefined') return;
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${next}`);
  }

  useEffect(() => {
    const onHash = () => setTab(tabFromLocation());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const load = () => {
    setError('');
    api
      .superOverview()
      .then((next) => {
        setData(next);
        setBanner(next.ops.banner ?? '');
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : 'not_found';
        if (message === 'not_found' || message === 'http_404') setMissing(true);
        else setError(message);
      });
  };

  useEffect(() => {
    load();
  }, []);

  async function act(key: string, path: string, body: Record<string, unknown>) {
    if (pending !== key) {
      setPending(key);
      setNotice('');
      return;
    }
    setError('');
    try {
      const result = await api.superPost(path, body);
      setPending(null);
      if (typeof result.email === 'string') setNotice(`Support email: ${result.email}`);
      else if (typeof result.licenseKey === 'string') setNotice(`New license key: ${result.licenseKey}`);
      else setNotice('Saved.');
      if (picked) {
        const next = await api.superCustomer(picked.accountId).catch(() => null);
        setDetail(next);
      }
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'request_failed');
    }
  }

  if (missing) return <NotFound />;
  if (!data) {
    return (
      <section className="section">
        <div className="wrap">
          <p className="eyebrow">Super Duper</p>
          <h1 className="section-title">Opening the owner desk</h1>
          {error ? <p className="form-error">{error}</p> : <p className="section-intro">Checking the signed-in account.</p>}
        </div>
      </section>
    );
  }

  const creditManual = !data.ops.liveStripeCredit;

  return (
    <section className="section" aria-labelledby="super-title">
      <div className="wrap super-desk">
        <header className="section-head">
          <p className="eyebrow">Owner</p>
          <h1 id="super-title" className="section-title">Super Duper</h1>
          <p className="section-intro">This is the owner area. Lists use account ids. A change asks you to confirm before it is sent. Referrals are their own tab.</p>
        </header>
        {error ? <p className="form-error">{error}</p> : null}
        {notice ? <p className="super-notice">{notice}</p> : null}
        <div className="super-tabs" role="tablist" aria-label="Owner area">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" role="tab" id={`super-tab-${id}`} aria-selected={tab === id} aria-controls={`super-panel-${id}`} onClick={() => chooseTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {tab === 'overview' ? <div className="super-panel" role="tabpanel" id="super-panel-overview" aria-labelledby="super-tab-overview">
        <h2>Needs attention</h2>
        <ul className="plans super-stats">
          <li className="plan"><h3>Payouts to approve</h3><p className="plan-price">{data.attention.payoutsAwaitingApproval}</p></li>
          <li className="plan"><h3>Released today</h3><p className="plan-price">{data.attention.commissionsReleasedToday}</p></li>
          <li className="plan"><h3>Reversals today</h3><p className="plan-price">{data.attention.reversalsToday}</p></li>
          <li className="plan"><h3>Cash on hold</h3><p className="plan-price">{data.attention.cashHolds ?? 0}</p><p className="plan-note">Risk rules retry these. No approval is required.</p></li>
          <li className="plan"><h3>Paid, no commission</h3><p className="plan-price">{data.attention.missingCommissions ?? 0}</p><p className="plan-note">An attributed payment did not become a commission. Often a currency other than EUR.</p></li>
        </ul>
        <h2>Key numbers</h2>
        <ul className="plans super-stats">
          <li className="plan"><h3>Accounts</h3><p className="plan-price">{data.ops.accounts}</p></li>
          <li className="plan"><h3>Licenses</h3><p className="plan-price">{data.ops.licenses}</p></li>
          <li className="plan"><h3>Subscriptions</h3><p className="plan-price">{data.ops.subscriptions}</p></li>
          <li className="plan"><h3>Active now</h3><p className="plan-price">{data.players.activeNow}</p></li>
        </ul>
        <p>Stripe webhook last event: {data.ops.stripeLastEventAt ? when(data.ops.stripeLastEventAt) : 'No Stripe event has been recorded.'}</p>
        <h3>Recent payments</h3>
        <ul>
          {data.ops.recentPayments.map((row) => (
            <li key={`${row.at}-${row.plan}`}>{when(row.at)} · {row.plan} · {money(row.amountCents)} · {row.provider}</li>
          ))}
        </ul>
        <h3>Recent signups</h3>
        <ul>{data.ops.recentSignups.map((row) => <li key={row.accountId}>{when(row.at)} · {row.account}</li>)}</ul>
        </div> : null}

        {tab === 'customers' ? <div className="super-panel" role="tabpanel" id="super-panel-customers" aria-labelledby="super-tab-customers">
        <h2>Customers</h2>
        <div className="super-scroll">
          <table className="super-table">
            <thead>
              <tr>
                <th>Account</th><th>License</th><th>Status</th><th>Plan</th><th>Subscription</th><th>Expires</th><th>Devices</th><th>App</th><th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {data.customers.map((row) => (
                <tr key={row.accountId}>
                  <td><button type="button" className="linkish" onClick={() => void openCustomer(row)}>{row.account}</button></td>
                  <td>{row.license ?? '—'}</td>
                  <td>{row.licenseStatus}{row.online ? ' · online' : ''}</td>
                  <td>{row.plan ?? '—'}</td>
                  <td>{row.subscriptionStatus}</td>
                  <td>{when(row.expiresAt)}</td>
                  <td>{row.devices}</td>
                  <td>{row.appVersion ?? '—'}</td>
                  <td>{when(row.lastSeenAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {picked && detail ? (
          <article className="plan super-detail">
            <h3>Account {picked.account}</h3>
            <p>Email {detail.emailMasked}</p>
            <Confirm
              id={`reveal-${picked.accountId}`}
              pending={pending}
              label="Show email for support"
              onAsk={setPending}
              onRun={() => void act(`reveal-${picked.accountId}`, `/customers/${picked.accountId}`, { action: 'revealEmail' })}
            />
            {detail.presence.map((pulse) => (
              <p key={pulse.lastSeenAt}>
                {pulse.character ?? 'No character'} · {pulse.className ?? 'class unknown'} · level {pulse.level ?? '—'} · {pulse.zone ?? 'zone unknown'} · {pulse.quest ?? 'no quest'} · {pulse.xpPerHour ?? 0} XP/hour · {pulse.sessionMinutes ?? 0} min · {pulse.appVersion ?? 'no version'} · {pulse.gameRunning ? 'in game' : 'client idle'}
                {pulse.lastError ? ` · ${pulse.lastError}` : ''}
              </p>
            ))}
            <div className="super-actions">
              <label>Days <input value={days} onChange={(event) => setDays(event.target.value)} inputMode="numeric" /></label>
              <Confirm id="extend" pending={pending} label="Extend" onAsk={setPending} onRun={() => void act('extend', `/customers/${picked.accountId}`, { action: 'extend', days: Number(days) })} />
              <Confirm id="grant" pending={pending} label="Grant days" onAsk={setPending} onRun={() => void act('grant', `/customers/${picked.accountId}`, { action: 'grantDays', days: Number(days) })} />
              <label>
                Comp
                <select value={plan} onChange={(event) => setPlan(event.target.value as 'flex' | 'go' | 'founder')}>
                  <option value="flex">FLEX</option>
                  <option value="go">GO</option>
                  <option value="founder">Founder</option>
                </select>
              </label>
              <Confirm id="comp" pending={pending} label="Comp plan" onAsk={setPending} onRun={() => void act('comp', `/customers/${picked.accountId}`, { action: 'comp', plan })} />
              {detail.licenses.map((lic) => (
                <span key={lic.id} className="super-actions">
                  <Confirm id={`revoke-${lic.id}`} pending={pending} label={`Revoke ${lic.license ?? 'license'}`} onAsk={setPending} onRun={() => void act(`revoke-${lic.id}`, `/customers/${picked.accountId}`, { action: 'revoke', licenseId: lic.id })} />
                  <Confirm id={`reset-${lic.id}`} pending={pending} label="Reset license" onAsk={setPending} onRun={() => void act(`reset-${lic.id}`, `/customers/${picked.accountId}`, { action: 'resetLicense', licenseId: lic.id })} />
                  <Confirm id={`device-${lic.id}`} pending={pending} label="Reset activations" onAsk={setPending} onRun={() => void act(`device-${lic.id}`, `/customers/${picked.accountId}`, { action: 'resetActivations', licenseId: lic.id })} />
                </span>
              ))}
              <Confirm id="ban" pending={pending} label="Ban" onAsk={setPending} onRun={() => void act('ban', `/customers/${picked.accountId}`, { action: 'ban' })} />
              <Confirm id="unban" pending={pending} label="Unban" onAsk={setPending} onRun={() => void act('unban', `/customers/${picked.accountId}`, { action: 'unban' })} />
            </div>
            {detail.history.length ? (
              <ul className="super-history">
                {detail.history.slice(0, 8).map((row) => (
                  <li key={row.at}>{when(row.at)} · {row.character ?? '—'} · L{row.level ?? '—'} · {row.zone ?? '—'} · {row.appVersion ?? '—'}</li>
                ))}
              </ul>
            ) : <p>No play history stored for this account.</p>}
          </article>
        ) : null}
        </div> : null}

        {tab === 'players' ? <div className="super-panel" role="tabpanel" id="super-panel-players" aria-labelledby="super-tab-players">
        <h2>Players and the tool</h2>
        <ul className="plans super-stats">
          <li className="plan"><h3>Active now</h3><p className="plan-price">{data.players.activeNow}</p></li>
          <li className="plan"><h3>Sessions today</h3><p className="plan-price">{data.players.sessionsToday}</p></li>
          <li className="plan"><h3>Levels gained today</h3><p className="plan-price">{data.players.levelsGained}</p></li>
        </ul>
        <h3>Top errors</h3>
        {data.players.topErrors.length ? (
          <ul>{data.players.topErrors.map((row) => <li key={row.error}>{row.count} · {row.error}</li>)}</ul>
        ) : <p>No errors stored.</p>}
        <p className="plan-note">Not collected yet, so they are not shown: race, a grind or quest mode flag, deaths, stuck events, and crash reports. The heartbeat stores the latest error text only.</p>
        <div className="super-scroll">
          <table className="super-table">
            <thead><tr><th>Account</th><th>Character</th><th>Class</th><th>Level</th><th>Zone</th><th>Quest</th><th>XP/hour</th><th>Minutes</th><th>Version</th></tr></thead>
            <tbody>
              {data.players.online.map((row) => (
                <tr key={row.accountId}>
                  <td>{row.account}</td><td>{row.character ?? '—'}</td><td>{row.className ?? '—'}</td><td>{row.level ?? '—'}</td>
                  <td>{row.zone ?? '—'}</td><td>{row.quest ?? '—'}</td><td>{row.xpPerHour ?? '—'}</td><td>{row.sessionMinutes ?? '—'}</td><td>{row.appVersion ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </div> : null}

        {tab === 'referrals' ? <div className="super-panel" role="tabpanel" id="super-panel-referrals" aria-labelledby="super-tab-referrals">
        <h2>Referrals</h2>
        <p>{data.referrals.codes} codes · {data.referrals.attributions} attributions</p>
        <Confirm id="release" pending={pending} label="Release matured commissions" onAsk={setPending} onRun={() => void act('release', '/release', {})} />
        <div className="super-scroll">
          <table className="super-table">
            <thead><tr><th>Account</th><th>Code</th><th>Pending</th><th>Held</th><th>Available</th><th>Paid</th></tr></thead>
            <tbody>
              {data.referrals.referrers.map((row) => (
                <tr key={row.accountId}>
                  <td>{row.account}</td><td>{row.code}{row.disabled ? ' · off' : ''}</td>
                  <td>{money(row.pendingCents)}</td><td>{money(row.heldCents)}</td><td>{money(row.availableCents)}</td><td>{money(row.paidCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="super-notice">
          {creditManual
            ? 'Credit and cash are sent by Stripe only when REFERRALS_ALLOW_LIVE_STRIPE is on. While it is off, nothing is paid from here.'
            : 'Stripe is allowed to send EUR credit and Connect transfers. Holds retry on their own.'}
        </p>
        <label>Note or payment reference <input value={note} onChange={(event) => setNote(event.target.value)} /></label>
        <div className="super-scroll">
          <table className="super-table">
            <thead><tr><th>Account</th><th>Method</th><th>Amount</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {data.payouts.map((row) => (
                <PayoutRow key={row.id} row={row} pending={pending} note={note} onAsk={setPending} onRun={(key, body) => void act(key, `/payouts/${row.id}`, body)} />
              ))}
            </tbody>
          </table>
        </div>
        <h3>Commissions</h3>
        <div className="super-scroll">
          <table className="super-table">
            <thead><tr><th>Referrer</th><th>Referred</th><th>Plan</th><th>Status</th><th>Amount</th><th>Available</th></tr></thead>
            <tbody>
              {(data.referrals.commissions ?? []).map((row) => (
                <tr key={row.id}>
                  <td>{row.account}</td><td>{row.referred}</td><td>{row.plan}</td><td>{row.status}</td><td>{money(row.amountCents)}</td><td>{when(row.availableAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3>Cash on hold</h3>
        <div className="super-scroll">
          <table className="super-table">
            <thead><tr><th>Account</th><th>Amount</th><th>Reason</th></tr></thead>
            <tbody>
              {data.payouts.filter((row) => row.status === 'held').map((row) => (
                <tr key={row.id}><td>{row.account}</td><td>{money(row.amountCents)}</td><td>{row.holdReason ?? row.failureReason ?? 'risk'}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3>Connect</h3>
        {(data.referrals.connect ?? []).length ? (
          <ul>
            {(data.referrals.connect ?? []).map((row) => (
              <li key={row.accountId}>{row.account} · {row.connected ? 'account linked' : 'no Connect account'} · {row.payoutsEnabled ? 'payouts on' : 'payouts off'}{row.rail ? ` · ${row.rail}` : ''}</li>
            ))}
          </ul>
        ) : <p>No Connect profiles yet.</p>}
        </div> : null}

        {tab === 'controls' ? <div className="super-panel" role="tabpanel" id="super-panel-controls" aria-labelledby="super-tab-controls">
        <h2>Controls</h2>
        <p>
          {data.ops.hostReferralsEnabled
            ? data.ops.referralsHeldOff
              ? 'Referrals are switched off in the database. The host flag is still on.'
              : 'Referrals are on.'
            : 'The host flag REFERRALS_ENABLED is off. The database switch cannot turn the program on until that flag is set and the site is rebuilt for the public pages.'}
        </p>
        <Confirm
          id="referrals-toggle"
          pending={pending}
          label={data.ops.referralsHeldOff ? 'Turn referrals on' : 'Turn referrals off'}
          onAsk={setPending}
          onRun={() => void act('referrals-toggle', '/settings', { referralsOff: !data.ops.referralsHeldOff })}
        />
        <label>Maintenance banner <input value={banner} onChange={(event) => setBanner(event.target.value)} maxLength={180} /></label>
        <Confirm id="banner" pending={pending} label="Save banner" onAsk={setPending} onRun={() => void act('banner', '/settings', { banner })} />
        <label>Announcement <input value={announcement} onChange={(event) => setAnnouncement(event.target.value)} maxLength={280} /></label>
        <Confirm id="announce" pending={pending} label="Publish announcement" onAsk={setPending} onRun={() => void act('announce', '/settings', { announcement })} />
        <ul>
          {data.ops.announcements.map((item) => (
            <li key={item.id}>
              {item.active ? 'Live' : 'Archived'} · {item.body}
              {item.active ? <Confirm id={`ann-${item.id}`} pending={pending} label="Archive" onAsk={setPending} onRun={() => void act(`ann-${item.id}`, '/settings', { archiveAnnouncementId: item.id })} /> : null}
            </li>
          ))}
        </ul>

        <h2>Not on this desk yet</h2>
        <ul className="plans">
          <li className="plan"><h3>Refund from this screen</h3><p className="plan-note">Not built yet.</p></li>
          <li className="plan"><h3>Push a build to one account</h3><p className="plan-note">Not built yet.</p></li>
        </ul>
        </div> : null}

        {tab === 'audit' ? <div className="super-panel" role="tabpanel" id="super-panel-audit" aria-labelledby="super-tab-audit">
        <h2>Audit</h2>
        <ul className="super-history">
          {data.audit.map((row) => (
            <li key={`${row.at}-${row.action}-${row.entityId}`}>{when(row.at)} · {row.actor} · {row.action} · {row.entityType}</li>
          ))}
        </ul>
        </div> : null}
      </div>
    </section>
  );

  async function openCustomer(row: SuperCustomerRow) {
    setPicked(row);
    setDetail(null);
    setNotice('');
    try {
      setDetail(await api.superCustomer(row.accountId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'not_found');
    }
  }
}

function Confirm({
  id,
  pending,
  label,
  onAsk,
  onRun,
}: {
  id: string;
  pending: string | null;
  label: string;
  onAsk: (id: string | null) => void;
  onRun: () => void;
}) {
  if (pending !== id) {
    return <button type="button" className="btn btn-sm" onClick={() => onAsk(id)}>{label}</button>;
  }
  return (
    <span className="super-confirm">
      <button type="button" className="btn btn-gold btn-sm" onClick={onRun}>Confirm {label}</button>
      <button type="button" className="btn btn-sm" onClick={() => onAsk(null)}>Cancel</button>
    </span>
  );
}

function PayoutRow({
  row,
  pending,
  note,
  onAsk,
  onRun,
}: {
  row: SuperPayout;
  pending: string | null;
  note: string;
  onAsk: (id: string | null) => void;
  onRun: (key: string, body: Record<string, unknown>) => void;
}) {
  return (
    <tr>
      <td>{row.account}{row.firstCash ? ' · first cash' : ''}</td>
      <td>{row.method} · {row.rail}</td>
      <td>{money(row.amountCents)}</td>
      <td>{row.status}</td>
      <td className="super-actions">
        {row.status === 'requested' ? <Confirm id={`ok-${row.id}`} pending={pending} label="Approve" onAsk={onAsk} onRun={() => onRun(`ok-${row.id}`, { action: 'approve' })} /> : null}
        {row.method === 'cash' && row.status !== 'paid' && row.status !== 'failed' ? (
          <Confirm id={`paid-${row.id}`} pending={pending} label="Mark paid" onAsk={onAsk} onRun={() => onRun(`paid-${row.id}`, { action: 'paid', note })} />
        ) : null}
        {row.status === 'held' ? <span>Held: {row.holdReason ?? 'risk'}. Retries automatically.</span> : null}
        {row.status !== 'paid' && row.status !== 'failed' ? (
          <Confirm id={`no-${row.id}`} pending={pending} label="Reject" onAsk={onAsk} onRun={() => onRun(`no-${row.id}`, { action: 'reject', note: note || 'rejected' })} />
        ) : null}
      </td>
    </tr>
  );
}
