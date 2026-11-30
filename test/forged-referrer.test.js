import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGateway, forgedReferrer } from '../src/index.js';
import { mintPass } from '../src/pass.js';

/*
 * r4ck.dev and nichedb.dev 2026-11-30: a residential swarm of real Chrome, a
 * fresh profile and a new address every request or two, no cookies. About one
 * request in five is a typed navigation (Sec-Fetch-Site: none) that still
 * carries a Referer naming the site. Browsers never send both.
 */

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const SECRET = 'forged-referrer-test-secret';
let n = 0;
const nextIp = () => `198.51.${(++n >> 8) & 255}.${n & 255}`;
const nav = (path, { site = 'none', referer, ua = CHROME, headers = {}, method = 'GET' } = {}) =>
  new Request(`https://example.test${path}`, {
    method,
    headers: {
      'user-agent': ua,
      accept: 'text/html',
      'sec-fetch-site': site,
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      'x-real-ip': nextIp(),
      ...(referer ? { referer } : {}),
      ...headers,
    },
  });

const gw = (extra = {}) =>
  createGateway({
    siteUrl: 'https://example.test',
    coinpay: { apiKey: 'cp_live_test', baseUrl: 'https://coinpay.test' },
    payTo: '0x1111111111111111111111111111111111111111',
    secret: SECRET,
    fetch: async () => new Response('{}'),
    botQuota: false,
    checkout: false,
    massScrape: false,
    ...extra,
  });

describe('forgedReferrer()', () => {
  it('is a typed navigation that names this site as referrer', () => {
    assert.equal(forgedReferrer(nav('/servers', { referer: 'https://example.test/servers' }), 'https://example.test'), true);
    assert.equal(forgedReferrer(nav('/servers', { referer: 'https://example.test/' }), 'https://example.test'), true);
  });

  it('accepts the request Host as the site', () => {
    const r = nav('/x', { referer: 'https://mirror.test/a', headers: { host: 'mirror.test' } });
    assert.equal(forgedReferrer(r, 'https://example.test'), true);
  });

  it('is not a typed navigation without a referrer, nor a link from another site', () => {
    assert.equal(forgedReferrer(nav('/servers'), 'https://example.test'), false);
    assert.equal(forgedReferrer(nav('/servers', { referer: 'https://elsewhere.test/' }), 'https://example.test'), false);
    assert.equal(forgedReferrer(nav('/servers', { referer: 'not a url' }), 'https://example.test'), false);
  });

  it('is not a same-origin click, which carries the referrer legitimately', () => {
    assert.equal(forgedReferrer(nav('/servers', { site: 'same-origin', referer: 'https://example.test/' }), 'https://example.test'), false);
    const noMeta = new Request('https://example.test/servers', { headers: { referer: 'https://example.test/' } });
    assert.equal(forgedReferrer(noMeta, 'https://example.test'), false);
  });
});

describe('forged-referrer gate', () => {
  it('sells to a forged typed navigation and leaves real ones alone', async () => {
    const g = gw();
    const res = await g.handle(nav('/servers', { referer: 'https://example.test/servers' }));
    assert.equal(res.status, 402);
    assert.ok(res.headers.get('payment-required'));
    assert.equal(await g.handle(nav('/servers')), null);
    assert.equal(await g.handle(nav('/servers', { site: 'same-origin', referer: 'https://example.test/' })), null);
    assert.equal(await g.handle(nav('/servers', { site: 'cross-site', referer: 'https://news.test/' })), null);
  });

  it('never refuses a pass, a Power Key-style credential, exempt, an app path, an open path or a welcome crawler', async () => {
    const g = gw({
      exempt: (r) => r.headers.get('x-verified-session') === 'yes',
      authenticate: (r) => (r.headers.get('authorization') === 'Bearer good' ? true : null),
    });
    const now = Math.floor(Date.now() / 1000);
    const { token } = await mintPass({ secret: SECRET, ref: null, expiresAt: now + 600, now });
    const referer = 'https://example.test/';
    assert.equal(await g.handle(nav('/servers', { referer, headers: { 'x-crawl-pass': token } })), null);
    assert.equal(await g.handle(nav('/servers', { referer, headers: { authorization: 'Bearer good' } })), null);
    assert.equal(await g.handle(nav('/servers', { referer, headers: { 'x-verified-session': 'yes' } })), null);
    assert.equal(await g.handle(nav('/login', { referer })), null);
    assert.equal(await g.handle(nav('/robots.txt', { referer })), null);
    const bot = new Request('https://example.test/servers', {
      headers: { 'user-agent': GOOGLEBOT, 'x-real-ip': '66.249.66.1', 'sec-fetch-site': 'none', referer },
    });
    assert.equal(await g.handle(bot), null);
  });

  it('only judges GET and HEAD', async () => {
    const g = gw();
    assert.equal(await g.handle(nav('/servers', { referer: 'https://example.test/', method: 'POST' })), null);
    assert.equal((await g.handle(nav('/servers', { referer: 'https://example.test/', method: 'HEAD' }))).status, 402);
  });

  it('forgedReferrer: false switches it off', async () => {
    const g = gw({ forgedReferrer: false });
    assert.equal(await g.handle(nav('/servers', { referer: 'https://example.test/servers' })), null);
  });

  it('reports refusals to CrawlProof as bot:forged_referer', async () => {
    const posts = [];
    const fetch = async (url, init) => {
      posts.push({ url, init });
      return new Response('{"ok":true}');
    };
    const g = gw({ fetch, massScrape: { requests: 10_000, perAddress: false, report: { token: 'crp_test' } } });
    assert.equal((await g.handle(nav('/servers', { referer: 'https://example.test/servers' }))).status, 402);
    assert.equal((await g.handle(nav('/servers/abc', { referer: 'https://example.test/' }))).status, 402);
    assert.equal(await g.flushBotHits(), true);
    const body = JSON.parse(posts.find((p) => p.url.includes('bot-hits')).init.body);
    assert.equal(body.site, 'example.test');
    assert.deepEqual(new Set(body.hits.map((h) => h.bucket)), new Set(['bot:forged_referer']));
    assert.equal(body.hits.reduce((a, h) => a + h.count, 0), 2);
  });
});
