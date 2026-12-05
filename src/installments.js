// One row per provider for a given cash price (toman).
// total/per/extra stay null when the provider's terms are unknown: never guess money.
export function installmentPlans(price, providers, terms) {
  return providers.map((id) => {
    const t = terms[id] ?? { provider: id, label: id, installments: null, fee_pct: null, first_at_checkout: 1 };
    const total = t.fee_pct == null ? null : Math.round(price * (1 + t.fee_pct / 100));
    const per = total != null && t.installments ? Math.ceil(total / t.installments) : null;
    return {
      provider: id,
      label: t.label,
      installments: t.installments,
      firstAtCheckout: !!t.first_at_checkout,
      total,
      per,
      extra: total == null ? null : total - price,
    };
  });
}
