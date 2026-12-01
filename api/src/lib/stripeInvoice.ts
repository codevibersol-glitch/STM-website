/** Reads a paid invoice from either the legacy Stripe shape or the 2026-01-28.clover shape. */

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' ? (value as UnknownRecord) : null;
}

function idOf(value: unknown): string | null {
  if (typeof value === 'string' && value) return value;
  const row = asRecord(value);
  return typeof row?.id === 'string' ? row.id : null;
}

function metaOf(value: unknown): UnknownRecord | null {
  const row = asRecord(value);
  return asRecord(row?.metadata);
}

export type InvoiceRead = {
  currency: string;
  amountPaid: number;
  total: number;
  tax: number;
  totalExcludingTax: number | null;
  subscriptionId: string | null;
  userId: string | null;
  plan: string | null;
  chargeId: string | null;
  paymentIntentId: string | null;
};

export function readInvoice(invoice: UnknownRecord): InvoiceRead {
  const parent = asRecord(invoice.parent);
  const parentSub = asRecord(parent?.subscription_details);
  const legacySub = asRecord(invoice.subscription_details);
  const meta = metaOf(parentSub) ?? metaOf(legacySub) ?? metaOf(invoice);
  const payments = asRecord(invoice.payments);
  const paymentRows = Array.isArray(payments?.data) ? payments.data : [];
  let chargeId = idOf(invoice.charge);
  let paymentIntentId = idOf(invoice.payment_intent);
  for (const item of paymentRows) {
    const payment = asRecord(asRecord(item)?.payment);
    chargeId = chargeId ?? idOf(payment?.charge);
    paymentIntentId = paymentIntentId ?? idOf(payment?.payment_intent);
  }
  const taxes = Array.isArray(invoice.total_taxes) ? invoice.total_taxes : [];
  const taxFromList = taxes.reduce<number>((sum, row) => {
    const amount = asRecord(row)?.amount;
    return sum + (typeof amount === 'number' ? amount : 0);
  }, 0);
  const legacyTax = typeof invoice.tax === 'number' ? invoice.tax : null;
  return {
    currency: String(invoice.currency ?? '').toLowerCase(),
    amountPaid: typeof invoice.amount_paid === 'number' ? invoice.amount_paid : 0,
    total: typeof invoice.total === 'number' ? invoice.total : 0,
    tax: legacyTax ?? taxFromList,
    totalExcludingTax: typeof invoice.total_excluding_tax === 'number' ? invoice.total_excluding_tax : null,
    subscriptionId: idOf(parentSub?.subscription) ?? idOf(invoice.subscription),
    userId: typeof meta?.userId === 'string' ? meta.userId : null,
    plan: typeof meta?.plan === 'string' ? meta.plan : null,
    chargeId,
    paymentIntentId,
  };
}
