import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGateway } from '../src/index.js';
import { mintPass } from '../src/pass.js';

/*
 * pit.world 2026-12-17: one Chrome profile, a new proxy address for every
 * listing page, ~750 pages an hour. Each load is a navigation nobody started
 * from a page (Sec-Fetch-Site: none, no Referer) straight to a deep page, and
 * during a surge each address solved the challenge and read free.
 */

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/999.0.0.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const SECRET = 'cold-direct-test-secret';
let n = 0;
const nextIp = () => `198.51.${(++n >> 8) & 255}.${n & 255}`;
const nav = (path, { site = 'none', ip = nextIp(), ua = CHROME, headers = {}, method = 'GET' } = {}) =>
  new Request(`https://example.test${path}`, {
    method,
    headers: {
      'user-agent': ua,
      accept: 'text/html',
      ...(site ? { 'sec-fetch-site': site } : {}),
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      'x-real-ip': ip,
      ...headers,
    },
  });

const gw = (coldDirect, extra = {}) =>
  createGateway({
    siteUrl: 'https://example.test',
    coinpay: { apiKey: 'cp_live_test', baseUrl: 'https://coinpay.test' },
    payTo: '0x1111111111111111111111111111111111111111',
    secret: SECRET,
    fetch: async () => new Response('{}'),
    botQuota: false,
    checkout: false,
    massScrape: false,
    coldDirect,
    ...extra,
  });

/** Trip the gate: `requests` cold loads pass, the next is sold. */
const trip = async (g, requests) => {
  for (let i = 0; i < requests; i++) assert.equal(await g.handle(nav(`/b/site-${i}.test`)), null);
};

describe('coldDirect', () => {
  it('is off by default', async () => {
    const g = gw(undefined);
    for (let i = 0; i < 200; i++) assert.equal(await g.handle(nav(`/b/site-${i}.test`)), null);
    assert.equal(g.coldDirectState(), null);
  });

  it('sells to cold direct loads once they come in bulk, one address a page', async () => {
    const g = gw({ requests: 5 });
    await trip(g, 5);
    const sold = await g.handle(nav('/b/next.test'));
    assert.equal(sold.status, 402);
    assert.ok(sold.headers.get('payment-required'));
    assert.equal(g.coldDirectState().on, true);
  });

  it('keeps selling while the swarm keeps coming, and counts what it refuses', async () => {
    const g = gw({ requests: 5 });
    await trip(g, 5);
    for (let i = 0; i < 20; i++) assert.equal((await g.handle(nav(`/b/more-${i}.test`))).status, 402);
    assert.ok(g.coldDirectState().count > 20);
  });

  it('never judges a link from a search engine, another site or this site', async () => {
    const g = gw({ requests: 5 });
    await trip(g, 5);
    assert.equal((await g.handle(nav('/b/x.test'))).status, 402);
    assert.equal(await g.handle(nav('/b/x.test', { site: 'cross-site' })), null);
    assert.equal(await g.handle(nav('/b/x.test', { site: 'same-origin' })), null);
    assert.equal(await g.handle(nav('/b/x.test', { site: 'same-site' })), null);
  });

  it('does not count linked arrivals toward the rate', async () => {
    const g = gw({ requests: 5 });
    for (let i = 0; i < 50; i++) assert.equal(await g.handle(nav(`/b/s-${i}.test`, { site: 'cross-site' })), null);
    assert.equal(g.coldDirectState().on, false);
    assert.equal(g.coldDirectState().count, 0);
  });

  it('knows an address that followed a link inside the site', async () => {
    const g = gw({ requests: 5 });
    const reader = '203.0.113.9';
    assert.equal(await g.handle(nav('/directory', { site: 'same-origin', ip: reader })), null);
    await trip(g, 5);
    assert.equal((await g.handle(nav('/b/x.test'))).status, 402);
    assert.equal(await g.handle(nav('/b/bookmarked.test', { ip: reader })), null);
    assert.equal(g.coldDirectState().known, 1);
  });

  it('leaves the homepage, app paths, open paths and sub-resources alone', async () => {
    const g = gw({ requests: 5 }, { openPaths: ['/api/'] });
    await trip(g, 5);
    assert.equal(await g.handle(nav('/')), null);
    assert.equal(await g.handle(nav('/login')), null);
    assert.equal(await g.handle(nav('/api/search')), null);
    assert.equal(await g.handle(nav('/app.js', { headers: { 'sec-fetch-dest': 'script', accept: '*/*' } })), null);
    assert.equal(await g.handle(nav('/b/x.test', { method: 'POST' })), null);
  });

  it('leaves clients that send no fetch metadata to the other rules', async () => {
    const g = gw({ requests: 5 });
    await trip(g, 5);
    assert.equal(await g.handle(nav('/b/x.test', { site: null })), null);
  });

  it('honours a pass and a welcome crawler from its own range', async () => {
    const g = gw({ requests: 5 });
    await trip(g, 5);
    const pass = await mintPass({ secret: SECRET, expiresAt: Math.floor(Date.now() / 1000) + 86400 });
    assert.equal(await g.handle(nav('/b/x.test', { headers: { authorization: `Bearer ${pass.token}` } })), null);
    assert.equal(await g.handle(nav('/b/x.test', { ua: GOOGLEBOT, ip: '66.249.66.1' })), null);
  });

  it('honours a verified site credential', async () => {
    const g = gw({ requests: 5 }, { authenticate: (r) => (r.headers.get('x-key') === 'good' ? true : null) });
    await trip(g, 5);
    assert.equal(await g.handle(nav('/b/x.test', { headers: { 'x-key': 'good' } })), null);
    assert.equal((await g.handle(nav('/b/x.test'))).status, 402);
  });

  it('meters only the configured paths', async () => {
    const g = gw({ requests: 5, paths: ['/b/'] });
    for (let i = 0; i < 30; i++) assert.equal(await g.handle(nav(`/about-${i}`)), null);
    assert.equal(g.coldDirectState().count, 0);
    await trip(g, 5);
    assert.equal((await g.handle(nav('/b/x.test'))).status, 402);
    assert.equal(await g.handle(nav('/pros/media')), null);
  });

  it('is asked before the surge challenge, so a challenge cookie buys nothing', async () => {
    const g = gw({ requests: 5 }, { massScrape: { requests: 1000 } });
    await trip(g, 5);
    const sold = await g.handle(nav('/b/x.test', { headers: { cookie: 'pf_js=anything.1' } }));
    assert.equal(sold.status, 402);
  });

  it('takes the defaults from `true`', () => {
    const s = gw(true).coldDirectState();
    assert.equal(s.threshold, 20);
    assert.equal(s.windowSeconds, 300);
    assert.equal(s.on, false);
  });
});
