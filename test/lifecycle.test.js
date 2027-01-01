import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createClient, randomWallet } from '@profullstack/x402-client';
import { createGateway, decodeHeader } from '../src/index.js';
import { BOT, proofFor, SITE, standard } from './clients.js';
import { PAY_TO, SANDBOX_KEY, sandboxFacilitator } from './sandbox-facilitator.js';

/** A site behind the gateway, reached by a fetch: no browser, cookies or JavaScript. */
let visitors = 0;
function siteFor(extra = {}) {
  const address = `203.0.113.${++visitors}`; // the free quota is counted per address, across gateways in one process
  const cp = sandboxFacilitator();
  const sales = [];
  const events = [];
  const gateway = createGateway({
    siteUrl: SITE, coinpay: { apiKey: SANDBOX_KEY, baseUrl: 'https://coinpay.test' }, payTo: PAY_TO, fetch: cp.fetch, massScrape: false,
    onSale: (s) => { sales.push(s); }, onEvent: (e) => { events.push(e); }, ...extra,
  });
  const fetch = async (input, init) => {
    const request = new Request(input, init);
    request.headers.set('x-forwarded-for', address);
    return (await gateway.handle(request)) ?? new Response('the page');
  };
  const count = (type) => events.filter((e) => e.type === type).length;
  return { cp, sales, events, gateway, fetch, count };
}
describe('a crawler runs out of its quota and buys a day', () => {
  for (const who of ['standard x402 client', 'Profullstack client']) {
    it(`${who}: one sale, one pass, 100 uses, no second charge`, async () => {
      const s = siteFor({ botQuota: 5 });
      const headers = { 'user-agent': BOT };
      for (let i = 0; i < 5; i++) assert.equal((await s.fetch(`${SITE}/p/${i}`, { headers })).status, 200);
      const stop = await s.fetch(`${SITE}/p/5`, { headers });
      assert.equal(stop.status, 402);
      assert.equal(decodeHeader(stop.headers.get('payment-required')).accepts[0].network, 'eip155:8453');

      let pass;
      if (who.startsWith('standard')) {
        const bought = await standard(s.fetch)(`${SITE}/p/5`, { headers });
        assert.equal(bought.status, 200);
        assert.equal(decodeHeader(bought.headers.get('payment-response')).success, true);
        pass = bought.headers.get('x-crawl-pass');
      } else {
        // Ours files the pass and asks for the page again with it.
        const client = createClient({ wallet: randomWallet().wallet, fetch: s.fetch });
        assert.equal(await (await client.fetch(`${SITE}/p/5`, { headers })).text(), 'the page');
        pass = client.passFor(SITE).token;
      }
      assert.match(pass, /^cp_/);
      const before = s.count('pass_use');
      for (let i = 0; i < 100; i++) assert.equal(await (await s.fetch(`${SITE}/q/${i}`, { headers: { ...headers, 'x-crawl-pass': pass } })).text(), 'the page');
      assert.equal(s.count('pass_use') - before, 100);
      assert.equal(s.sales.length, 1);
      assert.equal(s.cp.log.transfers.length, 1);
      assert.equal(s.count('free_use'), 5);
      // Asking twice was one quote, and the sale names it.
      assert.equal(new Set(s.events.filter((e) => e.type === 'challenge').map((e) => e.quoteId)).size, 1);
      assert.equal(s.sales[0].quoteId, s.events.find((e) => e.type === 'challenge').quoteId);
      assert.deepEqual([s.sales[0].atomicAmount, s.sales[0].decimals, s.sales[0].totalCents], ['1000000', 6, 100]);
    });
  }
  it('retrieval bots and people are never asked', async () => {
    const s = siteFor({ botQuota: 1 });
    for (const ua of ['DuckAssistBot/1.2', 'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0'])
      for (let i = 0; i < 5; i++) assert.equal((await s.fetch(`${SITE}/p/${i}`, { headers: { 'user-agent': ua, accept: 'text/html' } })).status, 200);
    assert.equal(s.count('challenge'), 0);
  });
  it('an expired pass is asked to pay, and a buyer without authority spends nothing', async () => {
    const s = siteFor({ passMinutes: 0.001 });
    const r = await standard(s.fetch)(`${SITE}/p`, { headers: { 'user-agent': BOT } });
    await new Promise((f) => setTimeout(f, 1100));
    assert.equal((await s.fetch(`${SITE}/p`, { headers: { 'user-agent': BOT, 'x-crawl-pass': r.headers.get('x-crawl-pass') ?? 'cp_x.y' } })).status, 402);
    const t = siteFor();
    const poor = createClient({ wallet: randomWallet().wallet, fetch: t.fetch, maxUsd: 0.5 });
    await assert.rejects(poor.fetch(`${SITE}/p`, { headers: { 'user-agent': BOT } }), { code: 'too-expensive' });
    const pinned = createClient({ wallet: randomWallet().wallet, fetch: t.fetch, payTo: '0x2222222222222222222222222222222222222222' });
    await assert.rejects(pinned.fetch(`${SITE}/p`, { headers: { 'user-agent': BOT } }), { code: 'payee-mismatch' });
    assert.equal(t.cp.log.verify, 0);
  });
});

describe('when the payment service fails', () => {
  const get = (s, proof) => s.fetch(`${SITE}/p`, { headers: { 'user-agent': BOT, 'payment-signature': proof } });

  it('a settlement whose answer was lost is never quoted again, and the retry gets the pass', async () => {
    const s = siteFor();
    const proof = await proofFor(s.fetch, `${SITE}/p`, { headers: { 'user-agent': BOT } });
    s.cp.faults.settleLost = 1;
    const first = await get(s, proof);
    assert.equal(first.status, 503);
    assert.equal(first.headers.get('payment-required'), null, 'no price: a client that reads one pays it');
    assert.ok(first.headers.get('retry-after'));
    const body = await first.json();
    assert.equal(body.status, 'settlement_pending');
    assert.ok(body.reference && !body.accepts);
    assert.equal(s.sales.length, 0);
    const second = await get(s, proof);
    assert.equal(second.status, 200);
    assert.match(second.headers.get('x-crawl-pass'), /^cp_/);
    assert.equal(s.cp.log.transfers.length, 1, 'paid once');
    // onSale had nothing to report the first time; the recovery carries the sale.
    const rec = s.events.find((e) => e.type === 'recovered');
    assert.equal(rec.sale.ref, body.reference);
    assert.equal(rec.sale.totalCents, 100);
  });
  it('a settlement that broke is frozen while the authorization is live', async () => {
    const s = siteFor();
    const proof = await proofFor(s.fetch, `${SITE}/p`, { headers: { 'user-agent': BOT } });
    s.cp.faults.settleDown = 2;
    assert.equal((await get(s, proof)).status, 503);
    assert.equal((await get(s, proof)).status, 503);
    assert.equal((await get(s, proof)).status, 200);
    assert.equal(s.cp.log.transfers.length, 1);
  });
  it('an outage before any money moved is a retryable error, not a refusal or free access', async () => {
    const s = siteFor();
    const proof = await proofFor(s.fetch, `${SITE}/p`, { headers: { 'user-agent': BOT } });
    s.cp.faults.verifyDown = 1;
    const r = await get(s, proof);
    assert.equal(r.status, 503);
    assert.equal((await r.json()).status, 'payment_not_checked');
    assert.equal((await get(s, proof)).status, 200);
  });
  it('hooks that throw, reject or hang cost the buyer nothing', async () => {
    const s = siteFor({ onSale: () => { throw new Error('stats down'); }, onEvent: () => Promise.reject(new Error('stats down')) });
    assert.equal((await standard(s.fetch)(`${SITE}/p`, { headers: { 'user-agent': BOT } })).status, 200);
    const t = siteFor({ onEvent: () => new Promise(() => {}) });
    assert.equal((await standard(t.fetch)(`${SITE}/p`, { headers: { 'user-agent': BOT } })).status, 200);
  });
});
