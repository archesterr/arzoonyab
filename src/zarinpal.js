// ZarinPal v4 REST: request -> redirect user to StartPay -> callback -> verify.
export function zarinpal({ merchant, sandbox }) {
  const base = sandbox ? 'https://sandbox.zarinpal.com' : 'https://payment.zarinpal.com';
  const post = async (path, body) => {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ merchant_id: merchant, ...body }),
      signal: AbortSignal.timeout(15000),
    });
    return (await res.json().catch(() => ({})))?.data ?? {};
  };
  return {
    configured: !!merchant,
    async request({ amountRial, description, callbackUrl, mobile }) {
      const d = await post('/pg/v4/payment/request.json', { amount: amountRial, description, callback_url: callbackUrl, metadata: { mobile } });
      if (d.code !== 100 || !d.authority) throw Object.assign(new Error('gateway request failed'), { status: 502 });
      return d.authority;
    },
    startUrl: (authority) => `${base}/pg/StartPay/${encodeURIComponent(authority)}`,
    async verify({ amountRial, authority }) {
      const d = await post('/pg/v4/payment/verify.json', { amount: amountRial, authority });
      return { ok: d.code === 100 || d.code === 101, refId: d.ref_id };
    },
  };
}
