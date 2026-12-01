import { PRICING } from './data/pricing';
import { API_URL } from './lib/api';

/** Reads ?ref= from the address the visitor opened. Does not store anything until they agree. */
export function referralCodeFromLocation(): string | null {
  const raw = new URLSearchParams(window.location.search).get('ref');
  if (!raw) return null;
  const code = raw.trim().toUpperCase().replace(/[^0-9A-Z]/g, '');
  return code.length >= 3 && code.length <= 16 ? code : null;
}

/**
 * The referral cookie is optional. A banner asks before POST /api/referrals/visit sets it.
 * No form element: the site CSP blocks form submission.
 */
export async function offerReferralCapture(): Promise<void> {
  const code = referralCodeFromLocation();
  if (!code || document.getElementById('ref-banner')) return;
  let saved: string | null = null;
  try {
    const res = await fetch(`${API_URL}/referrals/capture`, { credentials: 'include' });
    if (res.ok) {
      const data = (await res.json()) as { code?: string | null };
      saved = data.code ?? null;
    } else {
      return;
    }
  } catch {
    return;
  }
  if (saved && saved.toUpperCase() === code) return;

  const banner = document.createElement('div');
  banner.id = 'ref-banner';
  banner.className = 'ref-banner';
  banner.setAttribute('role', 'region');
  banner.setAttribute('aria-label', 'Referral link');
  const text = document.createElement('p');
  text.textContent =
    `This visit came from a referral link. Remember it for ${PRICING.referral.cookieDays} days so a new account can be attached to that person? The cookie stores the code only. You can also type the code when you create an account.`;
  const actions = document.createElement('div');
  actions.className = 'ref-banner-actions';
  const accept = document.createElement('button');
  accept.type = 'button';
  accept.className = 'btn btn-gold';
  accept.textContent = 'Remember this referral';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'btn btn-ghost';
  dismiss.textContent = 'Not now';
  accept.addEventListener('click', async () => {
    accept.disabled = true;
    try {
      await fetch(`${API_URL}/referrals/visit`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, countClick: true }),
      });
    } catch {
      /* The code is still in the address bar, so signup can use it. */
    }
    banner.remove();
  });
  dismiss.addEventListener('click', () => banner.remove());
  actions.append(accept, dismiss);
  banner.append(text, actions);
  document.body.append(banner);
}
