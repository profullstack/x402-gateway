import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGateway, hasProof } from '../src/index.js';

const KEY = 'cp_live_0123456789abcdef0123456789abcdef';
const PAY_TO = '0xCC3b072391AE7A8d10cF00DdC5F61DB2cA5541E5';
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0 Safari/537.36';
const BROWSER = { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-dest': 'document' };

const proof = (nonce = '0xpa1') =>
  Buffer.from(
    JSON.stringify({
      x402Version: 2,
      scheme: 'exact',
      network: 'eip155:8453',
      payload: {
        signature: '0xsig',
        authorization: { from: '0xPAYER', to: PAY_TO, value: '1000000', validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce },
      },
    }),
  ).toString('base64');

function setup(extra = {}) {
  const calls = [];
  const sales = [];
  const fetch = async (url, init) => {
    calls.push(new URL(url).pathname);
    const path = new URL(url).pathname;
    const body = path.endsWith('/verify') ? { valid: true, payment: { from: '0xPAYER' } } : { settled: true, txHash: '0xtx' };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const gateway = createGateway({
    siteUrl: 'https://example.test',
    coinpay: { apiKey: KEY, baseUrl: 'https://coinpay.test' },
    payTo: PAY_TO,
    fetch,
    suspectAllowance: false,
    botQuota: false,
    openPaths: ['/api/feeds'],
    onSale: (s) => sales.push(s),
    ...extra,
  });
  return { gateway, calls, sales };
}

const get = (path, headers = {}) => new Request(`https://example.test${path}`, { headers: { 'user-agent': CHROME, accept: 'application/json', ...BROWSER, ...headers } });

describe('a payment is settled wherever it arrives', () => {
  it('recognises both proof headers', () => {
    assert.equal(hasProof(get('/x', { 'x-payment': 'abc' })), true);
    assert.equal(hasProof(get('/x', { 'payment-signature': 'abc' })), true);
    assert.equal(hasProof(get('/x')), false);
  });

  it('settles a proof sent by a caller the gate would otherwise wave through (site throttle offered the 402)', async () => {
    const { gateway, calls, sales } = setup();
    // An ordinary caller: the gate lets it through, so the site's own throttle is what quoted the offer.
    assert.equal(await gateway.handle(get('/topics/x')), null);
    const paid = await gateway.handle(get('/topics/x', { 'x-payment': proof() }));
    assert.equal(paid.status, 200);
    const body = await paid.json();
    assert.match(body.pass, /^cp_/);
    assert.deepEqual(calls, ['/api/x402/verify', '/api/x402/settle']);
    assert.equal(sales.length, 1);
    // The pass then opens the site.
    assert.equal(await gateway.handle(get('/topics/x', { 'x-crawl-pass': body.pass })), null);
  });

  it('settles a proof on an open path too', async () => {
    const { gateway } = setup();
    const paid = await gateway.handle(get('/api/feeds', { 'payment-signature': proof('0xpa2') }));
    assert.equal(paid.status, 200);
  });

  it('never charges a caller that already holds a live pass', async () => {
    const { gateway, calls, sales } = setup();
    const { pass } = await (await gateway.handle(get('/topics/x', { 'x-payment': proof('0xpa3') }))).json();
    calls.length = 0;
    // A client that keeps attaching its proof after paying: honoured, not re-sold.
    assert.equal(await gateway.handle(get('/topics/y', { 'x-payment': proof('0xpa4'), 'x-crawl-pass': pass })), null);
    assert.equal(await gateway.handle(get('/topics/y', { 'x-payment': proof('0xpa4'), authorization: `Bearer ${pass}` })), null);
    assert.deepEqual(calls, []);
    assert.equal(sales.length, 1);
  });

  it('leaves app paths to the site', async () => {
    const { gateway, calls } = setup({ appPaths: ['/api/x402/'] });
    assert.equal(await gateway.handle(get('/api/x402/settle', { 'x-payment': proof('0xpa5') })), null);
    assert.deepEqual(calls, []);
  });

  it('still refuses a proof that does not settle, with the offer', async () => {
    const gateway = createGateway({
      siteUrl: 'https://example.test',
      coinpay: { apiKey: KEY, baseUrl: 'https://coinpay.test' },
      payTo: PAY_TO,
      suspectAllowance: false,
      botQuota: false,
      fetch: async (url) =>
        new URL(url).pathname.endsWith('/verify')
          ? new Response(JSON.stringify({ valid: true }), { status: 200 })
          : new Response(JSON.stringify({ settled: false, error: 'Authorization does not match the verified payment' }), { status: 400 }),
    });
    const res = await gateway.handle(get('/topics/x', { 'x-payment': proof('0xpa6') }));
    assert.equal(res.status, 402);
    assert.ok(res.headers.get('payment-required'));
  });
});
