# @profullstack/x402-gateway

Sell crawl access to AI training crawlers, by the day, over [x402](https://x402.org), settled by [CoinPay](https://coinpayportal.com).

People read your site free. So do search engines and retrieval crawlers behind AI answers, because they send readers back. Training crawlers get 100 free requests per minute to evaluate the site and build an integration. After that allowance, a protected page answers `402 Payment Required` with an x402 offer; payment returns a signed pass that opens the site for a day.

A crawler that wants longer buys more days in one payment. `?days=7` on the sales page quotes seven days at the daily price, and the days a proof buys are read off the value it authorizes, so paying seven times the price — however it was asked for — returns a pass that expires seven days out. `maxDays` caps how many one proof can buy.

One middleware. No database. Runs in Node, Bun and at the edge.

```
npm install @profullstack/x402-gateway
```

## What it does

| Visitor | Gets |
| --- | --- |
| A person, Googlebot, Bingbot, Applebot, OAI-SearchBot, Claude-SearchBot, PerplexityBot… | the site, untouched |
| GPTBot, ClaudeBot, CCBot, meta-externalagent, Bytespider, Applebot-Extended… | 100 free requests per minute to evaluate the site and build an integration, then `402` with an x402 offer |
| Anyone at `/crawl` | the sales page (HTML, or always with `?format=html`) or the offer (JSON), and the place to pay. The 402 prose points at `/crawl?format=html`, so a client that sent no Accept header still reaches the explanation |
| A request with a valid pass | the site |

The sales page explains the price, how to pay with an x402 client, and how to pay with the CoinPay CLI:

```
npm install -g @profullstack/coinpay
coinpay x402 pay https://your-site.com/crawl --output pass.json
curl -H "x-crawl-pass: $(node -p "require('./pass.json').pass")" https://your-site.com/
```

## Hono

```js
import { Hono } from 'hono';
import { createGateway } from '@profullstack/x402-gateway';
import { x402Gateway } from '@profullstack/x402-gateway/hono';

const gateway = createGateway({
  siteUrl: 'https://your-site.com',
  coinpay: { apiKey: process.env.COINPAY_X402_KEY },
  payTo: process.env.CRAWL_PAY_TO,
});

const app = new Hono();
app.use('*', x402Gateway(gateway));
app.get('/robots.txt', (c) => c.text(gateway.robotsTxt({ disallow: ['/login', '/api/'] })));
```

## Next.js

`src/proxy.ts` on Next 16, `middleware.ts` before that. One per app; if you already have one, compose.

```ts
import { createGateway } from '@profullstack/x402-gateway';
import { x402Proxy } from '@profullstack/x402-gateway/next';

export const gateway = createGateway({
  siteUrl: 'https://your-site.com',
  coinpay: { apiKey: process.env.COINPAY_X402_KEY },
  payTo: process.env.CRAWL_PAY_TO,
});

export const proxy = x402Proxy(gateway);
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
```

```ts
// app/robots.txt/route.ts
import { robotsRoute } from '@profullstack/x402-gateway/next';
import { gateway } from '../../proxy';
export const GET = robotsRoute(gateway, { disallow: ['/login', '/api/'] });
```

## Anything else

`gateway.handle(request)` takes a Fetch `Request` and resolves to a `Response` to send, or `null` to carry on. Wrap it in ten lines for whatever you run.

## Options

| Option | Default | |
| --- | --- | --- |
| `siteUrl` | required | canonical origin, no trailing slash |
| `coinpay.apiKey` | | a **scoped** CoinPay key (`cp_live_…`, from the business's API Keys tab) with `payments:create`. The legacy business key is refused by CoinPay's x402 routes. |
| `payTo` | | EVM address that receives the USDC, on Base, Polygon and Ethereum alike |
| `nano` | off | `{ payTo: 'nano_…', rate }`: also offer XNO on network `nano`, paid straight to that address. `rate` is the price of 1 XNO in `currency` (a number, or a function read per offer); the amount is in raw (10^30 per XNO), rounded up. `xrb_` payees are rewritten to `nano_`. The buyer sends the block first and presents its hash, so a rate that moves between quote and proof refuses a payment already sent: keep it steady. CoinPay refuses every Nano proof unless its `NANO_RPC_URL` points at a Nano node |
| `priceCents` | `100` | |
| `passMinutes` | `1440` | a day: the term one price buys |
| `maxDays` | `30` | the most terms one proof may buy at once |
| `header` | `x-crawl-pass` | where the pass goes; `Authorization: Bearer` works too |
| `path` | `/crawl` | the sales page |
| `openPaths` | `[]` | extra paths a refused crawler may read (`robots.txt`, every sitemap (`/sitemap*.xml`, `/sitemaps/`), the sales page, `security.txt` and `.well-known/` always are) |
| `verifyBadge` | `true` | answer `GET /.well-known/x402-verify` with the accepted methods, payee and price (see below); `false` leaves the path to the site |
| `pricingFallback` | `true` | Hono adapter only: answer GET and HEAD of `pricingPath` with the pricing page when the app itself answers 404 there (see "A pricing page for every site"). An app with its own route is never touched; `false` restores the adapter as it was before 0.23 |
| `pricingPath` | `/pricing` | the address the pricing fallback answers, with or without a trailing slash |
| `isPaidAgent` | training + scraper + headless lists | `(userAgent) => boolean` |
| `botQuota` | off | opt-in (e.g. `100`) free development requests per minute for declared paid crawlers; accepts the same store and identity options as `freeQuota`, or `false` to disable |
| `scrapers` | `SCRAPER_AGENTS` | SEO resellers (AhrefsBot, SemrushBot, MJ12bot, DataForSeoBot, ...): charged and refused in robots.txt |
| `headless` | `HEADLESS_AGENTS` | headless browsers that name themselves (Lightpanda, HeadlessChrome, PhantomJS): charged past `suspectAllowance` |
| `aiIndex` | none | extra agents to charge and refuse in robots.txt. Since 0.10 the AI answer-engine indexers (`AI_INDEX_AGENTS`: meta-webindexer, YouBot, ExaSearchBot, AionBot) are welcome retrieval crawlers; pass `aiIndex: AI_INDEX_AGENTS` to charge them anyway |
| `verifiedRetrieval` | `VERIFIED_RETRIEVAL` | retrieval crawlers believed only from their operator's published addresses (OAI-SearchBot, ChatGPT-User, PerplexityBot, Perplexity-User); from elsewhere they are metered. Other retrieval and AI chat fetchers (Claude-User, Claude-SearchBot, Meta-ExternalFetcher, DuckAssistBot, MistralAI-User, the AI indexers) publish no addresses and are believed by name |
| `chargeImpostors` | `true` | a request wearing a `welcome` crawler's name (Googlebot, bingbot, Applebot, DuckDuckBot, Cloudflare-*) from an address outside that operator's published list is charged. Never judged without a readable address |
| `challenge` | off | `{ paths: ['/i/'], cookie?: 'pf_js', work?: 0, when?: (request, url) => boolean }`: every GET to these paths (that `when` accepts, if given) must run a one-line script (sets a per-address, per-day HMAC cookie and reloads) or gets a 402. Welcome crawlers (address-verified search crawlers, retrieval crawlers, AI chat fetchers) skip it; a client that did not ask for HTML gets the JSON offer instead of the script; sessions and passes never see it. For residential swarms that wear a current browser string and never run the page. Set `work` (bits; `true` = 16, max 24) to make the script also solve a SHA-256 proof of work before it sets the cookie (`<token>.<nonce>`): ~250 ms at 16 bits on a desktop, once per address per day, but per page for a swarm that drives real headless Chrome and rotates its address every page. `navigator.webdriver` browsers are not given the cookie. Set `css: true` (path `cssPath`, default `/__pf/c/`) to also require a second cookie that only fetching a per-address stylesheet linked from the page sets: scrapers that block stylesheets to save bandwidth never pass (nichedb, 2026-10-21: 11 of 5,394 swarm addresses ever loaded CSS). |
| `chargeStaleBrowsers` | `true` | charge a desktop Chrome/Edge/Firefox string about two years behind its auto-updates, **only when it does not ask the way a browser does**. Since 0.15.3 a stale string asking for a page (`Accept: text/html`), a page subresource (`Sec-Fetch-Dest: document/image/style/script/font...`) or a Next.js client navigation (`RSC`) reads it like anyone else, with no challenge: age cannot tell a person on a pinned office build from a rotation pool, and refusing a person is the worse mistake. A script wearing a copied string and asking for `*/*` or JSON is still charged. Phones, Firefox ESRs and the last version an old OS can run are never judged |
| `welcome` | `WELCOME_CRAWLERS` | Googlebot, bingbot and Applebot read unmetered when their address is in the operator's published range. A copied string from anywhere else is metered like everyone; `false` turns this off |
| `training`, `retrieval` | the lists in `./agents` | |
| `secret` | the CoinPay key | pass signing secret |
| `page` | built in | `(ctx) => html` |
| `contact` | | mailto: or URL for bulk deals |
| `onSale` | | `({ payer, ref, token, expiresAt, userAgent, priceCents, days, totalCents, currency, property, resourcePath, ipHash, source, ... }) => …`, for accounting. `source` is `'x402'` or `'checkout'` (which adds `email`, `accountId`, `checkoutSessionId`); a checkout sale can be reported by both the return page and the webhook, so dedupe on `ref` |
| `onEvent` | | `(event) => …`, since 0.24: lifecycle reports (`challenge`, `proof`, `verified`, `failed`, `unavailable`, `pending`, `pass_use`, `free_use`, `recovered`). Never awaited; a throw is ignored. See the changelog for `recovered` |
| `property` | the siteUrl hostname | the site a sale is recorded for, sent to CoinPay with every settle. A function `(request) => string` reads it per request, e.g. from `Host` |
| `ipSalt` | the pass secret | key for the address hash recorded with a sale (the address itself is never sent) |
| `checkout` | on, with `coinpay.apiKey` | the human "Buy a day pass" button: `{ apiKey?, baseUrl?, account?: (request) => userId, expiresInMinutes? }`. `false` hides it. Shown only while CoinPay answers `/api/checkout/sessions` |
| `passCookie` | `crawl_pass` | cookie a pass is also read from (the checkout return page sets it) |

| `denyCidrs` | `[]` | IPv4 ranges answered with a tiny `403` before anything else. For a VPS fleet that spoofs a browser: hosting ranges serve no readers. |
| `chargeHosting` | off | `true`, an array of IPv4 ranges, or `{ extra }`: a browser user agent from a cloud or hosting network is sold a pass (0.25). |
| `trustedCrawlers` | `[]` | `[{ userAgent, cidrs }]`: your own crawlers, matched by name AND address, read free and uncounted (0.25). |
| `chargeSpoofedBrowsers` | `false` | charge a request that claims `Chrome/…` but sends no `Sec-Fetch-Mode`. Every Chromium since 76, headless included, sends it on every request and no script or extension can remove it, so its absence means an HTTP client with a copied string. Firefox and Safari are not judged. |
| `challengeStaleBrowsers` | | no effect since 0.15.3: a stale browser string asking for a page reads it outright (a person with scripts off could not pass the challenge) |
| `exempt` | | `(request) => boolean` (may be async since 0.18.3), never charged. It must VERIFY: a signature or a session lookup. Never `cookie.includes('site_session=')`: any client can send that, and it let declared crawlers read free on every site that did it |
| `sessionCookie` | | since 0.18.3, the site's session cookie name (string, RegExp, a synchronous `(request) => boolean` predicate for any unverified signed-in signal such as a token's shape, or an array of these). Its presence is a hint, not a pass: the request is not charged for a suspect (stale or spoofed) browser string, so a signed-in person on an old browser still reads, but declared crawlers are charged, impostors are charged, and the challenge and quotas apply. Use this instead of a cookie-presence `exempt` |
| `authenticate` | | `(request) => true \| false \| null` (may be async), since 0.16: VERIFY the site's own credential (API key, session bearer). `true` is never charged, `false` (a credential presented and refused) is answered `401` JSON, `null` (no credential, or not one the site owns) carries on. A throw counts as `null`. Never return `true` for a header being present: scrapers add fake ones |
| `suspectAllowance` | `{ requests: 20, windowSeconds: 3600 }` | since 0.16, a request charged ONLY for a suspect browser string (spoofed, stale, `headless`) reads this many pages per address before the 402, so a person or an agent fetching one page reads it and a bulk crawl still pays. Takes a number (per minute) or `{ requests, windowSeconds, paths, identify, store }` like `freeQuota`; with `paths` (since 0.16.1) only those paths or prefixes (`'/'` alone means the homepage) get the allowance and everything else pays on sight, for a site whose spoof check stops an address rotation. `false` charges on the first request. Declared crawlers (GPTBot, ClaudeBot, ...) and impostors are still charged on sight |
| `appPaths` | `APP_PATHS` | extra paths never charged, added to the default sign-in, account, checkout, pay and webhook paths (plus any `/api/` route with an `auth`, `oauth`, `callback`, `login`, `signup`, `webhook(s)` or `health` segment) (`/login`, `/signup`, `/oauth`, `/dashboard`, `/checkout`, `/pay`, `/webhooks`, `/api/auth`, `/api/health`, ...; see `APP_PATHS`). Matched by whole segment. An app whose whole `/api/` is credentialed adds `'/api'`. `false` charges them like any page |
| `powerKeys` | Profullstack's | Power Keys honoured as a pass, kid to public key. `false` switches it off. See below. |
| `revokedKeys` | | Power Key subjects no longer honoured |
| `userAgent` | `<host>[/<app version>] (+<siteUrl>) x402-gateway/<v>` | since 0.18.2, the User-Agent on every call the gateway makes (CoinPay verify/settle and hosted checkout, the bot-hit report, a Nano node), so CoinPay logs and throttles name the site instead of seeing `Bun/1.4` or `node` from one shared host. The app version is `npm_package_version` when the app runs under npm/bun run. `X402_USER_AGENT` or `COINPAY_USER_AGENT` in the environment replace it |

Without `coinpay.apiKey` and `payTo`, the free development allowance still works. Paid access is unavailable after a caller uses it up.

Training crawlers and other declared paid crawlers pay from the first request. A site that wants to give them a development allowance sets `botQuota` (off by default since 0.18.1: it was 100/min in 0.17/0.18.0, which gave every training crawler ~144k free pages a day per address). It is keyed by caller address by default; its built-in store is in process, so each gateway process grants its own allowance. Provide a shared `store` to aggregate a caller's quota across processes or sites.

## One key for every site

A day pass opens one site for a day. A [Power Key](https://profullstack.com/shop) opens every Profullstack property for the term encoded in it, including the $29/30-day Premier Developer Access plan. A lifetime key does not expire. Power Keys are Ed25519-signed tokens from [`@profullstack/keys`](https://www.npmjs.com/package/@profullstack/keys), and the gateway verifies them offline with the public key that package ships, so a site honours them with no configuration and no call to anyone.

A client sends it as `Authorization: Bearer pfs_...`, in `x-power-key`, or as `x-api-key`. `passFrom` reads it and `verifyPass` verifies it, so a throttle built on the gateway skips it the same way it skips a day pass. The 402 body carries `powerKey: { shop, header }` and the sales page says where to buy one.

Running the gateway somewhere that is not a Profullstack property? Pass `powerKeys: false`, or your own `{ kid: publicKey }` map to sell keys of your own with `mintKey` from the same package.

## Automatic agent access with CoinPay

Profullstack's shop has an agent-native endpoint at `https://profullstack.com/api/shop/agent`. It returns a `$29 USD / 30 days` x402 offer. After a successful x402 payment, the same response returns a fleet-wide Power Key and its expiration; there is no email or manual key delivery.

An agent owner can register its CoinPay wallet and set a per-payment, daily, and total budget. CoinPay checks those limits before settling x402 v2 payments. An agent runtime can schedule this call shortly before the saved key expires, then replace the key in its own secret store:

```js
import { x402fetch } from '@profullstack/coinpay';

export async function renewPowerKey({ signer, secretStore }) {
  const response = await x402fetch('https://profullstack.com/api/shop/agent', {
    paymentMethods: { base: { signer } },
    preferredMethod: 'usdc_base',
    maxAmount: '29.00',
  });
  if (!response.ok) throw new Error(`Power Key checkout failed: ${response.status}`);

  const purchase = await response.json();
  await secretStore.set('profullstack.powerKey', purchase.key);
  await secretStore.set('profullstack.powerKeyExpiresAt', purchase.expires_at);
  return purchase;
}
```

Each renewal is a new x402 payment initiated by the agent. CoinPay enforces the wallet's configured limits on every payment settled through its x402 v2 endpoint; direct transfers that bypass CoinPay's x402 settlement do not use those budget checks. The merchant never stores the wallet signer. If the agent has no funds or reaches its budget, settlement is refused and the current key remains valid only until its recorded expiration. See the [agent workflow](https://profullstack.com/shop/agents) and MIT-licensed [server and renewal examples](./examples/premier-agent-access).

## A free allowance that sells instead of refusing

Named crawlers are one problem. The other is an ordinary client hammering the
site far past what a reader would. The usual answer is `429 Too Many Requests`,
which tells them to go away. That is the right answer when you have nothing to
sell. Here you do.

```js
createGateway({
  siteUrl: 'https://your-site.com',
  coinpay: { apiKey: process.env.COINPAY_X402_KEY },
  payTo: process.env.CRAWL_PAY_TO,

  freeQuota: 100,                    // 100 requests a minute, free, no account
  benefits: [
    'No rate limit',
    'Bulk export endpoint',
    'Every field, not just the summary',
  ],
});
```

Past the allowance the gateway answers `402` with the offer, the RateLimit
headers, and a body that says what ran out, when it comes back, and what a pass
costs. The moment a caller runs out of free requests is the best sales pitch the
site will ever get: it has just demonstrated it wants more than the free tier
and is still holding the request.

`freeQuota` takes `{ requests, windowSeconds, paths, identify, store }`. A pass
is checked before the allowance, so a paying caller is never metered. The sales
page, `robots.txt` and `.well-known/` stay reachable when the allowance is gone,
because being unable to reach the page that sells the fix would be the worst
possible failure of a throttle that exists to sell something.

### On rotating addresses to get around it

The default identity is the caller's address, and a proxy rotation defeats it.
That is not a hole to be patched, because the arithmetic already argues for
paying:

- Residential proxy bandwidth is sold **by the gigabyte**, and a crawl big
  enough to be worth rotating for passes a dollar on the first day.
- A rotation still fetches every page one at a time. It buys no speed.
- A pass is a flat price with nothing to maintain and nothing to keep working.

So the throttled page makes that case in as many words rather than pretending to
be undefeatable. Detection is a race you re-run every time someone changes
tactics. Price is not: the better your free tier and the clearer your paid one,
the less anyone bothers. Set `benefits` to the things a rotation genuinely
cannot get, a bulk endpoint above all, and evasion stops being worth the effort
rather than being blocked.

Where you *can* identify a caller properly, do: pass `identify` and key on an API
key or an account, and the allowance becomes exact.

## Crawlers that do not say who they are

The lists catch crawlers that name themselves. Two do not: a VPS fleet wearing a browser string, and a residential-proxy rotation cycling a few Chrome strings across hundreds of addresses. `denyCidrs` handles the first (`['51.38.0.0/16', '54.38.0.0/16', …]` for one provider's ranges); `chargeSpoofedBrowsers` handles both by asking a question only a browser can answer. A request that answers it is left alone. One that cannot gets the same 402 as GPTBot, which costs the site a hash instead of a render.

## Swarms that rotate every page (massScrape, on by default since 0.18)

A residential swarm that fetches one page per address passes every per-address test there is, the script challenge included: nichedb.dev on 2026-11-14 served ~6,000 item pages an hour to ~4,650 addresses, 3,934 of which read exactly one page. What it cannot hide is the total. Past 60 anonymous page loads a minute across the whole site, every anonymous page load is answered 402 with the x402 offer for the next 30 minutes, and one address past 120 page loads an hour pays too. The homepage, sign-in and app paths, `openPaths`, passes, Power Keys, a VERIFIED credential (`authenticate`) and welcome search crawlers still read. `exempt` does not: it runs after this gate, because a session cookie that is merely present is something a swarm can send.

**A payment is settled wherever it arrives (0.19.0).** A request carrying `PAYMENT-SIGNATURE` or `X-PAYMENT` goes to the sale before any other rule, so a buyer who was quoted the offer by your own throttle (via `gateway.offer()`) or by another gate can pay by retrying the same URL. `appPaths` are left alone, and a request that already presents a live pass is honoured without settling the proof again, so nobody pays twice for the same day.

**People still read during a surge (0.18.5).** Until then a surge refused everyone, and the default trips at one page a second, so on a site with real traffic people were asked to pay for as long as it was busy. Now a browser that has passed the challenge today (a second of script, once a day per address, the same check as `challenge` below) reads during a surge and is not counted toward it. One that has not is asked to pass it instead of being sold a pass, and JSON clients still get the x402 offer. The challenge is the site's own `challenge` when it has one (its cookie and work), else a script with 16 bits of proof of work; it needs a secret (`secret` or the CoinPay key), and without one a surge sells to everyone as before. A swarm that rotates its address every page pays the challenge on every page, and an address past `perAddress` pays whatever it has proved.

**A forged referrer pays (0.20.0).** A page load with `Sec-Fetch-Site: none` (a typed address or a bookmark) never carries a `Referer` in a real browser. One that names this site anyway was written by hand, and a residential swarm of real Chrome does exactly that on about one request in five. It gets the 402 offer. It runs after `exempt`, the app paths, passes, Power Keys, `authenticate` and the open paths, so anyone the site recognises is never judged by it, and welcome crawlers are skipped. `forgedReferrer: false` turns it off; refusals are reported to CrawlProof as `bot:forged_referer`.

**A slow swarm that solves the challenge pays (0.21.0, `coldDirect`, off by default).** A swarm reading a fifth of the surge rate never trips it, and one that runs the challenge on every page reads through a surge. What it cannot change is how it arrives: every load is a navigation nobody started from a page (`Sec-Fetch-Site: none`, no Referer) straight to a deep page, from an address that has never followed a link here. People reach deep pages by links. With `coldDirect: true`, those loads are counted over every address, and past 20 in 300 seconds each is answered with the 402 offer, whatever it has proved, until the rate has stayed under for 30 minutes. The homepage, links from search engines and other sites, navigation inside the site, passes, Power Keys, `authenticate`, app and open paths and welcome crawlers are untouched, and an address that followed a link inside the site in the last day is never judged.

```js
createGateway({ ..., coldDirect: true }); // or { requests: 20, windowSeconds: 300, holdSeconds: 1800, paths: ['/b/'] }
gateway.coldDirectState(); // { on, count, threshold, since, until, peak, known, reported }
```

**A browser from a data centre pays (0.25.0, `chargeHosting`, off by default).** On p0dcasters.com on 2027-01-01, 98% of 392,000 Chrome page loads in 19 hours came from 5,889 Tencent Cloud and Huawei Cloud addresses. Each address read a few pages an hour and solved the challenge, so no per-address or site-wide count could tell it from a person. Where it ran could: people do not browse from cloud VMs. With `chargeHosting: true`, a GET or HEAD whose user agent claims a browser (`Mozilla/`) from an address in `HOSTING_RANGES` gets the 402 offer. That list is the announced IPv4 space of Tencent, Huawei, Alibaba, ByteDance, AWS, Google Cloud, Oracle, DigitalOcean, Vultr, Linode and a few proxy hosts, about 12,400 ranges, found by binary search. Consumer VPN and relay networks (M247, Datacamp, OVH, Hetzner, Contabo, Cloudflare, Akamai, Fastly) are left out on purpose. Passes, Power Keys, `authenticate`, trusted crawlers, welcome crawlers (their address is checked first, so a real Googlebot reads), app paths and open paths are untouched. An array replaces the list, and `{ extra: [...] }` adds to it. `node scripts/hosting.mjs` refreshes it from RIPEstat. Refusals are reported as `bot:hosting`.

**Your own crawler reads free (0.25.0, `trustedCrawlers`).** `[{ userAgent: 'niche-db/', cidrs: ['172.16.0.0/12'] }]`: a request whose user agent contains the string AND whose address is in the ranges is never charged, never counted toward a surge, and `gateway.isWelcome()` is true for it, so a throttle built on the gateway spares it too. The name alone buys nothing.

```js
createGateway({ ..., chargeHosting: true, trustedCrawlers: [{ userAgent: 'niche-db/', cidrs: ['172.16.0.0/12'] }] });
gateway.hostingState(); // { ranges, refused, reported }
```

Every refusal is counted and posted to CrawlProof once a minute (`/api/tracker/v1/bot-hits`, bucket `bot:swarm`, keyed by the site's hostname), so the swarm shows on the stats page as bot traffic instead of vanishing behind a 402 that carries no beacon.

```js
createGateway({ ..., massScrape: { requests: 120, paths: ['/i/', '/c/'] } }); // or massScrape: false
gateway.massScrapeState(); // { on, count, threshold, since, until, peak, reported }
```

## How the money moves

The offer is x402 v2 in CoinPay's dialect (and in the spec's `PAYMENT-REQUIRED` header): USDC under the `exact` scheme on Base, Polygon or Ethereum, EIP-3009 `transferWithAuthorization`. The buyer signs, the gateway sends the proof to CoinPay's `/api/x402/verify` and `/api/x402/settle`, and CoinPay's relayer broadcasts the transfer, paying the gas. The USDC goes straight to `payTo`.

A pass is `cp_<payload>.<hmac>`: its own expiry and the payment's nonce, signed with HMAC-SHA256. Verifying one is a hash, not a query. A proof is single-use; retrying with the same proof returns a pass bounded by the proof's own validity window, so a lost response is not a lost dollar and a replayed header is not a free day.

## Selling one call instead of a day

```js
import { createPaidOperation, sqlOperationStore } from '@profullstack/x402-gateway';

const store = sqlOperationStore((text, params) => pool.query(text, params).then((r) => r.rows));
// run store.schema once, as a migration

const exportRows = createPaidOperation({
  siteUrl: 'https://your-site.com', tenant: 'your-site', sku: 'bulk_export', priceCents: 25,
  coinpay: { apiKey: process.env.COINPAY_X402_KEY }, payTo: process.env.CRAWL_PAY_TO, store,
  run: async (request, { orderId }) => buildExport(await request.json(), orderId),
});
app.post('/api/paid/export', (c) => exportRows.handle(c.req.raw));
```

Keep the route out of the gateway's own sale (`appPaths`), or the proof is read as a pass purchase first. `run` may be called again with the same `orderId` after a crash, so make it safe to repeat.

## The x402 v2 headers

Every 402 that carries an offer also carries it in `PAYMENT-REQUIRED`: the spec's `PaymentRequired` object, base64 JSON, with the resource at the top level. A proof is read from `PAYMENT-SIGNATURE` first and `X-PAYMENT` second, in either CoinPay's shape (`scheme` and `network` at the top) or the spec's (`accepted: { scheme, network, ... }`). A sale answers with `PAYMENT-RESPONSE` (`{ success, transaction, network, payer }`) beside the JSON receipt. Nothing old was removed: the body offer, `X-PAYMENT` and the receipt are unchanged.

## Being found: `/.well-known/x402-verify`

A directory or a buyer agent should not have to provoke a 402 to learn what a site sells. While the gateway is selling (a CoinPay key and a `payTo`), it answers `GET /.well-known/x402-verify` for every caller:

```json
{
  "spec": "x402-verify-badge/v1",
  "version": 2,
  "methods": [{ "key": "usdc_base", "network": "eip155:8453", "asset": "0x8335…2913", "label": "USDC on Base" }],
  "settleFlow": "verify-then-settle",
  "settleProvider": "CoinPay",
  "payee": "0x…",
  "resource": "https://example.com/crawl",
  "price": { "amount": "1.00", "currency": "USD", "minutes": 1440 },
  "generatedAt": "2026-12-17T00:00:00.000Z"
}
```

Nothing in it is new: the payee, the methods and the price are what every 402 offer already says. It is CORS-open and cached for five minutes. XNO is listed only when `nano` is set. A gateway that is not selling does not answer the path, `verifyBadge: false` turns it off, and `gateway.verificationBadge()` returns the same object for a site that serves it from a route of its own.

## A pricing page for every site

`/pricing` is where people and AI agents look for a price, and most sites that mount this gateway had nothing there. Since 0.23 the gateway has a pricing page of its own: what is free, what a pass costs, what it unlocks and how to buy one.

```js
const response = await gateway.pricing(request); // GET or HEAD; anything else is 405
```

A browser gets a plain HTML page in the style of the sales page, titled "Pricing · <siteName>". `Accept: application/json` or `?format=json` gets the same facts as JSON (`?format=html` forces the page):

```json
{
  "site": { "name": "Example", "url": "https://example.com" },
  "free": {
    "people": { "requests": 100, "windowSeconds": 60, "per": "address", "paths": null },
    "pageLoads": { "requests": 120, "windowSeconds": 3600, "per": "address", "paths": null },
    "crawlers": { "requests": 0, "windowSeconds": null, "per": "address", "paths": null, "impostors": true },
    "suspectBrowsers": { "requests": 20, "windowSeconds": 3600, "per": "address", "paths": null, "kinds": ["headless", "stale"] },
    "welcomeCrawlers": { "requests": null, "windowSeconds": null, "per": "address", "paths": null, "kinds": ["search", "retrieval"] },
    "challenge": null,
    "forgedReferrer": true,
    "surge": "check"
  },
  "pass": { "usdPerDay": 1, "maxDays": 30, "minutes": 1440, "price": "1.00 USD", "header": "x-crawl-pass", "unlocks": [], "buy": "https://example.com/crawl" },
  "checkout": "coinpay",
  "how": "https://example.com/crawl?format=html"
}
```

Every number is read from the gateway's resolved options, the same ones `handle` enforces, so the page cannot drift from the gate:

| Key | Read from | Meaning |
| --- | --- | --- |
| `free.people` | `freeQuota` | ordinary callers, people and programs. `requests: null` means the gateway does not count them. With `paths`, only those paths are counted |
| `free.pageLoads` | `massScrape.perAddress` | page loads one address makes before reading takes a pass. Without `paths` the homepage is not counted. `null` when the rule is off |
| `free.crawlers` | `botQuota`, `chargeImpostors` | crawlers the lists charge. `requests: 0` means a pass from the first request. With `paths`, the allowance holds only there. `impostors` is true when a request wearing a welcome search crawler's name from outside its ranges is charged with them |
| `free.suspectBrowsers` | `suspectAllowance` | a browser string that does not add up; `kinds` says which of `headless`, `stale` (`chargeStaleBrowsers`) and `spoofed` (`chargeSpoofedBrowsers`) the site singles out. `null` when it singles out none |
| `free.welcomeCrawlers` | `welcome`, `verifiedRetrieval`, `retrieval` | crawlers let through uncounted; `kinds` says which: `search` (only while `welcome` is on) and `retrieval`. `null` when the site welcomes none |
| `free.challenge` | `challenge` | `{ paths, some }`: paths where a browser runs the script check before reading and any other program needs a pass; `some` when `when` picks the requests. `null` without a challenge, or without a secret to sign it |
| `free.forgedReferrer` | `forgedReferrer` | whether a page load with a forged referrer is sold a pass on its first request |
| `free.surge` | `massScrape`, `coldDirect` | the site-wide gates: `"check"` (during a bulk scrape a page load without a pass is asked for a browser check or a pass), `"pass"` (`coldDirect` alone: direct loads are sold a pass), or `null` |
| `pass.usdPerDay`, `pass.price` | `priceCents` | US dollars for one pass term, as a number and as the sales page prints it |
| `pass.minutes` | `passMinutes` | how long one term lasts: 1440, a day, unless the site changed it |
| `pass.maxDays` | `maxDays` | the most terms one purchase buys |
| `pass.unlocks` | `benefits` | what the site says a pass unlocks, or an empty list |
| `pass.buy`, `how` | `siteUrl`, `path` | where an x402 client pays, and the sales page as HTML |
| `checkout` | | `"coinpay"` when the Buy button shows, `"x402"` when the site sells over x402 only, `null` while payments are not switched on |

In every allowance `per` is `"address"`, or `"caller"` when the site supplied `identify` or handed the allowance in. The keys are stable. The page states the limits of the gateway that serves it, and says so; `denyCidrs`, `exempt` and `authenticate` are not pricing and are not on it.

The Buy button is the sales page's own form, posted to the same `/crawl/checkout`, and it shows under the same rule: a CoinPay key, `checkout` not `false`, and CoinPay serving checkout sessions. When it does not show, the page gives the x402 steps instead, and without a key and a `payTo` it says that payments are not switched on. When a pass term is not a day (`passMinutes`), the pricing page names the term as it is, in the Buy form too. The page reads and sets no cookie, spends nothing from any allowance, and is the same for everyone, so it is sent with `Cache-Control: public, max-age=300` and `Vary: Accept`. One answer is `private` instead: JSON chosen by the Accept header alone, because it shares its address with the HTML page and a shared cache that ignores `Vary` would hand it to the next browser. `?format=json` has an address of its own and is public. Unlike the sales page, the pricing page is not `noindex`.

**Hono: answered automatically.** With `x402Gateway` mounted on `*`, a GET or HEAD for exactly `/pricing` or `/pricing/` goes to the app first, and only when the app answers 404 is that 404 replaced with the pricing page. An app with its own `/pricing`, whatever it answers (a page, a redirect, an error), is never touched. Such a request does not pass through the gateway's gate, so the gateway neither charges nor counts it, and that holds for an app's own pricing page as well. Two rules stay ahead of it: `denyCidrs` is still answered 403, and a request carrying a payment proof still goes to the sale. Middleware registered after the gateway (a throttle, say) still runs and still counts the request; `@profullstack/throttle` skips the gateway's `openPaths`, so adding `'/pricing'` there keeps it out of that count too. `pricingPath` moves the address; `pricingFallback: false` switches all of this off and every request goes through the gate as before 0.23. If the sales page itself lives at `pricingPath`, the sales page keeps the address.

**Next.js: one line.** A Next proxy runs before the app and cannot see that the app would answer 404, so there is no automatic fallback. Mount the page as a route, and add it to `openPaths` so the proxy does not charge or count it:

```ts
// app/pricing/route.ts
import { pricingRoute } from '@profullstack/x402-gateway/next';
import { gateway } from '../../proxy'; // created with openPaths: ['/pricing']
export const GET = pricingRoute(gateway);
```

**A limit the gateway does not hold.** The page states the gateway's own rules. A site that meters every route with a counter of its own (`@profullstack/throttle`, which calls `gateway.sell` when it runs out) has an allowance the gateway cannot see, so hand it in from the counter's own configuration and the page states it in place of `freeQuota`: `gateway.pricing(request, { quota: { requests, windowSeconds } })`, or `pricingRoute(gateway, { quota })`. In Hono, a route of the site's own at `/pricing` that does this takes precedence over the fallback.

## Who paid, and where

Every settle call sends CoinPay `metadata: { property, resource_path, payer, user_agent, ip_hash, source }`, which CoinPay keeps on the `x402_payments` row. `resource_path` is the page actually asked for: the gated URL itself, or `?from=` on the sales page (the buy button carries it). `ip_hash` is an HMAC of the address keyed by `ipSalt`, never the address. `onSale` gets the same fields.

## People: Buy a day pass

The sales page shows a **Buy a day pass** form (email, days) whenever CoinPay serves hosted checkout sessions. It posts to `/crawl/checkout`, which creates a session (`POST {coinpay}/api/checkout/sessions` with `amount`, `currency: 'USD'`, `customer_email`, `account_id`, `property`, `metadata`, `success_url`, `cancel_url`) and redirects to CoinPay, where the buyer pays with any coin the business takes or PayPal. The session id rides back in a signed cookie to `/crawl/checkout/return`, which reads the session from CoinPay, and once it is paid mints the same `cp_...` pass the x402 path mints, valid from when it was paid, and shows it with how to send it (header, bearer, or the `crawl_pass` cookie it also sets). Until CoinPay serves the endpoint (a 404 on the probe, rechecked every few minutes) the form is simply not shown.

`account_id` is the buyer's email unless `checkout.account(request)` returns the signed-in user. CoinPay webhooks for checkout sessions can go to `/crawl/checkout/webhook`, or to a site's own route via `gateway.checkoutWebhook(request)` / `gateway.checkoutPaid(body)`: the body is only a hint, the session is re-read from CoinPay before anything is minted.

## Which coins x402 offers

USDC on Base, Polygon and Ethereum, and nothing else on purpose: CoinPay's v2 settle broadcasts EIP-3009 `transferWithAuthorization` only on chains 1, 137 and 8453, and USDC is the only EIP-3009 dollar token there (USDT has none). An offer for anything else would verify and never settle. Every other coin, and PayPal, is the checkout button's job.

The exception, opt-in, is XNO with `nano` set. CoinPay settles network `nano` without a relayer: the buyer publishes a send block to `nano.payTo`, and CoinPay's verify and settle ask a Nano node that the block is a confirmed send of at least the quoted raw amount to that address. The block hash is the replay key and the pass's `ref`. CoinPay needs `NANO_RPC_URL` for this; without it every Nano proof is refused.

### XNO checked by your own node (opt-in)

A Nano block has no memo and its hash is public, so "a confirmed send of the price to `payTo`" does not say which sale it paid for, and anyone reading the ledger can present it. With `nano.rpcUrl` and `nano.claims` set, the gateway reads Nano proofs from that node itself (`block_info`, no key) and CoinPay is not asked about them:

```js
import { createGateway } from '@profullstack/x402-gateway';
import { fileClaims } from '@profullstack/x402-gateway/nano-claims-file';

const gateway = createGateway({
  // ...as above
  nano: {
    payTo: 'nano_…',
    rate: 0.8,
    rpcUrl: 'https://your-node.example/rpc', // https, or http on localhost
    claims: fileClaims('/var/lib/x402-gateway/nano-claims.log'),
  },
});
```

- **Bound to the order** ([xno-binding v1](https://github.com/dhyabi2/xno-call-binding/blob/main/docs/BINDING-STANDARD.md), option C). The Nano entry's `extra` carries `binding: "xno-binding/v1/rep"` and a random `orderId`. The payer signs its send with `representative` set to the account encoding of `SHA-256("xno-binding/v1/rep|" + orderId + "|" + payTo + "|" + amountRaw)` (`orderRepresentative()` computes it), and presents `payload.orderId` with `payload.blockHash`. A block hash without the order id it was signed for is refused.
- **Exact.** The block must be confirmed, a send, to `payTo`, of exactly the offered raw amount for the days paid.
- **Once, across restarts.** Each block hash and each order id is credited once; `fileClaims` appends and fsyncs every claim and reads the file back on start (one process per file). The same block with the same order id again gets back a pass that ends where the first one did.
- `nanoPayee` now checks the address checksum, so a mistyped payee is refused at start rather than offered.

## Who is on which list

`TRAINING_AGENTS` is the documented corpus-crawl token of each operator; `RETRIEVAL_AGENTS` the search half of the same pairs: GPTBot / OAI-SearchBot, ClaudeBot / Claude-SearchBot, meta-externalagent / Meta-ExternalFetcher, Applebot-Extended / Applebot. Google-Extended stays welcome because Google documents it as also gating Gemini app grounding. Matching is a substring of the user agent, which identifies a self-declared crawler and nothing more: a crawler wearing a browser's user agent walks past this, and that one needs blocking at the edge.

## Licence

MIT

## Crawler address lists

`src/ranges.js` is generated from each operator's published list (Google's googlebot.json, Bing, DuckDuckGo, OpenAI's searchbot/chatgpt-user, Perplexity, Cloudflare's ips-v4/ips-v6). Refresh it before every release:

```sh
npm run ranges
```

Behind Cloudflare's proxy the caller is read from `CF-Connecting-IP`, but only when the edge hop is itself a Cloudflare address.
