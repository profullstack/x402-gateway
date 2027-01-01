/**
 * One priced call, paid for over x402: a report, an export, a job.
 *
 * A pass opens a site for a day and needs no table. A single operation does: the
 * same proof must never run the work twice, never unlock different work, and never
 * be lost between "the money moved" and "here is your answer". So this keeps one
 * order per proof in a store you provide.
 *
 *   const lookup = createPaidOperation({
 *     siteUrl, tenant: 'r4ck', sku: 'bulk_export', priceCents: 25,
 *     coinpay: { apiKey }, payTo, store: sqlOperationStore(query),
 *     run: async (request, { orderId }) => ({ rows: await exportRows(request) }),
 *   });
 *   app.post('/api/v1/paid/export', (c) => lookup.handle(c.req.raw));
 *
 * Price is a property of the operation, never of who is asking: a browser, a
 * crawler and an agent are all quoted the same.
 */

import {
  buildOffer,
  decodePayment,
  expectedFor,
  nonceOf,
  paymentRequiredHeader,
  paymentResponseHeader,
  settlementState,
  validBeforeOf,
  verifyAndSettle,
} from './x402.js';

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (data) => hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));

/** What was asked for: method, path, sorted query and body. Payment headers are not part of it. */
async function digestOf(request, maxBody) {
  const url = new URL(request.url);
  const query = [...url.searchParams].map(([k, v]) => `${k}=${v}`).sort().join('&');
  const body = request.method === 'GET' || request.method === 'HEAD' ? new ArrayBuffer(0) : await request.clone().arrayBuffer();
  if (body.byteLength > maxBody) return null;
  return sha256(`${request.method}\n${url.pathname}\n${query}\n${await sha256(body)}`);
}

/**
 * States: settling -> paid -> delivered, or refund_due when the work cannot be done.
 * `lease` is who is working on it now; a lease that ran out is a worker that died.
 */
export function createPaidOperation(options) {
  const o = {
    method: null, leaseSeconds: 120, maxAttempts: 5, maxBodyBytes: 1_000_000, maxTimeoutSeconds: 300,
    fetch: globalThis.fetch, onSale: null, onEvent: null, now: () => Date.now(), unit: 'call', ...options,
  };
  for (const k of ['siteUrl', 'tenant', 'sku', 'priceCents', 'payTo', 'store', 'run'])
    if (!o[k]) throw new Error(`createPaidOperation needs ${k}`);
  if (!(Number.isInteger(o.priceCents) && o.priceCents > 0)) throw new Error('priceCents must be a whole number of cents');
  const coinpay = { apiKey: o.coinpay?.apiKey, baseUrl: (o.coinpay?.baseUrl ?? 'https://coinpayportal.com').replace(/\/+$/, ''), fetch: o.fetch };
  const site = String(o.siteUrl).replace(/\/+$/, '');

  const json = (body, status, headers = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store', ...headers } });
  const emit = (e) => { try { const r = o.onEvent?.(e); r?.then?.(undefined, () => {}); } catch {} };

  const offerFor = (path) => buildOffer({
    payTo: o.payTo, priceCents: o.priceCents, resource: `${site}${path}`, maxTimeoutSeconds: o.maxTimeoutSeconds,
    description: o.description ?? `One ${o.sku} call`, ...(o.methods ? { methods: o.methods } : {}),
  });
  const ask = (path, error) => {
    const offer = offerFor(path);
    return json(
      { error: error ?? 'Payment required for this operation.', operation: o.sku, unit: o.unit, quantity: 1, price_usd: o.priceCents / 100, expires_in_seconds: o.maxTimeoutSeconds, ...offer },
      402, { 'payment-required': paymentRequiredHeader(offer, { url: `${site}${path}`, error }) },
    );
  };
  const wait = (order, unavailable) => json(
    {
      error: unavailable
        ? 'The payment service did not answer. Send the same request and the same proof again shortly.'
        : 'This order is being worked on. Do not sign another payment: send this same request and proof again.',
      status: unavailable ? 'payment_not_checked' : order.state === 'settling' ? 'settlement_pending' : 'in_progress',
      order: order.id, retry_after_seconds: 5,
    }, 503, { 'retry-after': '5' });

  async function handle(request) {
    const path = new URL(request.url).pathname;
    const ua = request.headers.get('user-agent') ?? '';
    const header = request.headers.get('payment-signature') || request.headers.get('x-payment');
    if (!header) {
      emit({ type: 'challenge', sku: o.sku, userAgent: ua, quoteId: null });
      return ask(path);
    }
    const payment = decodePayment(header);
    const offer = offerFor(path);
    const expected = payment && expectedFor(payment, offer);
    const nonce = nonceOf(payment);
    if (!payment || !expected || typeof nonce !== 'string' || !nonce) return ask(path, 'That proof does not match this offer.');
    // Checked here too, so a wrong proof never reaches the payment service.
    const auth = payment.payload?.authorization ?? {};
    if (String(auth.to ?? '').toLowerCase() !== String(expected.payTo).toLowerCase()) return ask(path, 'That proof pays someone else.');
    if (String(auth.value ?? '') !== expected.amount) return ask(path, `This operation costs exactly ${expected.amount} in the token's smallest unit.`);

    const digest = await digestOf(request, o.maxBodyBytes);
    if (!digest) return json({ error: 'The request body is too large.' }, 413);
    const key = await sha256(`${payment.network}:${nonce.toLowerCase()}`);
    const lease = crypto.randomUUID();
    const nowS = () => Math.floor(o.now() / 1000);
    const fresh = {
      key, id: `op_${key.slice(0, 32)}`, tenant: o.tenant, sku: o.sku, digest, network: payment.network, asset: expected.asset ?? null,
      amount: expected.amount, priceCents: o.priceCents, state: 'settling', attempts: 0, lease, leaseUntil: nowS() + o.leaseSeconds, result: null, txHash: null,
    };
    emit({ type: 'proof', sku: o.sku, userAgent: ua, network: payment.network });
    // The order exists before any money is asked to move, so a crash leaves a trace.
    let { order, created } = await o.store.claim(fresh);
    if (!created) {
      // One proof, one piece of work. It is never a key to anything else.
      if (order.tenant !== o.tenant || order.sku !== o.sku || order.digest !== digest) {
        return json({ error: 'That payment was made for a different request.', status: 'proof_already_used' }, 409);
      }
      if (order.state === 'delivered') return deliver(order, payment);
      if (order.state === 'refund_due') return json({ error: 'This paid order could not be completed. A refund case is open.', status: 'refund_due', order: order.id }, 502);
      const mine = await o.store.lease(order.key, lease, nowS(), nowS() + o.leaseSeconds);
      if (!mine) return wait(order);
      order = mine;
    }

    if (order.state === 'settling') {
      const paid = await verifyAndSettle(payment, expected, { ...coinpay, metadata: { property: new URL(site).hostname, source: 'x402', sku: o.sku, order_id: order.id } });
      let ok = paid.ok;
      let txHash = paid.txHash ?? null;
      let pending = Boolean(paid.pending);
      if (!ok && paid.replay) {
        // Seen before. Ours only if this order was already here: a proof spent on
        // some other site or route has no order, and buys nothing.
        if (created) {
          await o.store.drop(order.key, lease);
          return json({ error: 'That payment proof has already been used.', status: 'proof_already_used' }, 409);
        }
        const was = await settlementState(payment, coinpay);
        ok = was.state === 'settled';
        pending = was.state === 'pending';
        txHash = was.txHash;
      }
      if (!ok) {
        const until = validBeforeOf(payment);
        if (paid.unavailable || (pending && !(until && until + 60 < nowS()))) {
          // Keep the order, give up the lease: the next retry picks it up.
          await o.store.update(order.key, lease, { leaseUntil: 0 });
          emit({ type: paid.unavailable ? 'unavailable' : 'pending', sku: o.sku, userAgent: ua, network: payment.network });
          return wait(order, paid.unavailable);
        }
        await o.store.drop(order.key, lease);
        emit({ type: 'failed', sku: o.sku, userAgent: ua, network: payment.network });
        return ask(path, paid.reason ?? 'Payment could not be settled.');
      }
      order = (await o.store.update(order.key, lease, { state: 'paid', txHash })) ?? { ...order, state: 'paid', txHash };
      emit({ type: 'verified', sku: o.sku, userAgent: ua, network: payment.network });
      await report(order, ua);
    }

    // Paid. From here the buyer owes nothing more, whatever goes wrong.
    try {
      const out = await o.run(request, { orderId: order.id, attempt: order.attempts + 1 });
      const saved = await o.store.update(order.key, lease, { state: 'delivered', result: JSON.stringify(out ?? null), leaseUntil: 0 });
      // Lost the lease to another worker: answer with what that one saved.
      if (!saved) { const now = await o.store.get(order.key); return now?.state === 'delivered' ? deliver(now, payment) : wait(now ?? order); }
      emit({ type: 'fulfilled', sku: o.sku, ref: order.id, fulfillmentId: order.id });
      return deliver(saved, payment);
    } catch {
      const attempts = order.attempts + 1;
      const over = attempts >= o.maxAttempts;
      await o.store.update(order.key, lease, { attempts, leaseUntil: 0, ...(over ? { state: 'refund_due' } : {}) });
      if (over) emit({ type: 'refund_due', sku: o.sku, ref: order.id });
      return json(
        over
          ? { error: 'This paid order could not be completed. A refund case is open.', status: 'refund_due', order: order.id }
          : { error: 'You have paid and the work failed. Send the same request and proof again; you will not be charged again.', status: 'paid_not_delivered', order: order.id },
        502, over ? {} : { 'retry-after': '5' });
    }
  }

  /** Once per order: a second call finds the order already past `settling`. */
  async function report(order, userAgent) {
    if (!o.onSale) return;
    try {
      await o.onSale({
        ref: order.id, fulfillmentId: order.id, sku: o.sku, unit: o.unit, days: 1, priceCents: o.priceCents, totalCents: o.priceCents, currency: 'USD',
        source: 'x402', userAgent, network: order.network, asset: order.asset, atomicAmount: order.amount, decimals: 6, txHash: order.txHash,
      });
    } catch {}
  }
  const deliver = (order, payment) => json(
    { ok: true, order: order.id, operation: o.sku, result: JSON.parse(order.result ?? 'null') }, 200,
    { 'x-order-id': order.id, 'payment-response': paymentResponseHeader({ transaction: order.txHash ?? '', network: order.network, payer: payment?.payload?.authorization?.from }) });

  return { handle, offer: offerFor, sku: o.sku, priceCents: o.priceCents };
}

/** For tests and single-process toys: a restart forgets who paid. */
export function memoryOperationStore() {
  const rows = new Map();
  return {
    async claim(order) {
      const had = rows.get(order.key);
      if (had) return { order: { ...had }, created: false };
      rows.set(order.key, { ...order });
      return { order: { ...order }, created: true };
    },
    async get(key) { const r = rows.get(key); return r ? { ...r } : null; },
    async lease(key, lease, now, until) {
      const r = rows.get(key);
      if (!r || r.leaseUntil > now) return null;
      Object.assign(r, { lease, leaseUntil: until });
      return { ...r };
    },
    async update(key, lease, patch) {
      const r = rows.get(key);
      if (!r || r.lease !== lease) return null;
      Object.assign(r, patch);
      return { ...r };
    },
    async drop(key, lease) { if (rows.get(key)?.lease === lease && rows.get(key).state === 'settling') rows.delete(key); },
  };
}

/**
 * Postgres. `query(text, params)` returns rows. Create the table with `store.schema`.
 * Every step is one statement, so there is no transaction to hold open.
 */
export function sqlOperationStore(query, { table = 'x402_operations' } = {}) {
  if (!/^[a-z_][a-z0-9_.]*$/.test(table)) throw new Error('bad table name');
  const COLS = { state: 'state', attempts: 'attempts', leaseUntil: 'lease_until', result: 'result', txHash: 'tx_hash' };
  const row = (r) => r && {
    key: r.key, id: r.id, tenant: r.tenant, sku: r.sku, digest: r.digest, network: r.network, asset: r.asset, amount: r.amount, priceCents: Number(r.price_cents),
    state: r.state, attempts: Number(r.attempts), lease: r.lease, leaseUntil: Number(r.lease_until), result: r.result, txHash: r.tx_hash,
  };
  return {
    schema: `create table if not exists ${table} (
  key text primary key, id text not null unique, tenant text not null, sku text not null, digest text not null, network text not null, asset text,
  amount text not null, price_cents integer not null, state text not null check (state in ('settling','paid','delivered','refund_due')),
  attempts integer not null default 0, lease text, lease_until bigint not null default 0, result text, tx_hash text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());`,
    async claim(o) {
      const made = await query(
        `insert into ${table} (key, id, tenant, sku, digest, network, asset, amount, price_cents, state, lease, lease_until)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'settling',$10,$11) on conflict (key) do nothing returning *`,
        [o.key, o.id, o.tenant, o.sku, o.digest, o.network, o.asset, o.amount, o.priceCents, o.lease, o.leaseUntil]);
      if (made[0]) return { order: row(made[0]), created: true };
      return { order: row((await query(`select * from ${table} where key = $1`, [o.key]))[0]), created: false };
    },
    async get(key) { return row((await query(`select * from ${table} where key = $1`, [key]))[0]) ?? null; },
    async lease(key, lease, now, until) {
      return row((await query(`update ${table} set lease = $2, lease_until = $4, updated_at = now() where key = $1 and lease_until <= $3 returning *`, [key, lease, now, until]))[0]) ?? null;
    },
    async update(key, lease, patch) {
      const keys = Object.keys(patch).filter((k) => COLS[k]);
      const set = keys.map((k, i) => `${COLS[k]} = $${i + 3}`).join(', ');
      return row((await query(`update ${table} set ${set}, updated_at = now() where key = $1 and lease = $2 returning *`, [key, lease, ...keys.map((k) => patch[k])]))[0]) ?? null;
    },
    async drop(key, lease) { await query(`delete from ${table} where key = $1 and lease = $2 and state = 'settling'`, [key, lease]); },
  };
}
