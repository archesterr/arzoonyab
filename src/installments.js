// Plan rows come from the bnpl_plans table:
//   kind 'fee' = flat markup on the price (BNPL like SnappPay/DigiPay 4-installment)
//   kind 'apr' = yearly rate, repaid as an amortized loan (DigiPay 12-month credit)
// rate_min..rate_max is a range because providers price by user level; null rate = terms unknown.

function totalFor(price, plan, rate) {
  if (rate == null) return null;
  if (plan.kind === 'apr') {
    if (!plan.installments) return null;
    const r = rate / 1200;
    if (r === 0) return price;
    return Math.round((price * r) / (1 - (1 + r) ** -plan.installments) * plan.installments);
  }
  return Math.round(price * (1 + rate / 100));
}

// Every plan for one cash price. `accepted` = providers the seller is known to take.
export function installmentPlans(price, plans, accepted = []) {
  return plans
    .map((p) => {
      const total = totalFor(price, p, p.rate_min);
      const totalMax = totalFor(price, p, p.rate_max ?? p.rate_min);
      const per = (t) => (t == null || !p.installments ? null : Math.ceil(t / p.installments));
      return {
        id: p.id,
        provider: p.provider,
        label: p.label,
        installments: p.installments,
        firstAtCheckout: !!p.first_at_checkout,
        accepted: accepted.includes(p.provider),
        total,
        totalMax,
        per: per(total),
        perMax: per(totalMax),
        extra: total == null ? null : total - price,
        extraMax: totalMax == null ? null : totalMax - price,
        extraPct: total == null ? null : Math.round(((total - price) / price) * 1000) / 10,
        extraPctMax: totalMax == null ? null : Math.round(((totalMax - price) / price) * 1000) / 10,
        note: p.note ?? null,
      };
    })
    // plans the seller confirmed first, then cheapest; unknown terms last
    .sort((a, b) => b.accepted - a.accepted || (a.total ?? Infinity) - (b.total ?? Infinity));
}

// What a buyer sees for one offer: plans this seller is confirmed to accept, with every number known.
// Anything we can't compute exactly is left out rather than shown as "unknown".
export const shopPlans = (price, plans, accepted) =>
  installmentPlans(price, plans, accepted).filter((p) => p.accepted && p.total != null && p.per != null);
