/** stm-api base URL. Production uses the same-origin Netlify Function; local dev can override it. */
export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ||
  (import.meta.env.DEV ? 'http://localhost:8787' : '/api');

export type PlanId = 'flex' | 'go' | 'founder';
export type CryptoAsset = 'btc' | 'eth' | 'bnb' | 'sol';

export type Entitlement = {
  active: boolean;
  plan: PlanId | 'trial' | null;
  planName: string | null;
  status: string;
  currentPeriodEnd: string | null;
  licenseKey: string | null;
};

export type MeResponse = {
  user: { id: string; email: string; admin?: boolean } | null;
  entitlement: Entitlement | null;
};

export type CryptoAssetMeta = {
  label: string;
  network: string;
  send: string;
  warning: string;
};

export type CryptoCheckout = {
  paymentId: string;
  reference: string;
  plan: PlanId;
  amountCents: number;
  currency: string;
  status: string;
  preferredAsset?: string;
  wallets: { btc: string; eth: string; bnb: string; sol: string };
  periodDays: number | null;
  expiresAt?: string | null;
  assetMeta?: CryptoAssetMeta;
  note?: string;
  url?: string;
  mock?: boolean;
  licenseKey?: string;
};

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `http_${res.status}`);
  return data;
}

export const api = {
  me: () => req<MeResponse>('/auth/me'),
  register: (email: string, password: string, referralCode?: string) =>
    req<{ id: string; email: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, ...(referralCode ? { referralCode } : {}) }),
    }),
  login: (email: string, password: string) =>
    req<{ id: string; email: string }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  logout: () => req<{ ok: boolean }>('/auth/logout', { method: 'POST', body: '{}' }),
  checkoutStripe: (plan: PlanId) =>
    req<{ url?: string; mock?: boolean; licenseKey?: string }>('/checkout/stripe', {
      method: 'POST',
      body: JSON.stringify({ plan }),
    }),
  checkoutCrypto: (plan: PlanId, asset?: CryptoAsset) =>
    req<CryptoCheckout>('/checkout/crypto', {
      method: 'POST',
      body: JSON.stringify({ plan, asset }),
    }),
  cryptoPending: () =>
    req<{
      payments: Array<{
        id: string;
        plan: string;
        status: string;
        reference: string;
        amountCents: number;
        currency: string;
        preferredAsset: string | null;
        createdAt: string;
        confirmedAt?: string | null;
        expiresAt?: string | null;
      }>;
      activePending: CryptoCheckout | null;
      wallets: CryptoCheckout['wallets'];
    }>('/checkout/crypto/pending'),
  referralMe: () => req<ReferralDashboard>('/referrals/me'),
  referralReferred: () => req<{ referred: ReferralRow[] }>('/referrals/referred'),
  referralPayouts: () => req<{ payouts: ReferralPayout[] }>('/referrals/payouts'),
  referralProfile: (body: { preferredMethod?: 'credit' | 'cash' | null; cashRail?: 'bank' | 'paypal' | 'crypto' | null; cashDetail?: string | null }) =>
    req<{ ok: boolean; mask: string | null }>('/referrals/payout-profile', { method: 'PUT', body: JSON.stringify(body) }),
  referralPayout: (body: { method: 'credit' | 'cash'; rail?: string; amountCents: number; idempotencyKey: string }) =>
    req<{ id: string; status: string; duplicate: boolean }>('/referrals/payouts', { method: 'POST', body: JSON.stringify(body) }),
};

export type ReferralDashboard = {
  code: string | null;
  linkPath: string | null;
  clicks30d: number;
  signups: number;
  paying: number;
  activeSubscriptions: number;
  pendingCents: number;
  heldCents: number;
  availableCents: number;
  paidCents: number;
  lifetimeCents: number;
  nextReleaseAt: string | null;
  profile: { preferredMethod: string | null; cashRail: string | null; cashMask: string | null } | null;
  minimums: { creditCents: number; cashCents: number };
};

export type ReferralRow = {
  emailMask: string;
  signedUpAt: string;
  plan: string | null;
  status: string;
  earnedCents: number;
};

export type ReferralPayout = {
  id: string;
  method: string;
  rail: string;
  amountCents: number;
  status: string;
  requestedAt: string;
  firstCash: boolean;
};
