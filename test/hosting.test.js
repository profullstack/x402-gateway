import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileRanges, createGateway, HOSTING_RANGES, inRanges } from '../src/index.js';
import { mintPass } from '../src/pass.js';
import { collapse } from '../scripts/hosting.mjs';

/*
 * p0dcasters.com 2027-01-01: 98% of 392k Chrome page loads in 19 hours came
 * from Tencent Cloud and Huawei Cloud addresses, each solving the challenge.
 */

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const SECRET = 'hosting-test-secret';
const TENCENT = '43.130.36.227'; // seen on p0dcasters, AS132203
const HOME = '73.15.20.9'; // a Comcast address
const req = (path, ip, { ua = CHROME, headers = {}, method = 'GET' } = {}) =>
  new Request(`https://example.test${path}`, {
    method,
    headers: {
      'user-agent': ua,
      accept: 'text/html',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      'x-real-ip': ip,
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

describe('compileRanges / inRanges', () => {
  it('finds addresses inside merged ranges and nothing outside', () => {
    const c = compileRanges(['10.0.0.0/24', '10.0.1.0/24', '192.168.0.0/16', '2001:db8::/32', 'junk']);
    assert.equal(c.starts.length, 2);
    assert.equal(inRanges('10.0.1.255', c), true);
    assert.equal(inRanges('10.0.2.0', c), false);
    assert.equal(inRanges('192.168.44.1', c), true);
    assert.equal(inRanges('::ffff:192.168.44.1', c), true);
    assert.equal(inRanges('2001:db8::1', c), false);
    assert.equal(inRanges('', c), false);
  });

  it('the bundled list covers the p0dcasters swarm and not a home address', () => {
    const c = compileRanges(HOSTING_RANGES);
    assert.ok(c.starts.length > 1000);
    assert.equal(inRanges(TENCENT, c), true);
    assert.equal(inRanges(HOME, c), false);
  });

  it('collapse merges adjacent blocks into one CIDR', () => {
    assert.deepEqual(collapse(['10.0.0.0/25', '10.0.0.128/25', '10.0.0.0/24']), ['10.0.0.0/24']);
    assert.deepEqual(collapse(['10.0.0.0/24', '10.0.2.0/24']), ['10.0.0.0/24', '10.0.2.0/24']);
  });
});

describe('chargeHosting', () => {
  it('is off by default', async () => {
    assert.equal(await gw().handle(req('/podcast/x', TENCENT)), null);
  });

  it('sells a browser from a data centre a pass, and leaves a home browser alone', async () => {
    const g = gw({ chargeHosting: true });
    const res = await g.handle(req('/podcast/x', TENCENT));
    assert.equal(res?.status, 402);
    assert.equal(await g.handle(req('/podcast/x', HOME)), null);
    assert.equal(g.hostingState().refused, 1);
  });

  it('judges only browser strings, and only reads', async () => {
    const g = gw({ chargeHosting: ['203.0.113.0/24'] });
    assert.equal(await g.handle(req('/x', '203.0.113.5', { ua: 'my-monitor/1.0' })), null);
    assert.equal(await g.handle(req('/x', '203.0.113.5', { method: 'POST' })), null);
    assert.equal((await g.handle(req('/x', '203.0.113.5')))?.status, 402);
  });

  it('spares open paths, app paths, passes and verified credentials', async () => {
    const g = gw({ chargeHosting: ['203.0.113.0/24'], authenticate: (r) => (r.headers.get('authorization') === 'Bearer ok' ? true : null) });
    assert.equal(await g.handle(req('/robots.txt', '203.0.113.5')), null);
    assert.equal(await g.handle(req('/login', '203.0.113.5')), null);
    assert.equal(await g.handle(req('/x', '203.0.113.5', { headers: { authorization: 'Bearer ok' } })), null);
    const now = Math.floor(Date.now() / 1000);
    const { token } = await mintPass({ secret: SECRET, ref: null, expiresAt: now + 600, now });
    assert.equal(await g.handle(req('/x', '203.0.113.5', { headers: { 'x-crawl-pass': token } })), null);
  });

  it('never charges a Googlebot whose address checks out, and charges one that does not', async () => {
    const g = gw({ chargeHosting: { extra: ['66.249.64.0/27', '203.0.113.0/24'] } });
    assert.equal(await g.handle(req('/x', '66.249.64.1', { ua: GOOGLEBOT, headers: { 'sec-fetch-mode': '' } })), null);
    assert.equal((await g.handle(req('/x', '203.0.113.9', { ua: GOOGLEBOT })))?.status, 402);
  });
});

describe('trustedCrawlers', () => {
  const trusted = [{ userAgent: 'niche-db/', cidrs: ['172.16.0.0/12'] }];

  it('reads free when name and address both match', async () => {
    const g = gw({ trustedCrawlers: trusted, chargeHosting: ['172.16.0.0/12'] });
    const ua = 'niche-db/0.1 (+https://nichedb.dev)';
    assert.equal(await g.handle(req('/podcast/x', '172.19.0.3', { ua })), null);
    assert.equal(g.isTrusted(req('/podcast/x', '172.19.0.3', { ua })), true);
    assert.equal(g.isWelcome(req('/podcast/x', '172.19.0.3', { ua })), true);
  });

  it('buys nothing with the name alone', async () => {
    const g = gw({ trustedCrawlers: trusted });
    assert.equal(g.isTrusted(req('/podcast/x', '198.51.100.7', { ua: 'niche-db/0.1' })), false);
  });

  it('is never counted toward a surge', async () => {
    const g = gw({ trustedCrawlers: trusted, massScrape: { requests: 2, perAddress: false } });
    for (let i = 0; i < 10; i++) {
      assert.equal(await g.handle(req(`/podcast/${i}`, '172.19.0.3', { ua: 'niche-db/0.1' })), null);
    }
    assert.equal(g.massScrapeState().count, 0);
  });
});
