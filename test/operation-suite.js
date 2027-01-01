import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPaidOperation, decodeHeader } from '../src/index.js';
import { BOT, proofFor, SITE, standard } from './clients.js';
import { PAY_TO, SANDBOX_KEY, sandboxFacilitator } from './sandbox-facilitator.js';

export function operationSuite(name, makeStore) {
  describe(`a priced operation (${name})`, () => {
    async function opFor(extra = {}) {
      const cp = sandboxFacilitator();
      const sales = [], events = [], runs = [];
      const store = extra.store ?? (await makeStore());
      const op = createPaidOperation({
        siteUrl: SITE, tenant: 'shop', sku: 'export', priceCents: 25, payTo: PAY_TO, coinpay: { apiKey: SANDBOX_KEY, baseUrl: 'https://coinpay.test' }, fetch: cp.fetch, store,
        onSale: (s) => { sales.push(s); }, onEvent: (e) => { events.push(e); },
        run: async (request, { orderId }) => { runs.push(orderId); return { got: await request.json() }; }, ...extra,
      });
      const fetch = (input, init) => op.handle(new Request(input, init));
      return { cp, sales, events, runs, op, fetch, store };
    }
    const ask = (q, headers = {}) => ({ method: 'POST', body: JSON.stringify({ q }), headers: { 'content-type': 'application/json', 'user-agent': 'my-agent/1.0', ...headers } });
    const URL_ = `${SITE}/api/paid/export`;

    it('an agent with no browser pays once and gets its answer, whoever it says it is', async () => {
      for (const ua of ['my-agent/1.0', BOT, 'Mozilla/5.0 Chrome/150.0.0.0 Safari/537.36']) {
        const s = await opFor();
        const q = await s.fetch(URL_, ask('a', { 'user-agent': ua }));
        assert.equal(q.status, 402);
        const body = await q.json();
        assert.deepEqual([body.operation, body.unit, body.accepts[0].amount, body.accepts[0].network], ['export', 'call', '250000', 'eip155:8453']);
        const r = await standard(s.fetch)(URL_, ask('a', { 'user-agent': ua }));
        assert.equal(r.status, 200);
        assert.deepEqual((await r.json()).result, { got: { q: 'a' } });
        assert.deepEqual([s.runs.length, s.sales.length, s.cp.log.transfers.length], [1, 1, 1]);
        assert.equal(s.sales[0].totalCents, 25);
      }
    });
    it('a proof opens only the request it was made for', async () => {
      const s = await opFor();
      const proof = await proofFor(s.fetch, URL_, ask('a'));
      const h = { 'payment-signature': proof };
      assert.equal((await s.fetch(URL_, ask('a', h))).status, 200);
      const again = await s.fetch(URL_, ask('a', h));
      assert.equal(again.status, 200);
      assert.equal(s.runs.length, 1, 'the same request is answered from the order');
      assert.equal((await s.fetch(URL_, ask('b', h))).status, 409, 'another body');
      assert.equal((await s.fetch(`${URL_}?all=1`, ask('a', h))).status, 409, 'another query');
      const other = await opFor({ store: s.store, tenant: 'someone-else', fetch: s.cp.fetch });
      assert.equal((await other.fetch(URL_, ask('a', h))).status, 409, 'another tenant');
      const elsewhere = await opFor({ fetch: s.cp.fetch });
      assert.equal((await elsewhere.fetch(URL_, ask('a', h))).status, 409, 'spent at a site that shares the payment service');
      assert.deepEqual([other.runs.length, elsewhere.runs.length, s.cp.log.transfers.length], [0, 0, 1]);
    });
    it('the wrong payee, amount, network or signature never reaches the work', async () => {
      const s = await opFor();
      const good = decodeHeader(await proofFor(s.fetch, URL_, ask('a')));
      const send = (edit) => {
        const p = structuredClone(good);
        edit(p);
        return s.fetch(URL_, ask('a', { 'payment-signature': Buffer.from(JSON.stringify(p)).toString('base64') }));
      };
      assert.equal((await send((p) => { p.payload.authorization.to = '0x2222222222222222222222222222222222222222'; })).status, 402);
      assert.equal((await send((p) => { p.payload.authorization.value = '1'; })).status, 402);
      assert.equal((await send((p) => { p.accepted.network = 'eip155:42'; })).status, 402);
      assert.equal(s.cp.log.verify, 0, 'refused before the payment service was asked');
      assert.equal((await send((p) => { p.payload.signature = `0x${'1'.repeat(130)}`; })).status, 402);
      assert.equal((await send((p) => { p.payload.authorization.validBefore = '1'; })).status, 402);
      assert.deepEqual([s.runs.length, s.cp.log.transfers.length], [0, 0]);
      assert.equal((await send(() => {})).status, 200, 'and the real proof still works');
    });
    it('ten copies at once: one settlement, one run, one sale', async () => {
      const s = await opFor({ run: async (_r, { orderId }) => { s.runs.push(orderId); await new Promise((f) => setTimeout(f, 30)); return 1; } });
      const proof = await proofFor(s.fetch, URL_, ask('a'));
      const all = await Promise.all(Array.from({ length: 10 }, () => s.fetch(URL_, ask('a', { 'payment-signature': proof }))));
      assert.deepEqual([...new Set(all.map((r) => r.status))].sort(), [200, 503]);
      assert.ok(all.filter((r) => r.status === 503).every((r) => !r.headers.get('payment-required')));
      assert.deepEqual([s.runs.length, s.sales.length, s.cp.log.transfers.length], [1, 1, 1]);
      assert.equal((await s.fetch(URL_, ask('a', { 'payment-signature': proof }))).status, 200);
    });
    it('a lost settlement answer is reconciled, not charged twice', async () => {
      const s = await opFor();
      const proof = await proofFor(s.fetch, URL_, ask('a'));
      s.cp.faults.settleLost = 1;
      const first = await s.fetch(URL_, ask('a', { 'payment-signature': proof }));
      assert.equal(first.status, 503);
      assert.ok((await first.json()).order);
      const r = await s.fetch(URL_, ask('a', { 'payment-signature': proof }));
      assert.equal(r.status, 200);
      assert.deepEqual([s.runs.length, s.sales.length, s.cp.log.transfers.length], [1, 1, 1]);
    });
    it('work that fails after payment is retried free under one job id, then opens a refund case', async () => {
      let fail = 2;
      const ids = new Set();
      const s = await opFor({ run: async (_r, { orderId }) => { ids.add(orderId); if (fail-- > 0) throw new Error('boom'); return 'ok'; } });
      const h = { 'payment-signature': await proofFor(s.fetch, URL_, ask('a')) };
      const first = await s.fetch(URL_, ask('a', h));
      assert.equal(first.status, 502);
      assert.equal((await first.json()).status, 'paid_not_delivered');
      assert.equal((await s.fetch(URL_, ask('a', h))).status, 502);
      assert.equal((await s.fetch(URL_, ask('a', h))).status, 200);
      assert.deepEqual([ids.size, s.sales.length, s.cp.log.transfers.length], [1, 1, 1]);

      const t = await opFor({ maxAttempts: 2, run: async () => { throw new Error('never'); } });
      const k = { 'payment-signature': await proofFor(t.fetch, URL_, ask('a')) };
      await t.fetch(URL_, ask('a', k));
      assert.equal((await (await t.fetch(URL_, ask('a', k))).json()).status, 'refund_due');
      assert.equal((await (await t.fetch(URL_, ask('a', k))).json()).status, 'refund_due');
      assert.equal(t.events.filter((e) => e.type === 'refund_due').length, 1);
    });
    it('a worker that died mid-job is taken over when its lease runs out', async () => {
      let now = Date.now();
      let hang = true;
      const s = await opFor({ now: () => now, run: async () => { if (hang) { hang = false; return new Promise(() => {}); } return 'ok'; } });
      const h = { 'payment-signature': await proofFor(s.fetch, URL_, ask('a')) };
      void s.fetch(URL_, ask('a', h));
      await new Promise((f) => setTimeout(f, 80));
      assert.equal((await s.fetch(URL_, ask('a', h))).status, 503);
      now += 121_000;
      assert.equal((await s.fetch(URL_, ask('a', h))).status, 200);
      assert.deepEqual([s.sales.length, s.cp.log.transfers.length], [1, 1]);
    });
  });
}
