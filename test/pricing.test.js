import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGateway, renderPricingPage } from '../src/index.js';
import { x402Gateway } from '../src/hono.js';
import { pricingRoute, x402Proxy } from '../src/next.js';

const GPTBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0 Safari/537.36';
const KEY = 'cp_live_0123456789abcdef0123456789abcdef';
const PAY_TO = '0xCC3b072391AE7A8d10cF00DdC5F61DB2cA5541E5';

let seq = 0;
/**
 * A CoinPay that serves (or does not serve) checkout sessions. Each fake gets
 * its own base URL, because the gateway caches the sessions probe per CoinPay.
 */
function fakeCoinpay({ sessionsStatus = 405 } = {}) {
  const baseUrl = `https://coinpay-pricing${++seq}.test`;
  const calls = [];
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method ?? 'GET', body });
    const path = new URL(url).pathname;
    const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status });
    if (path === '/api/checkout/sessions') {
      if (sessionsStatus === 404) return reply({ error: 'not found' }, 404);
      if ((init.method ?? 'GET') === 'GET') return reply({ error: 'method' }, sessionsStatus);
      return reply({ id: 'cs_1abcdef', url: `${baseUrl}/checkout/cs_1abcdef` }, 201);
    }
    return reply({}, 404);
  };
  return { fetch, calls, baseUrl };
}

/** A store that counts every request spent against it. */
const countingStore = () => {
  const store = {
    hits: 0,
    hit(_key, windowSeconds) {
      store.hits += 1;
      return { count: store.hits, resetSeconds: windowSeconds };
    },
  };
  return store;
};

/** A gateway that sells (a CoinPay key and a payout address), with CoinPay serving checkout. */
const selling = (extra = {}, cpOpts) => {
  const cp = fakeCoinpay(cpOpts);
  const gateway = createGateway({
    siteUrl: 'https://example.test',
    siteName: 'Example',
    coinpay: { apiKey: KEY, baseUrl: cp.baseUrl },
    payTo: PAY_TO,
    fetch: cp.fetch,
    ...extra,
  });
  return { gateway, cp };
};

/** A gateway with no CoinPay key: nothing can be bought. */
const unconfigured = (extra = {}) => createGateway({ siteUrl: 'https://example.test', siteName: 'Example', ...extra });

const req = (path, { ua = CHROME, headers = {}, ...init } = {}) =>
  new Request(`https://example.test${path}`, { headers: { 'user-agent': ua, 'x-real-ip': '203.0.113.9', ...headers }, ...init });

const html = { accept: 'text/html,application/xhtml+xml' };
const json = { accept: 'application/json' };

describe('the pricing page (HTML)', () => {
  it('states the configured price, the most days, the allowance as enforced, and the same checkout form', async () => {
    const { gateway } = selling({ priceCents: 250, maxDays: 7, freeQuota: { requests: 250, windowSeconds: 120 } });
    const res = await gateway.pricing(req('/pricing', { headers: html }));
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    const page = await res.text();
    assert.match(page, /^<!doctype html>\n<html lang="en">/);
    assert.ok(page.includes('<title>Pricing · Example</title>'));
    assert.ok(page.includes('<h1>Pricing</h1>'));
    // The price of one day, and the most one purchase buys with what that costs.
    assert.ok(page.includes('<div class="price">2.50 USD <span class="mut" style="font-size:1rem;font-weight:400">for one day of requests</span></div>'));
    assert.ok(page.includes('One purchase buys up to 7 days (17.50 USD).'));
    // The allowance, in the numbers `freeQuota` resolved to.
    assert.ok(page.includes('250 requests every 2 minutes per address are free, no key and no account.'));
    // The sales page's own form, posted to the sales page's own checkout route.
    assert.ok(page.includes('<form method="post" action="/crawl/checkout">'));
    assert.ok(page.includes('<input type="hidden" name="from" value="/pricing">'));
    assert.ok(page.includes('name="days" min="1" max="7" value="1"'));
    assert.ok(page.includes('<button type="submit">Buy a day pass</button>'));
    assert.ok(!page.includes('There is no checkout button'));
    assert.ok(!page.includes('Payments are not switched on'));
    // What the pass unlocks and where it goes.
    assert.ok(page.includes('With a pass, none of the allowances above is counted'));
    assert.ok(page.includes('<code>x-crawl-pass</code>'));
    // Indexable, unlike the sales page, and it names its JSON twin.
    assert.ok(!page.includes('noindex'));
    assert.ok(page.includes('<link rel="canonical" href="https://example.test/pricing">'));
    assert.ok(page.includes('<link rel="alternate" type="application/json" href="https://example.test/pricing?format=json">'));
  });

  it('renders the very form the sales page renders, and that form buys a pass', async () => {
    const { gateway, cp } = selling({ massScrape: false });
    const pricing = await (await gateway.pricing(req('/pricing', { headers: html }))).text();
    const sales = await (await gateway.handle(req('/pricing', { ua: GPTBOT, headers: html }))).text();
    const form = (page) => /<form[\s\S]*?<\/form>/.exec(page)[0];
    assert.equal(form(pricing), form(sales), 'one form, whichever page the buyer started on');

    const action = /<form method="post" action="([^"]+)">/.exec(pricing)[1];
    const bought = await gateway.handle(
      req(action, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email: 'buyer@example.org', days: '2', from: '/pricing' }).toString(),
      }),
    );
    assert.equal(bought.status, 303);
    assert.ok(bought.headers.get('location').startsWith(`${cp.baseUrl}/checkout/`));
    const created = cp.calls.find((c) => c.method === 'POST');
    assert.equal(created.body.amount, 2);
    assert.equal(created.body.metadata.resource_path, '/pricing');
  });

  it('gives the x402 instructions, and no form, when there is no CoinPay key', async () => {
    const page = await (await unconfigured().pricing(req('/pricing', { headers: html }))).text();
    assert.ok(!page.includes('<form'));
    assert.ok(!page.includes('<button'));
    assert.ok(page.includes('<strong>Payments are not switched on here yet.</strong>'));
    assert.ok(page.includes('<h2 id="programs">For programs</h2>'));
    assert.ok(page.includes('<code>PAYMENT-SIGNATURE</code>'));
    assert.ok(page.includes('coinpay x402 pay https://example.test/crawl --output pass.json'));
    assert.ok(page.includes('https://example.test/crawl?format=html'));
  });

  it('gives the x402 instructions, and no form, while CoinPay has no hosted checkout or it is switched off', async () => {
    const closed = selling({}, { sessionsStatus: 404 });
    const off = selling({ checkout: false });
    for (const { gateway } of [closed, off]) {
      const page = await (await gateway.pricing(req('/pricing', { headers: html }))).text();
      assert.ok(!page.includes('<form'));
      assert.ok(!page.includes('<button'));
      assert.ok(page.includes('There is no checkout button on this site.'));
      assert.ok(page.includes('href="#programs"'));
      assert.ok(page.includes('<code>PAYMENT-REQUIRED</code>'));
      assert.ok(page.includes('payable in USDC on Base, USDC on Polygon, USDC on Ethereum.'));
      assert.ok(page.includes('coinpay x402 pay "https://example.test/crawl?days=30" --output pass.json'));
      assert.ok(!page.includes('Payments are not switched on'));
    }
    assert.equal(off.cp.calls.length, 0, 'with checkout off CoinPay is never asked');
  });

  it('states the default allowances from the resolved options', async () => {
    const gateway = unconfigured();
    const o = gateway.options;
    const page = await (await gateway.pricing(req('/pricing'))).text();
    assert.ok(page.includes('<strong>People and ordinary programs</strong> read free, within the limits below.'));
    // The numbers are whatever the options resolved to, never a copy of them.
    assert.ok(page.includes(`past ${o.massScrape.perAddress.requests} page loads every hour per address, reading takes a pass. The homepage is not counted.`));
    assert.equal(o.massScrape.perAddress.windowSeconds, 3600);
    assert.ok(page.includes(`${o.suspectAllowance.requests} requests every hour per address are free, then they need a pass.`));
    assert.equal(o.suspectAllowance.windowSeconds, 3600);
    assert.ok(page.includes('(a headless browser, a browser version years out of date)'));
    assert.equal(o.botQuota, null);
    assert.ok(page.includes("on this site's charged list have no free allowance: they need a pass from the first request."));
    assert.ok(page.includes("A request wearing a search engine's name from an address that is not that engine's is treated the same way."));
    assert.ok(page.includes('<strong>Welcome crawlers:</strong> search engines and the retrieval crawlers behind AI answers that this site welcomes read free and are not counted.'));
    assert.ok(page.includes('<strong>Requests with forged browser headers</strong> need a pass from the first request.'));
    assert.ok(page.includes('While the whole site is being scraped in bulk, a page load without a pass is asked for a short browser check or a pass.'));
    assert.ok(page.includes('These are the limits of the gateway that serves this page; a site may keep others of its own.'));
    assert.ok(!page.includes('Pages read in a browser'));
    assert.ok(page.includes(`One purchase buys up to ${o.maxDays} days (30.00 USD).`));
  });

  it('says what people get and what declared crawlers get when the two differ', async () => {
    const gateway = unconfigured({ freeQuota: 100, botQuota: { requests: 10, windowSeconds: 3600 } });
    const page = await (await gateway.pricing(req('/pricing'))).text();
    assert.ok(page.includes('<strong>People and ordinary programs:</strong> 100 requests every minute per address are free, no key and no account.'));
    assert.ok(page.includes("<strong>Training crawlers and scrapers</strong> on this site's charged list: 10 requests every hour per address are free, then they need a pass."));
  });

  it('follows every switch that changes what is free', async () => {
    const gateway = unconfigured({
      freeQuota: { requests: 1, windowSeconds: 90, paths: ['/api/'], identify: () => 'k' },
      botQuota: { requests: 5, windowSeconds: 86400, paths: ['/docs/'] },
      suspectAllowance: false,
      massScrape: false,
      welcome: false,
      verifiedRetrieval: false,
      retrieval: [],
      headless: [],
      chargeSpoofedBrowsers: true,
      forgedReferrer: false,
    });
    const page = await (await gateway.pricing(req('/pricing'))).text();
    assert.ok(page.includes('1 request every 90 seconds per caller are free on <code>/api/</code>, no key and no account. Other paths are not counted.'));
    assert.ok(page.includes('5 requests every day per address are free on <code>/docs/</code>, then they need a pass. On other paths they need a pass from the first request.'));
    assert.ok(page.includes('(a browser version years out of date, a Chrome name without the headers Chrome sends) need a pass from the first request.'));
    assert.ok(!page.includes('Heavy reading'));
    assert.ok(!page.includes('Welcome crawlers'));
    assert.ok(!page.includes('search engine'));
    assert.ok(!page.includes('forged'));
    assert.ok(!page.includes('scraped in bulk'));

    // With nothing singled out there is no line about browser strings at all.
    const plain = unconfigured({ headless: [], chargeStaleBrowsers: false, massScrape: { perAddress: { requests: 9, windowSeconds: 600 }, paths: ['/i/'] } });
    const second = await (await plain.pricing(req('/pricing'))).text();
    assert.ok(!second.includes('browser name they cannot back up'));
    assert.ok(second.includes('past 9 requests every 10 minutes per address to <code>/i/</code>, reading takes a pass.'));
  });

  it('names only the crawlers the site really lets through', async () => {
    // With `welcome` off a real Googlebot is counted like anyone, so the page must not call search engines free.
    const noSearch = unconfigured({ welcome: false });
    const first = await (await noSearch.pricing(req('/pricing'))).text();
    assert.ok(first.includes('<strong>Welcome crawlers:</strong> the retrieval crawlers behind AI answers that this site welcomes read free and are not counted.'));
    assert.ok(!first.includes('search engines'));
    assert.ok(!first.includes("wearing a search engine's name"), 'no list, so nobody is an impostor');
    assert.deepEqual((await (await noSearch.pricing(req('/pricing?format=json'))).json()).free.welcomeCrawlers.kinds, ['retrieval']);

    const noRetrieval = unconfigured({ verifiedRetrieval: false, retrieval: [] });
    const second = await (await noRetrieval.pricing(req('/pricing'))).text();
    assert.ok(second.includes('<strong>Welcome crawlers:</strong> search engines that this site welcomes read free and are not counted.'));
    assert.ok(!second.includes('retrieval crawlers'));

    // A retrieval name that an address-checked list claims is never believed on the name, so alone it welcomes nobody.
    const onlyChecked = unconfigured({ welcome: false, verifiedRetrieval: false, retrieval: ['OAI-SearchBot'] });
    assert.equal((await (await onlyChecked.pricing(req('/pricing?format=json'))).json()).free.welcomeCrawlers, null);
    assert.equal(onlyChecked.isWelcome(req('/x', { ua: 'OAI-SearchBot/1.0' })), false);
  });

  it('says where a browser check comes first, and what a bulk scrape changes', async () => {
    const challenged = unconfigured({ secret: 's3cret', challenge: { paths: ['/item/'] }, massScrape: false });
    const page = await (await challenged.pricing(req('/pricing'))).text();
    assert.ok(page.includes('<strong>People and ordinary programs</strong> read free, within the limits below.'));
    assert.ok(page.includes('<strong>Pages read in a browser:</strong> on <code>/item/</code>, a browser runs a one-line script check before it reads. A program that is not a welcome crawler needs a pass there.'));
    // And that is what the gate does there: a program is sold a pass on its first request.
    assert.equal((await challenged.handle(req('/item/1', { ua: 'curl/8.5.0' }))).status, 402);
    assert.equal(await challenged.handle(req('/other', { ua: 'curl/8.5.0' })), null);

    const some = unconfigured({ secret: 's3cret', challenge: { paths: ['/s/'], when: () => true } });
    assert.ok((await (await some.pricing(req('/pricing'))).text()).includes('on <code>/s/</code> (some requests only), a browser runs'));
    // Without a secret the challenge cannot be signed and is never asked, so the page does not mention it.
    const unsigned = unconfigured({ challenge: { paths: ['/item/'] } });
    assert.ok(!(await (await unsigned.pricing(req('/pricing'))).text()).includes('Pages read in a browser'));

    // coldDirect alone sells outright: no browser check is on offer.
    const cold = unconfigured({ massScrape: false, coldDirect: true });
    const coldPage = await (await cold.pricing(req('/pricing'))).text();
    assert.ok(coldPage.includes('While the whole site is being scraped in bulk, a page opened directly, not from a link, is asked for a pass.'));
    assert.ok(!coldPage.includes('browser check'));
    assert.equal((await (await cold.pricing(req('/pricing?format=json'))).json()).free.surge, 'pass');
    const quiet = unconfigured({ massScrape: false });
    assert.ok(!(await (await quiet.pricing(req('/pricing'))).text()).includes('scraped in bulk'));
  });

  it('states exactly what the gate enforces', async () => {
    const gateway = unconfigured({
      freeQuota: { requests: 6, windowSeconds: 60 },
      botQuota: { requests: 2, windowSeconds: 60, store: countingStore() },
      suspectAllowance: { requests: 4, windowSeconds: 60 },
      massScrape: false,
    });
    const { free } = await (await gateway.pricing(req('/pricing?format=json'))).json();
    /** How many of ten requests from one address read before the gate sells. */
    const reads = async (gw, init, path = (i) => `/a/${i}`) => {
      let through = 0;
      for (let i = 0; i < 10; i++) if ((await gw.handle(req(path(i), init))) === null) through += 1;
      return through;
    };
    const from = (ip, headers = {}) => ({ 'x-real-ip': ip, accept: 'application/json', ...headers });
    assert.equal(await reads(gateway, { headers: from('198.51.100.11') }), free.people.requests);
    assert.equal(await reads(gateway, { ua: GPTBOT, headers: from('198.51.100.12') }), free.crawlers.requests);
    assert.equal(await reads(gateway, { ua: 'Mozilla/5.0 HeadlessChrome/120.0', headers: from('198.51.100.13') }), free.suspectBrowsers.requests);

    // The defaults: a charged crawler reads nothing free, and one address loads so many pages.
    const plain = unconfigured({ massScrape: { perAddress: { requests: 4, windowSeconds: 60 }, report: false } });
    const stated = (await (await plain.pricing(req('/pricing?format=json'))).json()).free;
    assert.equal(stated.crawlers.requests, 0);
    assert.equal(await reads(plain, { ua: GPTBOT, headers: from('198.51.100.14') }), 0);
    assert.equal(await reads(plain, { headers: from('198.51.100.15', { accept: 'text/html' }) }), stated.pageLoads.requests);
    assert.equal(await reads(plain, { headers: from('198.51.100.16', { accept: 'text/html' }) }, () => '/'), 10, 'the homepage is not counted');
  });

  it('names the term as it is when a pass is not a day, and the pass header in use', async () => {
    const gateway = unconfigured({ passMinutes: 60, maxDays: 12, priceCents: 25, header: 'X-Reader-Pass' });
    const page = await (await gateway.pricing(req('/pricing'))).text();
    assert.ok(page.includes('0.25 USD buys a pass for one hour.'));
    assert.ok(page.includes('for one hour of requests</span>'));
    assert.ok(page.includes('One purchase buys up to 12 × one hour (3.00 USD).'));
    assert.ok(page.includes('<code>x-reader-pass</code>'));
    assert.ok(page.includes('?days=12"'));

    const single = await (await unconfigured({ maxDays: 1 }).pricing(req('/pricing'))).text();
    assert.ok(single.includes('One purchase buys up to one day.'));
    assert.ok(!single.includes('?days='));
    assert.ok(!single.includes('whole multiple'));
  });

  it('does not call a pass a day in the Buy form when it is not one, and leaves the sales page as it was', async () => {
    const { gateway } = selling({ passMinutes: 60, maxDays: 12, priceCents: 25, massScrape: false });
    const pricing = await (await gateway.pricing(req('/pricing', { headers: html }))).text();
    assert.ok(pricing.includes('<h2>Buy a pass</h2>'));
    assert.ok(pricing.includes('Pay 0.25 USD for one hour with any coin CoinPay takes or with PayPal.'));
    assert.ok(pricing.includes('<label class="mut" for="pass-days">How many</label>'));
    assert.ok(pricing.includes('<button type="submit">Buy a pass</button>'));
    assert.ok(pricing.includes('Up to 12 × one hour at once.'));
    for (const dayWords of ['Buy a day pass', 'USD a day', 'days at once', '>Days<', 'one day']) {
      assert.ok(!pricing.includes(dayWords), dayWords);
    }
    // Same endpoint and the same fields: only the words around them differ.
    assert.ok(pricing.includes('<form method="post" action="/crawl/checkout">'));
    assert.ok(pricing.includes('name="days" min="1" max="12" value="1"'));
    const sales = await (await gateway.handle(req('/x', { ua: GPTBOT, headers: html }))).text();
    assert.ok(sales.includes('<h2>Buy a day pass</h2>'));
    assert.ok(sales.includes('<label class="mut" for="pass-days">Days</label>'));
  });

  it('lists what a pass unlocks, the Power Key, and XNO only when the site takes it', async () => {
    const { gateway } = selling({ benefits: ['Bulk export', 'No <limit>'] });
    const page = await (await gateway.pricing(req('/pricing'))).text();
    assert.ok(page.includes('<li>Bulk export</li>'));
    assert.ok(page.includes('<li>No &lt;limit&gt;</li>'));
    assert.ok(page.includes('Power Key'));
    assert.ok(!page.includes('XNO'));
    const noKeys = await (await unconfigured({ powerKeys: false }).pricing(req('/pricing'))).text();
    assert.ok(!noKeys.includes('Power Key'));
  });

  it('escapes the site name and stays one page for everyone', async () => {
    const gateway = unconfigured({ siteName: 'A & B <script>' });
    const page = await (await gateway.pricing(req('/pricing'))).text();
    assert.ok(page.includes('<title>Pricing · A &amp; B &lt;script&gt;</title>'));
    assert.ok(!page.includes('<script'));

    // No cookie is read and none is set: the same bytes with and without one.
    const { gateway: g } = selling();
    const bare = await g.pricing(req('/pricing', { headers: html }));
    const withCookie = await g.pricing(req('/pricing', { ua: GPTBOT, headers: { ...html, cookie: 'crawl_pass=cp_x.y; x402_checkout=z; session=1' } }));
    assert.equal(bare.headers.get('set-cookie'), null);
    assert.equal(withCookie.headers.get('set-cookie'), null);
    assert.equal(await bare.text(), await withCookie.text());
  });

  it('is cached publicly for a short time', async () => {
    const gateway = unconfigured();
    for (const [path, headers] of [['/pricing', html], ['/pricing', {}], ['/pricing?format=html', json], ['/pricing?format=json', html], ['/pricing?format=json', json]]) {
      const res = await gateway.pricing(req(path, { headers }));
      assert.equal(res.headers.get('cache-control'), 'public, max-age=300', path);
      assert.equal(res.headers.get('vary'), 'Accept');
      assert.equal(res.headers.get('set-cookie'), null);
    }
    // JSON picked by Accept alone shares the page's address, so a shared cache must not keep it for the next browser.
    const negotiated = await gateway.pricing(req('/pricing', { headers: json }));
    assert.match(negotiated.headers.get('content-type'), /json/);
    assert.equal(negotiated.headers.get('cache-control'), 'private, max-age=300');
    assert.equal(negotiated.headers.get('vary'), 'Accept');
  });

  it('states an allowance the site counts itself when one is handed in', async () => {
    const gateway = unconfigured({ freeQuota: 100 });
    const page = await (await gateway.pricing(req('/pricing'), { quota: { requests: 500, windowSeconds: 60 } })).text();
    assert.ok(page.includes('500 requests every minute per caller are free, no key and no account.'));
    assert.ok(!page.includes('100 requests'));
    // Anything that is not an allowance is ignored, and the gateway's own stands.
    for (const quota of [null, {}, { requests: 0, windowSeconds: 60 }, { requests: 5 }, { requests: 'many', windowSeconds: 60 }, { params: {} }]) {
      const own = await (await gateway.pricing(req('/pricing'), { quota })).text();
      assert.ok(own.includes('100 requests every minute per address are free'));
    }
  });

  it('renders from a plain context too', () => {
    const page = renderPricingPage({
      siteName: 'Example',
      siteUrl: 'https://example.test',
      pricingUrl: 'https://example.test/pricing',
      buyUrl: 'https://example.test/crawl',
      howUrl: 'https://example.test/crawl?format=html',
      price: '1.00 USD',
      minutes: 1440,
      maxDays: 3,
      header: 'x-crawl-pass',
      enabled: true,
    });
    assert.ok(page.includes('<title>Pricing · Example</title>'));
    assert.ok(page.includes('One purchase buys up to 3 days.'));
  });
});

describe('the pricing page (JSON)', () => {
  it('carries the same facts under stable keys', async () => {
    const { gateway } = selling({
      priceCents: 250,
      maxDays: 7,
      freeQuota: { requests: 250, windowSeconds: 120 },
      botQuota: { requests: 10, windowSeconds: 60, paths: ['/docs/'] },
      benefits: ['Bulk export'],
    });
    const res = await gateway.pricing(req('/pricing', { headers: json }));
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await res.json(), {
      site: { name: 'Example', url: 'https://example.test' },
      free: {
        people: { requests: 250, windowSeconds: 120, per: 'address', paths: null },
        pageLoads: { requests: 120, windowSeconds: 3600, per: 'address', paths: null },
        crawlers: { requests: 10, windowSeconds: 60, per: 'address', paths: ['/docs/'], impostors: true },
        suspectBrowsers: { requests: 20, windowSeconds: 3600, per: 'address', paths: null, kinds: ['headless', 'stale'] },
        welcomeCrawlers: { requests: null, windowSeconds: null, per: 'address', paths: null, kinds: ['search', 'retrieval'] },
        challenge: null,
        forgedReferrer: true,
        surge: 'check',
      },
      pass: {
        usdPerDay: 2.5,
        maxDays: 7,
        minutes: 1440,
        price: '2.50 USD',
        header: 'x-crawl-pass',
        unlocks: ['Bulk export'],
        buy: 'https://example.test/crawl',
      },
      checkout: 'coinpay',
      how: 'https://example.test/crawl?format=html',
    });
  });

  it('reads every number off the gateway, with null for a rule the site does not have', async () => {
    const gateway = unconfigured({ massScrape: false, suspectAllowance: false, welcome: false, verifiedRetrieval: false, retrieval: [], forgedReferrer: false, priceCents: 33.3 });
    const doc = await (await gateway.pricing(req('/pricing?format=json'))).json();
    assert.deepEqual(Object.keys(doc), ['site', 'free', 'pass', 'checkout', 'how']);
    assert.deepEqual(Object.keys(doc.free), ['people', 'pageLoads', 'crawlers', 'suspectBrowsers', 'welcomeCrawlers', 'challenge', 'forgedReferrer', 'surge']);
    assert.deepEqual(Object.keys(doc.pass), ['usdPerDay', 'maxDays', 'minutes', 'price', 'header', 'unlocks', 'buy']);
    assert.deepEqual(doc.free.people, { requests: null, windowSeconds: null, per: 'address', paths: null });
    assert.equal(doc.free.pageLoads, null);
    assert.deepEqual(doc.free.crawlers, { requests: 0, windowSeconds: null, per: 'address', paths: null, impostors: false });
    assert.deepEqual(doc.free.suspectBrowsers, { requests: 0, windowSeconds: null, per: 'address', paths: null, kinds: ['headless', 'stale'] });
    assert.equal(doc.free.welcomeCrawlers, null);
    assert.equal(doc.free.challenge, null);
    assert.equal(doc.free.forgedReferrer, false);
    assert.equal(doc.free.surge, null);
    assert.equal(doc.pass.usdPerDay, 0.333);
    assert.equal(doc.pass.maxDays, gateway.options.maxDays);
    assert.deepEqual(doc.pass.unlocks, []);
    assert.equal(doc.checkout, null, 'nothing is on sale without a key');
  });

  it('says x402 when the site sells but has no hosted checkout', async () => {
    const { gateway } = selling({}, { sessionsStatus: 404 });
    const doc = await (await gateway.pricing(req('/pricing', { headers: json }))).json();
    assert.equal(doc.checkout, 'x402');
    const off = selling({ checkout: false });
    assert.equal((await (await off.gateway.pricing(req('/pricing', { headers: json }))).json()).checkout, 'x402');
  });

  it('picks the format from ?format= first, then from Accept, and defaults to the page', async () => {
    const gateway = unconfigured();
    const type = async (path, headers = {}) => (await gateway.pricing(req(path, { headers }))).headers.get('content-type');
    assert.match(await type('/pricing', json), /json/);
    assert.match(await type('/pricing?format=json', html), /json/);
    assert.match(await type('/pricing?format=html', json), /html/);
    assert.match(await type('/pricing', html), /html/);
    assert.match(await type('/pricing', { accept: '*/*' }), /html/);
    assert.match(await type('/pricing'), /html/);
    assert.match(await type('/pricing', { accept: 'text/html, application/json' }), /html/);
  });
});

describe('pricing: HEAD and other methods', () => {
  it('answers HEAD like GET without a body, and without asking CoinPay', async () => {
    const { gateway, cp } = selling();
    for (const headers of [html, json]) {
      const asked = cp.calls.length;
      const head = await gateway.pricing(req('/pricing', { method: 'HEAD', headers }));
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
      assert.equal(cp.calls.length, asked, 'a HEAD builds no page, so it asks CoinPay nothing');
      const get = await gateway.pricing(req('/pricing', { headers }));
      assert.deepEqual([...head.headers], [...get.headers]);
    }
  });

  it('answers anything else 405', async () => {
    const gateway = unconfigured();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await gateway.pricing(req('/pricing', { method }));
      assert.equal(res.status, 405);
      assert.equal(res.headers.get('allow'), 'GET, HEAD');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('set-cookie'), null);
    }
  });

  it('spends nothing from any allowance', async () => {
    const stores = { free: countingStore(), bot: countingStore(), suspect: countingStore(), mass: countingStore() };
    const gateway = unconfigured({
      freeQuota: { requests: 2, windowSeconds: 60, store: stores.free },
      botQuota: { requests: 2, windowSeconds: 60, store: stores.bot },
      suspectAllowance: { requests: 2, windowSeconds: 60, store: stores.suspect },
      massScrape: { perAddress: { requests: 2, windowSeconds: 60, store: stores.mass }, report: false },
    });
    for (const ua of [CHROME, GPTBOT, 'HeadlessChrome/120.0']) {
      for (let i = 0; i < 5; i++) {
        assert.equal((await gateway.pricing(req('/pricing', { ua, headers: html }))).status, 200);
        assert.equal((await gateway.pricing(req('/pricing', { ua, headers: json }))).status, 200);
      }
    }
    assert.deepEqual(Object.values(stores).map((s) => s.hits), [0, 0, 0, 0]);
  });
});

/**
 * One request through a middleware and then an app, the way Hono runs it: the
 * context holds the response, a middleware may return one or assign `c.res`,
 * and assigning over a response already held copies the held one's headers
 * onto the new one (Hono's own rule, and the reason the adapter clears first).
 */
function honoLike(middleware, app = () => new Response('404 Not Found', { status: 404 })) {
  return async (request) => {
    let held;
    let finalized = false;
    const c = {
      req: { raw: request },
      get res() {
        return held;
      },
      set res(next) {
        if (held && next) {
          next = new Response(next.body, next);
          for (const [k, v] of held.headers.entries()) {
            if (k === 'content-type') continue;
            if (k === 'set-cookie') next.headers.append(k, v);
            else next.headers.set(k, v);
          }
        }
        held = next;
        finalized = true;
      },
    };
    const returned = await middleware(c, async () => {
      c.res = await app(request);
    });
    if (returned && !finalized) c.res = returned;
    return c.res;
  };
}

const notFound = () =>
  new Response('<h1>app 404</h1>', { status: 404, headers: { 'content-type': 'text/html', 'set-cookie': 'sid=abc; Path=/', 'cache-control': 'no-store', 'x-app': '1' } });

describe('Hono: the pricing fallback', () => {
  it('replaces an app 404 on GET and HEAD of /pricing and /pricing/', async () => {
    const run = honoLike(x402Gateway(unconfigured()), notFound);
    for (const path of ['/pricing', '/pricing/']) {
      for (const ua of [CHROME, GPTBOT]) {
        const res = await run(req(path, { ua, headers: html }));
        assert.equal(res.status, 200, `${path}`);
        assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
        assert.equal(res.headers.get('set-cookie'), null, "the 404's cookie does not ride along");
        assert.equal(res.headers.get('x-app'), null);
        const page = await res.text();
        assert.ok(page.includes('<title>Pricing · Example</title>'));
        assert.ok(page.includes('<link rel="canonical" href="https://example.test/pricing">'));
        assert.ok(!page.includes('app 404'));

        const head = await run(req(path, { ua, method: 'HEAD', headers: html }));
        assert.equal(head.status, 200);
        assert.equal(await head.text(), '');
        assert.match(head.headers.get('content-type'), /^text\/html/);
      }
    }
    const doc = await (await run(req('/pricing', { headers: json }))).json();
    assert.equal(doc.site.url, 'https://example.test');
    assert.equal((await run(req('/pricing?format=json'))).headers.get('content-type'), 'application/json; charset=utf-8');
  });

  it('never touches an app that has its own /pricing, whatever it answers', async () => {
    for (const own of [
      new Response('our plans', { status: 200, headers: { 'x-app': '1' } }),
      new Response(null, { status: 302, headers: { location: '/plans' } }),
      new Response(null, { status: 308, headers: { location: '/pricing' } }),
      new Response('gone', { status: 410 }),
      new Response('broken', { status: 500 }),
    ]) {
      let called = 0;
      const run = honoLike(x402Gateway(unconfigured()), () => {
        called += 1;
        return own;
      });
      const path = own.status === 308 ? '/pricing/' : '/pricing';
      const res = await run(req(path, { headers: html }));
      assert.equal(res, own, `the app's own ${own.status} goes out as it is`);
      assert.equal(called, 1);
    }
  });

  it('does nothing for any other path or method', async () => {
    const store = countingStore();
    const gateway = unconfigured({ freeQuota: { requests: 100, windowSeconds: 60, store }, massScrape: false });
    const run = honoLike(x402Gateway(gateway), notFound);
    for (const path of ['/pricing/plans', '/pricingx', '/Pricing', '/en/pricing', '/pricing.json', '/', '/nope']) {
      const res = await run(req(path, { headers: html }));
      assert.equal(res.status, 404, path);
      assert.ok((await res.text()).includes('app 404'), path);
      assert.equal(res.headers.get('x-app'), '1');
    }
    assert.equal(store.hits, 7, 'each was counted by the gate as before');
    // The crawl gate still answers a charged crawler everywhere else.
    assert.equal((await run(req('/nope', { ua: GPTBOT }))).status, 402);
    assert.equal((await run(req('/pricing/plans', { ua: GPTBOT }))).status, 402);
    // A write to /pricing is the app's business, gated as any request is.
    const post = await run(req('/pricing', { method: 'POST' }));
    assert.equal(post.status, 404);
    assert.ok((await post.text()).includes('app 404'));
    assert.equal(store.hits, 8);
    assert.equal((await run(req('/pricing', { ua: GPTBOT, method: 'POST' }))).status, 402);
  });

  it('does nothing when pricingFallback is false', async () => {
    const store = countingStore();
    const gateway = unconfigured({ pricingFallback: false, freeQuota: { requests: 100, windowSeconds: 60, store }, massScrape: false });
    const run = honoLike(x402Gateway(gateway), notFound);
    for (const path of ['/pricing', '/pricing/']) {
      const res = await run(req(path, { headers: html }));
      assert.equal(res.status, 404);
      assert.ok((await res.text()).includes('app 404'));
      assert.equal(res.headers.get('set-cookie'), 'sid=abc; Path=/');
      assert.equal((await run(req(path, { ua: GPTBOT }))).status, 402, 'the gate answers first, as before 0.23');
    }
    assert.equal(store.hits, 2, 'and the request is counted, as before 0.23');
    assert.equal(gateway.isPricingFallback(req('/pricing')), false);
    // The page itself is still there for a site that mounts it by hand.
    assert.equal((await gateway.pricing(req('/pricing'))).status, 200);
  });

  it('does not spend the read allowance', async () => {
    const stores = { free: countingStore(), bot: countingStore(), suspect: countingStore(), mass: countingStore() };
    const gateway = unconfigured({
      freeQuota: { requests: 2, windowSeconds: 60, store: stores.free },
      botQuota: { requests: 2, windowSeconds: 60, store: stores.bot },
      suspectAllowance: { requests: 2, windowSeconds: 60, store: stores.suspect },
      massScrape: { perAddress: { requests: 2, windowSeconds: 60, store: stores.mass }, report: false },
    });
    const run = honoLike(x402Gateway(gateway), notFound);
    for (const ua of [CHROME, GPTBOT, 'HeadlessChrome/120.0']) {
      for (let i = 0; i < 6; i++) {
        assert.equal((await run(req('/pricing', { ua, headers: html }))).status, 200);
        assert.equal((await run(req('/pricing/', { ua, method: 'HEAD', headers: html }))).status, 200);
      }
    }
    assert.deepEqual(Object.values(stores).map((s) => s.hits), [0, 0, 0, 0]);
    // So the whole allowance is still there: two reads pass, the third is sold.
    const plain = { accept: 'application/json' };
    assert.equal((await run(req('/api/a', { headers: plain }))).status, 404);
    assert.equal((await run(req('/api/b', { headers: plain }))).status, 404);
    assert.equal((await run(req('/api/c', { headers: plain }))).status, 402);
    assert.equal(stores.free.hits, 3);
  });

  it('answers at a custom pricingPath, and only there', async () => {
    for (const pricingPath of ['/plans', '/plans/']) {
      const gateway = unconfigured({ pricingPath, massScrape: false });
      assert.equal(gateway.options.pricingPath, '/plans');
      const run = honoLike(x402Gateway(gateway), notFound);
      const page = await (await run(req('/plans', { headers: html }))).text();
      assert.ok(page.includes('<title>Pricing · Example</title>'));
      assert.ok(page.includes('<link rel="canonical" href="https://example.test/plans">'));
      assert.equal((await run(req('/plans/', { headers: html }))).status, 200);
      assert.equal((await run(req('/pricing', { headers: html }))).status, 404);
      assert.equal((await run(req('/pricing', { ua: GPTBOT }))).status, 402);
    }
    // Anything that is not an absolute path falls back to /pricing.
    for (const bad of [undefined, null, '', 'plans', '/', '//evil.test/x', 7]) {
      assert.equal(unconfigured({ pricingPath: bad }).options.pricingPath, '/pricing');
    }
  });

  it('keeps a denied network refused and a payment proof on its way to the sale', async () => {
    const gateway = unconfigured({ denyCidrs: ['198.51.100.0/24'] });
    const run = honoLike(x402Gateway(gateway), notFound);
    const denied = await run(req('/pricing', { headers: { 'x-real-ip': '198.51.100.7' } }));
    assert.equal(denied.status, 403);
    const paying = await run(req('/pricing', { headers: { 'x-payment': 'not-a-proof' } }));
    assert.equal(paying.status, 402);
    assert.equal(gateway.isPricingFallback(req('/pricing', { headers: { 'payment-signature': 'x' } })), false);
    assert.equal(gateway.isPricingFallback(req('/pricing')), true);
  });

  it('leaves the gateway\'s own addresses alone when pricingPath names one', async () => {
    // A site whose sales page already lives at /pricing keeps exactly that.
    const gateway = unconfigured({ path: '/pricing' });
    assert.equal(gateway.isPricingFallback(req('/pricing')), false);
    const run = honoLike(x402Gateway(gateway), notFound);
    assert.equal((await run(req('/pricing', { headers: html }))).status, 402);
    for (const pricingPath of ['/crawl', '/crawl/checkout', '/.well-known/x402-verify']) {
      assert.equal(unconfigured({ pricingPath }).isPricingFallback(req(pricingPath)), false, pricingPath);
    }
  });

  it('gives no fallback to a wrapper that only has handle, and keeps the 404 if the page cannot be built', async () => {
    const gateway = unconfigured({ massScrape: false });
    const wrapped = honoLike(x402Gateway({ handle: (request) => gateway.handle(request) }), notFound);
    assert.equal((await wrapped(req('/pricing', { headers: html }))).status, 404);
    assert.equal((await wrapped(req('/pricing', { ua: GPTBOT }))).status, 402);

    const broken = honoLike(
      x402Gateway({
        handle: gateway.handle,
        isPricingFallback: gateway.isPricingFallback,
        pricing: async () => {
          throw new Error('boom');
        },
      }),
      notFound,
    );
    const res = await broken(req('/pricing', { headers: html }));
    assert.equal(res.status, 404);
    assert.ok((await res.text()).includes('app 404'));
  });

  it('only asks about GET and HEAD of the exact address', () => {
    const gateway = unconfigured();
    const yes = [req('/pricing'), req('/pricing/'), req('/pricing', { method: 'HEAD' }), req('/pricing?format=json'), req('/pricing', { ua: GPTBOT })];
    const no = [req('/pricing', { method: 'POST' }), req('/pricing', { method: 'OPTIONS' }), req('/pricing//'), req('/pricing/x'), req('/crawl'), req('/')];
    for (const r of yes) assert.equal(gateway.isPricingFallback(r), true, `${r.method} ${r.url}`);
    for (const r of no) assert.equal(gateway.isPricingFallback(r), false, `${r.method} ${r.url}`);
  });
});

describe('Next: pricingRoute', () => {
  it('returns the response gateway.pricing returns', async () => {
    const { gateway } = selling({ freeQuota: 100 });
    const GET = pricingRoute(gateway);
    for (const [path, headers] of [['/pricing', html], ['/pricing', json], ['/pricing?format=json', {}]]) {
      // Next hands a route handler a second argument; it must not be read as the context.
      const viaRoute = await GET(req(path, { headers }), { params: Promise.resolve({}) });
      const direct = await gateway.pricing(req(path, { headers }));
      assert.equal(viaRoute.status, direct.status);
      assert.deepEqual([...viaRoute.headers], [...direct.headers]);
      assert.equal(await viaRoute.text(), await direct.text());
    }
    const head = await GET(req('/pricing', { method: 'HEAD' }));
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal((await GET(req('/pricing', { method: 'POST' }))).status, 405);
  });

  it('passes a handed-in allowance through', async () => {
    const gateway = unconfigured();
    const GET = pricingRoute(gateway, { quota: { requests: 500, windowSeconds: 60 } });
    const doc = await (await GET(req('/pricing', { headers: json }))).json();
    assert.deepEqual(doc.free.people, { requests: 500, windowSeconds: 60, per: 'caller', paths: null });
  });

  it('adds no fallback to the proxy: it gates /pricing as it always has, and openPaths opens it', async () => {
    const store = countingStore();
    const gated = x402Proxy(unconfigured({ freeQuota: { requests: 100, windowSeconds: 60, store }, massScrape: false }));
    assert.equal((await gated(req('/pricing', { ua: GPTBOT }))).status, 402);
    assert.equal(await gated(req('/pricing')), undefined);
    assert.equal(store.hits, 1);

    const open = x402Proxy(unconfigured({ openPaths: ['/pricing'], freeQuota: { requests: 100, windowSeconds: 60, store }, massScrape: false }));
    assert.equal(await open(req('/pricing', { ua: GPTBOT })), undefined);
    assert.equal(await open(req('/pricing')), undefined);
    assert.equal(store.hits, 1, 'an open path is not counted');
  });
});

describe('pricing: nothing else moved', () => {
  it('leaves handle() as it was for /pricing', async () => {
    const gateway = unconfigured({ massScrape: false });
    assert.equal((await gateway.handle(req('/pricing', { ua: GPTBOT }))).status, 402);
    assert.equal(await gateway.handle(req('/pricing')), null);
    assert.equal(gateway.options.pricingFallback, true);
    assert.equal(gateway.options.pricingPath, '/pricing');
  });
});
