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
  user: { id: string; email: string; admin?: boolean; superRoot?: boolean } | null;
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
  referralConnect: () => req<{ url: string }>('/referrals/connect', { method: 'POST', body: '{}' }),
  superOverview: () => req<SuperOverview>('/super'),
  superCustomer: (accountId: string) => req<SuperCustomer>(`/super/customers/${accountId}`),
  superPost: (path: string, body: Record<string, unknown>) =>
    req<Record<string, unknown>>(`/super${path}`, { method: 'POST', body: JSON.stringify({ confirm: true, ...body }) }),
  publicOps: () => req<{ banner: string | null; announcements: string[] }>('/ops/public'),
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
  connect?: { payoutsEnabled: boolean };
  minimums: { creditCents: number; cashCents: number };
};

export type ReferralRow = {
  emailMask: string;
  signedUpAt: string;
  plan: string | null;
  status: string;
  earnedCents: number;
};

export type SuperCustomerRow = {
  accountId: string;
  account: string;
  licenseId: string | null;
  license: string | null;
  licenseStatus: string;
  plan: string | null;
  subscriptionStatus: string;
  expiresAt: string | null;
  devices: number;
  appVersion: string | null;
  lastSeenAt: string | null;
  online: boolean;
  signedUpAt: string;
};

export type SuperOverview = {
  attention: {
    payoutsAwaitingApproval: number;
    commissionsReleasedToday: number;
    reversalsToday: number;
    cashHolds?: number;
    missingCommissions?: number;
    payouts: SuperPayout[];
    released: Array<{ id: string; account: string; amountCents: number; at: string }>;
    reversals: Array<{ id: string; account: string; amountCents: number | null; at: string }>;
  };
  referrals: {
    codes: number;
    attributions: number;
    referrers: Array<{
      accountId: string;
      account: string;
      code: string;
      disabled: boolean;
      attributions: number;
      pendingCents: number;
      heldCents: number;
      availableCents: number;
      paidCents: number;
    }>;
    commissions?: Array<{
      id: string;
      accountId: string;
      account: string;
      referred: string;
      plan: string;
      status: string;
      amountCents: number;
      accruedAt: string;
      availableAt: string;
    }>;
    connect?: Array<{
      accountId: string;
      account: string;
      connected: boolean;
      payoutsEnabled: boolean;
      rail: string | null;
    }>;
  };
  payouts: SuperPayout[];
  customers: SuperCustomerRow[];
  players: {
    activeNow: number;
    sessionsToday: number;
    levelsGained: number;
    topErrors: Array<{ error: string; count: number }>;
    online: Array<{
      accountId: string;
      account: string;
      character: string | null;
      className: string | null;
      level: number | null;
      zone: string | null;
      quest: string | null;
      xpPerHour: number | null;
      appVersion: string | null;
      sessionMinutes: number | null;
      gameRunning: boolean;
      lastError: string | null;
    }>;
  };
  ops: {
    accounts: number;
    licenses: number;
    subscriptions: number;
    recentPayments: Array<{ plan: string; amountCents: number; currency: string; provider: string; at: string }>;
    recentSignups: Array<{ accountId: string; account: string; at: string }>;
    stripeLastEventAt: string | null;
    banner: string | null;
    announcements: Array<{ id: string; body: string; active: boolean }>;
    hostReferralsEnabled: boolean;
    referralsHeldOff: boolean;
    liveStripeCredit: boolean;
  };
  audit: Array<{ at: string; actor: string; action: string; entityType: string; entityId: string | null }>;
};

export type SuperPayout = {
  id: string;
  accountId: string;
  account: string;
  method: string;
  rail: string;
  amountCents: number;
  status: string;
  firstCash: boolean;
  holdReason?: string | null;
  requestedAt: string;
  externalRef: string | null;
  failureReason: string | null;
};

export type SuperCustomer = {
  accountId: string;
  emailMasked: string;
  licenses: Array<{ id: string; license: string | null; status: string; plan: string; devices: number; lastSeenAt: string | null }>;
  subscriptions: Array<{ id: string; plan: string; status: string; provider: string; expiresAt: string | null }>;
  presence: Array<{
    character: string | null;
    className: string | null;
    level: number | null;
    zone: string | null;
    quest: string | null;
    xpPerHour: number | null;
    appVersion: string | null;
    lastError: string | null;
    sessionMinutes: number | null;
    gameRunning: boolean;
    lastSeenAt: string;
    online: boolean;
  }>;
  history: Array<{
    at: string;
    character: string | null;
    className: string | null;
    level: number | null;
    zone: string | null;
    quest: string | null;
    xpPerHour: number | null;
    appVersion: string | null;
    lastError: string | null;
    sessionMinutes: number | null;
    gameRunning: boolean;
  }>;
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
