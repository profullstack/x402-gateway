import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildVerificationBadge, verificationBadgeHandler, VERIFY_PATH } from '../src/verify-badge.js';
import { createGateway } from '../src/index.js';

describe('buildVerificationBadge', () => {
  it('returns a badge with the correct spec version', () => {
    const badge = buildVerificationBadge({ x402Version: 2 });
    assert.equal(badge.spec, 'x402-verify-badge/v1');
    assert.equal(badge.version, 2);
  });

  it('includes payment methods', () => {
    const methods = [
      { key: 'usdc_base', network: 'eip155:8453', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', label: 'USDC on Base' },
    ];
    const badge = buildVerificationBadge({ methods });
    assert.equal(badge.methods.length, 1);
    assert.equal(badge.methods[0].key, 'usdc_base');
    assert.equal(badge.methods[0].network, 'eip155:8453');
  });

  it('includes settlement flow metadata', () => {
    const badge = buildVerificationBadge({});
    assert.equal(badge.settleFlow, 'verify-then-settle');
    assert.equal(badge.settleProvider, 'CoinPay');
  });

  it('includes a generatedAt timestamp', () => {
    const badge = buildVerificationBadge({});
    assert.ok(badge.generatedAt);
    // Should be a valid ISO date
    assert.equal(new Date(badge.generatedAt).toISOString(), badge.generatedAt);
  });

  it('optionally includes a payee address', () => {
    const badge = buildVerificationBadge({ payee: '0x1234...' });
    assert.equal(badge.payee, '0x1234...');
  });

  it('omits payee when not provided', () => {
    const badge = buildVerificationBadge({});
    assert.equal(badge.payee, undefined);
  });
});

describe('verificationBadgeHandler', () => {
  it('returns a 200 JSON response', () => {
    const badge = buildVerificationBadge({});
    const res = verificationBadgeHandler(badge);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type').includes('application/json'));
  });

  it('sets a 5-minute cache header', () => {
    const badge = buildVerificationBadge({});
    const res = verificationBadgeHandler(badge);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
  });

  it('allows cross-origin access (CORS)', () => {
    const badge = buildVerificationBadge({});
    const res = verificationBadgeHandler(badge);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
  });

  it('returns the badge as JSON in the body', async () => {
    const badge = buildVerificationBadge({ x402Version: 2 });
    const res = verificationBadgeHandler(badge);
    const body = await res.json();
    assert.equal(body.spec, 'x402-verify-badge/v1');
    assert.equal(body.version, 2);
  });
});

describe('the gateway answers /.well-known/x402-verify', () => {
  const KEY = 'cp_live_0123456789abcdef0123456789abcdef';
  const PAY_TO = '0xCC3b072391AE7A8d10cF00DdC5F61DB2cA5541E5';
  const GPTBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';
  const at = (path, init = {}) => new Request(`https://example.com${path}`, init);
  const selling = (extra = {}) => createGateway({ siteUrl: 'https://example.com', coinpay: { apiKey: KEY }, payTo: PAY_TO, ...extra });

  it('serves the badge from its own config, to a crawler it would otherwise charge', async () => {
    const res = await selling().handle(at(VERIFY_PATH, { headers: { 'user-agent': GPTBOT } }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    const body = await res.json();
    assert.equal(body.spec, 'x402-verify-badge/v1');
    assert.equal(body.version, 2);
    assert.equal(body.payee, PAY_TO);
    assert.equal(body.resource, 'https://example.com/crawl');
    assert.deepEqual(body.price, { amount: '1.00', currency: 'USD', minutes: 1440 });
    assert.deepEqual(body.methods.map((m) => m.key), ['usdc_base', 'usdc_polygon', 'usdc_eth']);
  });

  it('lists the same networks the 402 offer does, XNO only with a Nano payee', async () => {
    const nano = { payTo: 'nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr3', rate: 1 };
    const gateway = selling({ nano });
    const body = await (await gateway.handle(at(VERIFY_PATH))).json();
    assert.deepEqual(body.methods.map((m) => m.network), gateway.offer().accepts.map((a) => a.network));
    assert.equal(body.methods.at(-1).network, 'nano');
    assert.deepEqual(
      selling().verificationBadge().methods.map((m) => m.network),
      selling().offer().accepts.map((a) => a.network),
    );
  });

  it('answers HEAD with headers and no body', async () => {
    const res = await selling().handle(at(VERIFY_PATH, { method: 'HEAD' }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(await res.text(), '');
  });

  it('leaves the path alone when not selling, when turned off, and for a write', async () => {
    const idle = createGateway({ siteUrl: 'https://example.com' });
    assert.equal(await idle.handle(at(VERIFY_PATH)), null);
    assert.equal(idle.verificationBadge(), null);
    assert.equal(await selling({ verifyBadge: false }).handle(at(VERIFY_PATH)), null);
    assert.equal(await selling().handle(at(VERIFY_PATH, { method: 'POST' })), null);
  });

  it('still refuses a denied network first', async () => {
    const res = await selling({ denyCidrs: ['203.0.113.0/24'] }).handle(at(VERIFY_PATH, { headers: { 'x-real-ip': '203.0.113.9' } }));
    assert.equal(res.status, 403);
  });
});
