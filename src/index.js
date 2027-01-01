import { HEADER as POWER_KEY_HEADER, isPowerKey, keyFrom, PROFULLSTACK_KEYS, SHOP_URL, verifyKey } from '@profullstack/keys';
import { HEADLESS_AGENTS, isTrainingAgent, RETRIEVAL_AGENTS, SCRAPER_AGENTS, TRAINING_AGENTS, VERIFIED_RETRIEVAL, WELCOME_CRAWLERS } from './agents.js';
import { clientIp, compileCidrs, compileRanges, impostorCrawler, inCidrs, inRanges, isSpoofedBrowser, isStaleBrowser, welcomeCrawler } from './edge.js';
import { HOSTING_RANGES } from './hosting.js';
import { memoryQuotaStore, meters, normaliseQuota, quotaHeaders, spend } from './quota.js';
import { challengePage, challengeToken, cookieValue, passedChallenge, stylesheetResponse } from './challenge.js';
import { checkoutClient, isEmail, isSessionId, sessionIdFromWebhook, sessionState } from './checkout.js';
import { renderNotice, renderPage, renderPassPage, renderPricingPage } from './page.js';
import { mintPass, readPass } from './pass.js';
import { robotsTxt } from './robots.js';
import { buildVerificationBadge, verificationBadgeHandler, VERIFY_PATH } from './verify-badge.js';
import { botHitReporter, massCounter } from './mass.js';
import { nodeUrl, settleNano } from './nano.js';
import { defaultUserAgent, withUserAgent } from './user-agent.js';
import {
  buildOffer,
  decodePayment,
  expectedFor,
  METHODS,
  nanoPayee,
  nonceOf,
  paymentRequiredHeader,
  paymentResponseHeader,
  settlementState,
  validBeforeOf,
  verifyAndSettle,
  xnoRaw,
} from './x402.js';

// A process-local default shared by every gateway instance created from this
// module copy. Separate processes and sites can supply a shared QuotaStore.
const defaultBotQuotaStore = memoryQuotaStore();

export {
  AI_INDEX_AGENTS,
  HEADLESS_AGENTS,
  isTrainingAgent,
  RETRIEVAL_AGENTS,
  SCRAPER_AGENTS,
  TRAINING_AGENTS,
  VERIFIED_RETRIEVAL,
  WELCOME_CRAWLERS,
} from './agents.js';
export {
  clientIp,
  compileCidrs,
  compileRanges,
  currentMajor,
  impostorCrawler,
  inCidrs,
  inRanges,
  isSpoofedBrowser,
  isStaleBrowser,
  parseCidr,
  welcomeCrawler,
} from './edge.js';
export {
  challengePage,
  challengeToken,
  cookieValue,
  leadingZeros,
  passedChallenge,
  solves,
  stylesheetResponse,
  stylesheetToken,
} from './challenge.js';
export { renderNotice, renderPage, renderPassPage, renderPricingPage } from './page.js';
export { checkoutClient, sessionIdFromWebhook, sessionState } from './checkout.js';
export { mintPass, readPass } from './pass.js';
export { robotsTxt } from './robots.js';
export { createPaidOperation, memoryOperationStore, sqlOperationStore } from './operation.js';
export { buildVerificationBadge, verificationBadgeHandler, VERIFY_PATH } from './verify-badge.js';
export { botHitReporter, massCounter } from './mass.js';
export { HOSTING_FETCHED, HOSTING_NETWORKS, HOSTING_RANGES } from './hosting.js';
export { canonicalAccount, memoryClaims, newOrderId, orderRepresentative, settleNano } from './nano.js';
export {
  buildOffer,
  decodeHeader,
  decodePayment,
  encodeHeader,
  expectedFor,
  METHODS,
  nanoPayee,
  paymentRequiredHeader,
  paymentResponseHeader,
  settlementState,
  verifyAndSettle,
  xnoRaw,
} from './x402.js';
export { memoryQuotaStore, normaliseQuota, quotaHeaders, spend } from './quota.js';
export { isPowerKey, keyFrom, PROFULLSTACK_KEYS, verifyKey } from '@profullstack/keys';

/**
 * Where people and their agents sign in, pay and run an account. Never charged.
 *
 * The gateway sells reading, and none of these is reading: a 402 on /login is
 * not an offer anybody can take, it is a locked door. Since 0.8 a stale or
 * headless browser string is charged on every path, and every path included
 * these, so an agent whose OAuth token lapsed could not sign back in, a person
 * on a two-year-old Chrome could not reach checkout, and a processor's webhook
 * wearing an old user agent was answered with a price. Each is matched as a
 * whole path segment: `/pay` covers `/pay/abc` and not `/payouts-explained`.
 * Sites add their own with `appPaths` (they are appended) and an app whose
 * whole `/api/` is credentialed adds `/api`.
 */
export const APP_PATHS = Object.freeze([
  '/login',
  '/logout',
  '/signin',
  '/sign-in',
  '/signout',
  '/sign-out',
  '/signup',
  '/sign-up',
  '/register',
  '/auth',
  '/oauth',
  '/sso',
  '/callback',
  '/forgot-password',
  '/reset-password',
  '/verify',
  '/verify-email',
  '/dashboard',
  '/account',
  '/settings',
  '/admin',
  '/onboarding',
  '/checkout',
  '/pay',
  '/billing',
  '/webhook',
  '/webhooks',
  '/api/auth',
  '/api/oauth',
  '/api/health',
  '/api/webhook',
  '/api/webhooks',
  '/api/checkout',
]);

/**
 * Whether `path` is one of `paths` or below it, matched by whole segments.
 *
 * @param {string} path
 * @param {readonly string[]} [paths=APP_PATHS]
 * @returns {boolean}
 */
export function isAppPath(path, paths = APP_PATHS) {
  if (path.startsWith('/api/') && path.split('/').some((segment) => APP_API_SEGMENTS.has(segment.toLowerCase()))) return true;
  return paths.some((p) => {
    const base = p.replace(/\/+$/, '');
    return path === base || path.startsWith(`${base}/`);
  });
}

/**
 * An API route with one of these anywhere in it is sign-in or a delivery, not
 * data: `/api/coinpay/callback`, `/api/callback/oauth`,
 * `/api/v1/x/oauth/callback`, `/api/sp/oauth/linkedin/callback`. Callbacks are
 * named for the provider as often as for the flow, so a prefix list alone
 * missed most of the fleet's.
 */
const APP_API_SEGMENTS = new Set(['auth', 'oauth', 'callback', 'login', 'logout', 'signin', 'signup', 'webhook', 'webhooks', 'health']);

/**
 * A gateway that sells crawl access to training crawlers, by the day, over x402.
 *
 * People and search crawlers pass through untouched. A crawler on the training
 * list is answered with 402 Payment Required carrying an x402 offer -- as JSON,
 * or as an HTML sales page if it asked for HTML -- on every path but the few it
 * needs to read to comply. Paying the offer, at the sales page or on any 402'd
 * URL, returns a signed pass good for `passMinutes`, presented in `header` on
 * every request after that. A crawler that wants longer buys more days at
 * once: `?days=N` on the sales page quotes N terms, and a proof for N times
 * the price — however it was asked for — buys a pass that lasts N terms.
 *
 * Framework-agnostic: `handle(request)` takes a Fetch `Request` and resolves to
 * a `Response` to send, or null to let the request through. The adapters in
 * ./hono and ./next are one line each on top of it.
 *
 * @param {object} options
 * @param {string} options.siteUrl                 canonical origin, no trailing slash
 * @param {string} [options.siteName]              for the page; defaults to the hostname
 * @param {{apiKey: string, baseUrl?: string}} [options.coinpay]  a SCOPED CoinPay key (cp_live_…) with payments:create
 * @param {string} [options.payTo]                 EVM address that receives the USDC
 * @param {{payTo: string, rate: number|(() => number), rpcUrl?: string, claims?: {claim: Function}}} [options.nano]  opt-in XNO on Nano: a nano_ (or xrb_) payee and the price of 1 XNO in `currency`; CoinPay must have NANO_RPC_URL set. With `rpcUrl` (https, or http on loopback) and `claims` (e.g. `fileClaims` from `@profullstack/x402-gateway/nano-claims-file`), Nano proofs are read from that node instead of CoinPay, must be bound to an order (xno-binding v1) and are credited once, across restarts
 * @param {number} [options.priceCents=100]
 * @param {string} [options.currency='USD']
 * @param {number} [options.passMinutes=1440]          a day: the term one payment buys
 * @param {number} [options.maxDays=30]            the most terms one proof may buy at once
 * @param {string} [options.header='x-crawl-pass']
 * @param {string} [options.path='/crawl']         the sales page
 * @param {string[]} [options.openPaths]           extra paths a refused crawler may read
 * @param {(ua: string) => boolean} [options.isPaidAgent]
 * @param {number|object|false} [options.botQuota=false] opt-in free development requests per minute (e.g. 100) for callers the gateway would charge
 * @param {string[]} [options.denyCidrs]           IPv4 ranges answered 403 before anything else, e.g. a VPS fleet's provider
 * @param {boolean} [options.chargeSpoofedBrowsers=false]  charge a "Chrome/…" request that lacks the Sec-Fetch-Mode header every Chromium sends
 * @param {boolean} [options.chargeStaleBrowsers=true]  charge a desktop browser string two years behind its auto-updates (a rotation pool)
 * @param {boolean} [options.challengeStaleBrowsers]  no effect since 0.15.3: a stale browser asking for a page reads it outright
 * @param {string[]} [options.scrapers]            SEO resellers charged and refused in robots.txt; default SCRAPER_AGENTS
 * @param {string[]} [options.headless]            headless browsers charged; default HEADLESS_AGENTS
 * @param {string[]} [options.aiIndex]             extra agents to charge and refuse in robots.txt, e.g. AI_INDEX_AGENTS; default none (they are welcome retrieval crawlers since 0.10)
 * @param {{token: string, cidrs: string[]}[]|false} [options.verifiedRetrieval]  retrieval crawlers believed only from their published addresses; default VERIFIED_RETRIEVAL
 * @param {boolean} [options.chargeImpostors=true]  charge a request wearing a welcome search crawler's name from outside its published ranges
 * @param {{paths: string[], cookie?: string, work?: number|boolean, css?: boolean, cssPath?: string, when?: (request: Request, url: URL) => boolean}|false} [options.challenge]  requests to these paths (and, with `when`, only those it accepts, e.g. faceted URLs) must run a one-line script (cookie + reload) first; with `work` (bits, `true` = 16) the script must also solve a SHA-256 proof of work, so a swarm that rotates its address every page pays it on every page; with `css` the page links a per-address stylesheet (at `cssPath`, default `/__pf/c/`) whose fetch sets a second cookie, so a scraper that blocks stylesheets never passes; off by default
 * @param {{token: string, cidrs: string[]}[]|false} [options.welcome]  search crawlers never metered when name and address agree; default WELCOME_CRAWLERS
 * @param {(request: Request) => boolean|Promise<boolean>} [options.exempt]  requests never charged; must VERIFY (a signature or a session lookup), never test that a cookie or header is present: use `sessionCookie` for that
 * @param {string|RegExp|((request: Request) => boolean)|Array<string|RegExp|((request: Request) => boolean)>} [options.sessionCookie]  the site's session cookie name(s), or a synchronous predicate for an unverified signed-in signal (a token's shape); its mere presence is a hint, not a pass: such a request is not charged for a suspect browser string, but declared crawlers, impostors, the challenge and every quota still apply
 * @param {(request: Request) => boolean|null|Promise<boolean|null>} [options.authenticate]  verify the site's own credential (API key, session bearer): true is never charged, false is answered 401, null (no credential) carries on; must VERIFY, not test for a header
 * @param {number|{requests: number, windowSeconds?: number, paths?: string[], identify?: (request: Request) => string|null, store?: object}|false} [options.suspectAllowance]  requests charged only for a spoofed, stale or headless browser string read this many pages per address first (default 20 an hour); with `paths`, only on those paths or prefixes (a trailing / is a prefix, but '/' alone is the homepage); false charges them on the first request
 * @param {{paths: string[], requests?: number, windowSeconds?: number, holdSeconds?: number, perAddress?: {requests: number, windowSeconds?: number}|false, report?: {url?: string, token?: string, site?: string, bucket?: string, everySeconds?: number}, onChange?: (state: object) => void}|false} [options.massScrape]  when anonymous reads of these paths, summed over every address, pass `requests` per `windowSeconds` (default 60 a minute), every read there without a pass is answered 402 with the x402 offer until the rate has stayed under for `holdSeconds` (default 1800); with `perAddress` (default 60 an hour) one address reading past it pays too. Passes, Power Keys, `exempt`, `authenticate` and welcome crawlers are untouched. With `report`, the refused requests are posted to CrawlProof as bot hits (bucket `bot:swarm`) once a minute. On by default (`false` turns it off); with no `paths` it counts every page load but the homepage. `report` defaults to the siteUrl hostname with no token; `report: false` stops it
 * @param {boolean} [options.forgedReferrer=true]  answer 402 to a page load with `Sec-Fetch-Site: none` and a Referer naming this site (browsers never send both); passes, Power Keys, `exempt`, `authenticate`, app paths, open paths and welcome crawlers are untouched. Counted to CrawlProof as `bot:forged_referer` when massScrape reports
 * @param {boolean|{requests?: number, windowSeconds?: number, holdSeconds?: number, knownSeconds?: number, paths?: string[]}} [options.coldDirect]  sell to a swarm slow enough to stay under `massScrape` that solves the challenge on every page: when page loads nobody started from a page (`Sec-Fetch-Site: none`: a typed address, a bookmark, a new window) from addresses that have never followed a link inside this site, summed over every address, pass `requests` per `windowSeconds` (default 20 in 300 s), every such load is answered 402 with the x402 offer, a challenge proof notwithstanding, until the rate has stayed under for `holdSeconds` (default 1800). The homepage, links from search engines and other sites, in-site navigation, passes, Power Keys, `authenticate`, app paths, open paths and welcome crawlers are untouched; an address that followed a link inside the site in the last `knownSeconds` (default 86400) is never judged. Off by default; `true` takes the defaults. Counted to CrawlProof as `bot:swarm` when massScrape reports
 * @param {boolean|string[]|{ranges?: string[], extra?: string[]}} [options.chargeHosting]  sell a pass to any GET or HEAD whose user agent claims a browser (`Mozilla/`) and whose address is in a cloud or hosting network (HOSTING_RANGES: Tencent, Huawei, Alibaba, ByteDance, AWS, Google Cloud, Oracle, DigitalOcean, Vultr, Linode and a few proxy hosts; consumer VPN networks left out). People do not browse from data centres; a swarm of real Chrome that solves every challenge does. `true` takes the bundled list, an array replaces it, `{extra}` adds to it. Passes, Power Keys, `authenticate`, trusted crawlers, welcome crawlers (verified by address first), app paths and open paths are untouched. Off by default. Counted to CrawlProof as `bot:hosting` when massScrape reports
 * @param {Array<{userAgent: string, cidrs: string[]}>} [options.trustedCrawlers]  the site owner's own crawlers: a request whose user agent contains `userAgent` AND whose address is in `cidrs` reads free, unmetered and uncounted by every gate here. Both must match, so the string alone buys nothing
 * @param {string[]|false} [options.appPaths]       extra sign-in, account and payment paths never charged, added to APP_PATHS; `false` charges them like any page
 * @param {string} [options.secret]                pass signing secret; defaults to the CoinPay key
 * @param {Record<string,string>|false} [options.powerKeys]  kid -> public key of the Power Keys honoured as a pass; defaults to Profullstack's, `false` switches it off
 * @param {Iterable<string>} [options.revokedKeys]  Power Key subjects no longer honoured
 * @param {(ctx: object) => string} [options.page] custom sales page renderer
 * @param {string} [options.contact]               mailto: or URL for bulk deals
 * @param {(sale: object) => void|Promise<void>} [options.onSale]   accounting hook; awaited before the receipt goes out, and its errors are swallowed. Carries `property`, `resourcePath`, `payer`, `userAgent`, `ipHash` and `source` ('x402' or 'checkout'); a checkout sale may be reported more than once (return page and webhook), so dedupe on `ref`
 * @param {string|((request: Request) => string)} [options.property]  the site this sale is for, recorded with CoinPay; defaults to the siteUrl hostname
 * @param {string} [options.ipSalt]                key for the address hash recorded with a sale; defaults to the pass secret
 * @param {{apiKey?: string, baseUrl?: string, account?: (request: Request) => string|null|Promise<string|null>, expiresInMinutes?: number}|false} [options.checkout]  the human "Buy a day pass" button (CoinPay hosted checkout, any coin or PayPal); on by default with the CoinPay key, shown only once CoinPay serves checkout sessions
 * @param {string} [options.passCookie='crawl_pass']  cookie a pass is also read from
 * @param {boolean} [options.verifyBadge=true]     answer GET /.well-known/x402-verify with the accepted methods, payee and price (only while selling)
 * @param {boolean} [options.pricingFallback=true]  let the Hono adapter answer GET and HEAD of `pricingPath` with `gateway.pricing()` when the app itself answers 404 there; an app with its own route is left alone, and `false` restores the adapter as it was before 0.23
 * @param {string} [options.pricingPath='/pricing']  the address the pricing fallback answers (and that address with a trailing slash)
 * @param {string} [options.userAgent]             User-Agent on every outbound call (CoinPay, checkout, reports); defaults to `<host>[/<npm_package_version>] (+<siteUrl>) x402-gateway/<v>`, or X402_USER_AGENT / COINPAY_USER_AGENT
 * @param {typeof fetch} [options.fetch]           for tests
 */
export function createGateway(options = {}) {
  const o = normalise(options);
  const enabled = Boolean(o.coinpay.apiKey && o.payTo);
  const secret = o.secret || o.coinpay.apiKey || null;

  // Sitemaps are as public as robots.txt, which points every crawler at them: /sitemap.xml,
  // /sitemap-<part>.xml, /sitemap_index.xml and anything under /sitemaps/ stay readable.
  const openPaths = ['/robots.txt', o.path, '/security.txt', '/.well-known/', '/sitemaps/', ...o.openPaths];
  const denied = compileCidrs(o.denyCidrs);
  const isSitemap = (path) => /^\/sitemap[\w.-]*\.xml(\.gz)?$/.test(path);
  const isOpen = (path) => isSitemap(path) || openPaths.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));

  const mass = o.massScrape ? massCounter(o.massScrape) : null;
  const massReport = mass && o.massScrape.report ? botHitReporter(o.massScrape.report, o.fetch) : null;
  // Forged-referrer refusals go to the same CrawlProof endpoint, in their own bucket.
  const forgedReport =
    o.forgedReferrer && o.massScrape?.report ? botHitReporter({ ...o.massScrape.report, bucket: 'bot:forged_referer' }, o.fetch) : null;

  // Cold direct loads (0.21): their own site-wide counter, and the addresses seen following a link here.
  const cold = o.coldDirect ? massCounter(o.coldDirect) : null;
  const coldKnown = new Map();
  const coldReport = cold && o.massScrape?.report ? botHitReporter(o.massScrape.report, o.fetch) : null;

  // Browsers from data centres (0.25): refusals go to CrawlProof in their own bucket.
  const hostingReport =
    o.chargeHosting && o.massScrape?.report ? botHitReporter({ ...o.massScrape.report, bucket: 'bot:hosting' }, o.fetch) : null;
  let hostingRefused = 0;

  /** The site owner's own crawler: its name AND its address, never the name alone. */
  const isTrusted = (request) => {
    if (!o.trustedCrawlers.length) return false;
    const ua = (request.headers.get('user-agent') ?? '').toLowerCase();
    if (!ua) return false;
    const ip = clientIp(request);
    return o.trustedCrawlers.some((t) => ua.includes(t.userAgent) && inCidrs(ip, t.cidrs));
  };

  const money = (cents) => `${(cents / 100).toFixed(2)} ${o.currency}`;
  const price = money(o.priceCents);
  const buyUrl = `${o.siteUrl}${o.path}`;
  /*
   * Where the prose points. A bare GET of the sales page answers JSON, because
   * the body is the only place an x402 client reads the offer from, so a
   * pointer to it would loop for the reader who needs the explanation most.
   * `?format=html` is the explainer whatever the Accept header says.
   */
  const howUrl = `${buyUrl}?format=html`;

  /** The site a sale is for: config, or what the host app says per request. */
  const propertyOf = (request) => {
    if (typeof o.property === 'function') {
      try {
        const p = o.property(request);
        if (p) return String(p);
      } catch {}
    } else if (o.property) {
      return o.property;
    }
    return new URL(o.siteUrl).hostname;
  };

  /**
   * The page a sale bought. On a gated URL that is the URL itself; on the
   * sales page it is whatever `?from=` says (the button and the 402 carry it),
   * since "/crawl" names the shop rather than the page anyone wanted.
   */
  const resourcePathOf = (request) => {
    const url = new URL(request.url);
    const from = url.searchParams.get('from');
    if (url.pathname === o.path || url.pathname.startsWith(`${o.path}/`)) {
      if (from && from.startsWith('/') && !from.startsWith('//') && from.length <= 1024) return from;
      return url.pathname;
    }
    const params = new URLSearchParams(url.search);
    for (const k of ['days', 'format', 'from']) params.delete(k);
    const q = params.toString();
    return `${url.pathname}${q ? `?${q}` : ''}`.slice(0, 1024);
  };

  /** A keyed hash of the caller's address: enough to tell repeat buyers apart, never the address. */
  const ipHashOf = async (request) => {
    const ip = clientIp(request);
    const key = o.ipSalt || secret;
    if (!ip || !key) return null;
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(key)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`ip:${ip}`)));
    return Array.from(sig.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  };

  /** Tell onEvent something happened. Never awaited, never able to break a request. */
  const emit = (event) => {
    if (!o.onEvent) return;
    try {
      const r = o.onEvent(event);
      if (r && typeof r.then === 'function') r.then(undefined, () => {});
    } catch {}
  };
  /*
   * One quote per caller, term and UTC day, so asking ten times is one challenge.
   * Keyed with the pass secret: it says nothing about the address it came from.
   */
  const quoteIdOf = async (request) =>
    o.onEvent || o.onSale
      ? `q_${(await hashOf(`quote:${clientIp(request) ?? ''}:${request.headers.get('user-agent') ?? ''}:${new Date().toISOString().slice(0, 10)}`)).slice(0, 32)}`
      : null;
  const hashOf = async (text) => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(secret || 'unsigned')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');
  };

  /** Who paid and where, as CoinPay's ledger and onSale both get it. */
  const saleContext = async (request, source) => ({
    property: propertyOf(request),
    resource_path: resourcePathOf(request),
    user_agent: (request.headers.get('user-agent') ?? '').slice(0, 512),
    ip_hash: await ipHashOf(request),
    source,
  });

  /*
   * The human checkout. On whenever there is a key to create sessions with
   * and a secret to sign the session cookie; shown only once CoinPay answers.
   */
  const checkoutPath = `${o.path}/checkout`;
  const checkoutKey = o.checkout ? o.checkout.apiKey || o.coinpay.apiKey : '';
  const cpCheckout =
    o.checkout && checkoutKey && secret
      ? checkoutClient({ apiKey: checkoutKey, baseUrl: o.checkout.baseUrl || o.coinpay.baseUrl, fetch: o.fetch })
      : null;
  const checkoutCookie = 'x402_checkout';

  /**
   * How many terms a request is asking to buy: `?days=N`, clamped to
   * [1, maxDays]. Anything unparseable is one day, which is what the offer
   * always meant before there was a way to ask for more.
   */
  const daysFrom = (request) => {
    const raw = new URL(request.url).searchParams.get('days');
    const n = Number.parseInt(raw ?? '', 10);
    if (!Number.isFinite(n) || n < 1) return 1;
    return Math.min(n, o.maxDays);
  };

  /**
   * The XNO entry's payee and raw amount for `days` terms, or null. `days`
   * times one term's raw, never the raw of `days` times the price, so a proof
   * for N terms is an exact multiple of the per-term amount, as for USDC.
   */
  const nanoFor = (days) => {
    if (!o.nano) return null;
    let rate;
    try {
      rate = typeof o.nano.rate === 'function' ? o.nano.rate() : o.nano.rate;
    } catch {
      return null;
    }
    const raw = xnoRaw(o.priceCents, rate);
    return raw ? { payTo: o.nano.payTo, amount: String(BigInt(raw) * BigInt(days)), binding: Boolean(o.nano.rpcUrl) } : null;
  };

  /** The offer for `days` terms: the same entries, `days` times the price. */
  const offer = (days = 1) =>
    enabled
      ? buildOffer({
          payTo: o.payTo,
          priceCents: o.priceCents * days,
          resource: buyUrl,
          description: `${days * o.passMinutes} minutes of crawl access to ${o.siteUrl}${days > 1 ? ` (${days} × ${o.passMinutes})` : ''}`,
          nano: nanoFor(days),
        })
      : { x402Version: 2, accepts: [] };

  /**
   * What /.well-known/x402-verify says: the methods this gateway really
   * offers (XNO only when a Nano payee is set), the payee and the price.
   * Null when the gateway is not selling, so nothing claims a shop that
   * would answer with an empty offer.
   */
  const verificationBadge = () =>
    enabled
      ? buildVerificationBadge({
          x402Version: 2,
          methods: o.nano ? [...METHODS, { key: 'xno_nano', network: 'nano', asset: 'XNO', label: 'XNO on Nano' }] : METHODS,
          payee: o.payTo,
          resource: buyUrl,
          price: { amount: (o.priceCents / 100).toFixed(2), currency: o.currency, minutes: o.passMinutes },
        })
      : null;

  const receipt = (days = 1, extra = {}) => ({
    ...offer(days),
    pass: {
      price,
      minutes: o.passMinutes,
      days,
      total: money(o.priceCents * days),
      maxDays: o.maxDays,
      header: o.header,
      buy: days > 1 ? `${buyUrl}?days=${days}` : buyUrl,
      buyDays: `${buyUrl}?days=<n>`,
    },
    /*
     * The other way in. A Power Key from the shop opens this site and every
     * other Profullstack property for good, so the 402 says so: a client that
     * has one but sent it in the wrong place, or that would rather buy once
     * than pay by the day, learns here where and how.
     */
    ...(o.powerKeys ? { powerKey: { shop: SHOP_URL, header: POWER_KEY_HEADER, bearer: true } } : {}),
    ...extra,
  });

  const noStore = {
    'cache-control': 'no-store',
    vary: 'Accept, User-Agent, X-Payment, Payment-Signature',
    'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE',
  };

  /**
   * The spec's PAYMENT-REQUIRED header for a 402: the same offer as the body,
   * base64 JSON. Absent when payments are off, since an empty offer is no
   * offer.
   */
  const required = (days = 1, error) =>
    enabled
      ? {
          'payment-required': paymentRequiredHeader(offer(days), {
            url: days > 1 ? `${buyUrl}?days=${days}` : buyUrl,
            error,
          }),
        }
      : {};
  const json = (body, status, headers = {}) =>
    new Response(JSON.stringify(body, null, 2), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', ...noStore, ...headers },
    });
  const html = (body, status, headers = {}) =>
    new Response(body, {
      status,
      headers: { 'content-type': 'text/html; charset=utf-8', ...noStore, ...headers },
    });

  const pageCtx = (days = 1, usage = null, quota = o.freeQuota) => ({
    quota: quota
      ? {
          requests: quota.requests,
          windowSeconds: quota.windowSeconds,
          used: usage?.count ?? null,
          resetSeconds: usage?.resetSeconds ?? null,
          exceeded: Boolean(usage?.overLimit),
        }
      : null,
    benefits: o.benefits,
    days,
    total: money(o.priceCents * days),
    siteName: o.siteName,
    siteUrl: o.siteUrl,
    buyUrl,
    price,
    minutes: o.passMinutes,
    maxDays: o.maxDays,
    header: o.header,
    enabled,
    offer: offer(),
    training: o.training,
    retrieval: o.retrieval,
    contact: o.contact,
    powerKey: o.powerKeys ? { shop: SHOP_URL, header: POWER_KEY_HEADER } : null,
    checkout: null,
  });

  /** The page context with the checkout button, when CoinPay serves sessions. */
  const pageCtxFor = async (request, days, usage, quota) => {
    const ctx = pageCtx(days, usage, quota);
    if (cpCheckout && (await cpCheckout.available())) {
      ctx.checkout = { action: checkoutPath, from: resourcePathOf(request), days };
    }
    return ctx;
  };

  /**
   * The pass a request presents: a day pass from the named header or a bearer
   * token, or a Power Key wherever @profullstack/keys reads one.
   */
  const passFrom = (request) => {
    const direct = request.headers.get(o.header);
    if (direct) return direct.trim();
    const m = /^Bearer\s+(cp_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(request.headers.get('authorization') ?? '');
    if (m) return m[1];
    const pk = o.powerKeys ? keyFrom(request) : null;
    if (pk) return pk;
    const cookie = cookieValue(request, o.passCookie);
    return cookie && cookie.startsWith('cp_') ? cookie : null;
  };

  /**
   * Whether a token opens the site: a live day pass this gateway minted, or a
   * Power Key signed by a key in `powerKeys` and not revoked. A Power Key is
   * bought once at the shop and honoured everywhere, which is the point of it:
   * the site never asks anyone whether it is good, it checks the signature.
   */
  const honours = async (token) => {
    if (!token) return false;
    if (isPowerKey(token)) {
      if (!o.powerKeys) return false;
      const result = await verifyKey(token, { publicKeys: o.powerKeys, revoked: o.revokedKeys });
      return result.ok;
    }
    return Boolean(await readPass(token, { secret }));
  };

  /**
   * Whether a request is charged by the lists, as a spoofed or stale browser
   * string, or as an impostor wearing a welcome search crawler's name from an
   * address that crawler's operator does not publish.
   */
  /*
   * A stale browser string is only charged for what a browser never asks for.
   *
   * Until 0.15.3 an old desktop Chrome or Firefox string was charged on every
   * request, and a person on a pinned office build, a VPN browser or a string
   * our version estimate had drifted past was handed a JSON price instead of
   * the page (profullstack.com, 2026-10-28: Chrome 130 and Firefox 130 got 402
   * while bare curl read the page). Age alone cannot tell a person from a
   * rotation pool, and refusing a person is the worse mistake, so a request that
   * asks the way a browser does -- a page (Accept: text/html), a subresource a
   * page loads, or a Next.js client navigation -- reads like anybody else. A
   * script wearing a copied string and asking for anything-but-HTML or JSON is still charged.
   */
  const staleCharged = (request) => {
    if (!o.chargeStaleBrowsers) return false;
    if (asksLikeABrowser(request)) return false;
    return isStaleBrowser(request.headers.get('user-agent') ?? '');
  };

  /** Charged on sight: a declared crawler, or an impostor wearing a welcome crawler's name. */
  const declaredPaid = (request) => {
    const ua = request.headers.get('user-agent') ?? '';
    return Boolean(o.isPaidAgent(ua) || (o.chargeImpostors && impostorCrawler(request, o.welcome)));
  };

  /*
   * Charged only past an allowance: a browser string that does not add up
   * (no Sec-Fetch headers, two years old) or a headless browser that says so.
   *
   * Until 0.16 these were charged on the first request, which is how a person
   * or an agent reading one page got a JSON price instead of it (profullstack.com
   * /plans, 2026-10-28, an agent with a stale Chrome string; ugig.net
   * /api/gigs/<id>, the same day, a seller's own listing read with Chrome/141
   * and no Sec-Fetch). None of these signals says how MUCH a caller reads, and
   * volume is what the pass is for, so they now buy a small per-address
   * allowance first (`suspectAllowance`, default 20 an hour) and pay after it.
   */
  const suspectBrowser = (request) => {
    const ua = request.headers.get('user-agent') ?? '';
    return Boolean(
      (o.chargeSpoofedBrowsers && isSpoofedBrowser(request)) ||
        staleCharged(request) ||
        (o.headless.length && isTrainingAgent(ua, o.headless)),
    );
  };

  /** Whether the lists would charge this request, allowance aside. */
  const isPaid = (request) => declaredPaid(request) || suspectBrowser(request);

  /** Whether the request carries one of the site's session cookies (presence only: a hint, never a pass). */
  const sessionNames = [].concat(o.sessionCookie ?? []);
  const hasSessionCookie = (request) => {
    if (!sessionNames.length) return false;
    if (sessionNames.some((want) => typeof want === 'function' && safeTest(want, request))) return true;
    const header = request.headers.get('cookie') ?? '';
    if (!header) return false;
    const names = header.split(';').map((part) => part.split('=')[0].trim()).filter(Boolean);
    return sessionNames.some((want) => (want instanceof RegExp ? names.some((n) => want.test(n)) : typeof want === 'string' && names.includes(want)));
  };

  /**
   * What the site's `authenticate` hook says about the credential a request
   * carries: true (verified), false (presented and refused) or null (none, or
   * the hook failed). A hook that throws is no opinion, never a refusal.
   */
  const authenticated = async (request) => {
    if (!o.authenticate) return null;
    try {
      const verdict = await o.authenticate(request);
      return verdict === true || verdict === false ? verdict : null;
    } catch {
      return null;
    }
  };

  /**
   * Whether a request reads free and unmetered: a search crawler whose address
   * agrees with its name, a retrieval crawler from its operator's published
   * addresses, or a named retrieval crawler / AI chat fetcher whose operator
   * publishes none. A name that belongs to an address-checked list is never
   * believed on its name alone.
   */
  const isWelcome = (request) => {
    if (isTrusted(request)) return true;
    if (welcomeCrawler(request, o.welcome)) return true;
    if (welcomeCrawler(request, o.verifiedRetrieval)) return true;
    const ua = (request.headers.get('user-agent') ?? '').toLowerCase();
    if (!ua) return false;
    // The default lists count even when switched off: switching off address
    // checks must not turn "bingbot" into a name anyone can wear.
    const checked = [...WELCOME_CRAWLERS, ...VERIFIED_RETRIEVAL, ...(o.welcome ?? []), ...(o.verifiedRetrieval ?? [])];
    if (checked.some((c) => ua.includes(c.token.toLowerCase()))) return false;
    return isTrainingAgent(ua, o.retrieval);
  };

  /**
   * Answer one request with the sale.
   *
   * The pass comes back as the BODY of a 200, not as the page that was asked
   * for: the buyer is a program reading stdout, `coinpay x402 pay` prints the
   * body and not the headers, and a crawler that wanted the page can fetch it
   * again a moment later with the pass.
   */
  async function sell(request, context = {}) {
    const ua = request.headers.get('user-agent') ?? '';
    const quoteId = await quoteIdOf(request);
    // The spec's header first, then the one CoinPay's payer has always sent.
    const proofHeader = request.headers.get('payment-signature') || request.headers.get('x-payment');
    const asked = daysFrom(request);
    // Present when the free allowance is what stopped this request, rather than
    // the crawler lists. It changes what the 402 says, not what it costs.
    const usage = context.usage ?? null;
    /*
     * The allowance the caller was measured against. Defaults to this
     * gateway's own, but a caller that keeps its own counter -- an app-wide
     * throttle metering every route, not just the crawler lists -- hands its
     * own in, so the 402 quotes the limit that actually stopped the request
     * rather than one the gateway happens to hold.
     */
    const quota = context.quota ?? o.freeQuota;
    const rateHeaders = usage && quota ? quotaHeaders(quota, usage) : {};

    if (proofHeader) {
      if (!enabled) return json(receipt(asked, { error: 'Payments are not switched on here.' }), 402);
      const refuse = (days, error) => json(receipt(days, { error }), 402, required(days, error));
      const payment = decodePayment(proofHeader);
      if (!payment) return refuse(asked, 'The payment proof (PAYMENT-SIGNATURE or X-PAYMENT) is not base64 JSON.');
      const unit = expectedFor(payment, offer(1));
      if (!unit) return refuse(asked, 'Proof does not match an offered network.');

      /*
       * The money decides the term, not the URL. A proof is an authorization
       * for an exact value, and the value the buyer signed is what CoinPay
       * will move -- so the days it buys are read off the proof: a whole
       * number of day-prices, at most maxDays. `?days=` shaped the offer the
       * buyer read; if they then signed for a different multiple, they get
       * what they paid for, and if they signed for something that is not a
       * multiple they get nothing, before anyone is charged.
       */
      const days = daysPaid(paidValueOf(payment), unit.amount, o.maxDays);
      if (!days) {
        return refuse(
          asked,
          `Pay a whole number of days: ${unit.amount} per day in the token's smallest unit, up to ${o.maxDays} days. Add ?days=<n> to ${buyUrl} for the offer.`,
        );
      }
      const expected = expectedFor(payment, offer(days));
      const term = days * o.passMinutes * 60;

      const now = Math.floor(Date.now() / 1000);
      const coinpay = { apiKey: o.coinpay.apiKey, baseUrl: o.coinpay.baseUrl, fetch: o.fetch };
      const sale = await saleContext(request, 'x402');
      // With its own node configured, a Nano proof is read there and claimed here; CoinPay is not asked.
      const direct = payment.network === 'nano' && Boolean(o.nano?.rpcUrl);
      const about = { userAgent: ua, network: payment.network ?? null, quoteId };
      emit({ type: 'proof', ...about });
      const result = direct
        ? await settleNano(payment, expected, { rpcUrl: o.nano.rpcUrl, claims: o.nano.claims, fetch: o.fetch, now: () => now })
        : await verifyAndSettle(payment, expected, { ...coinpay, metadata: sale });

      if (result.ok || result.pending) emit({ type: 'verified', ...about });

      let expiresAt = null;
      let replayed = false;
      let txHash = result.txHash ?? null;
      let unsure = result.pending ? 'pending' : null;
      const validBefore = validBeforeOf(payment);
      if (result.ok) {
        expiresAt = now + term;
      } else if (result.replay && direct) {
        /*
         * The same block for the same order, presented again: the payer lost
         * our answer. The claim remembers when it was first credited, so the
         * pass it gets back ends where the first one did.
         */
        if (Number.isFinite(result.claimedAt)) {
          expiresAt = result.claimedAt + term;
          replayed = true;
        }
      } else if (result.replay) {
        /*
         * Paid once, lost the answer, asked again with the same proof. Answered
         * with a pass -- but only if the money really moved, and only within
         * the proof's own validity window plus one term, so the same header
         * cannot be replayed for day after day. validBefore is set by the
         * payer at signing time, typically ten minutes out; nothing else about
         * "when was this bought" survives without a table.
         */
        const before = await settlementState(payment, coinpay);
        txHash = before.txHash;
        if (before.state === 'settled' && validBefore) {
          expiresAt = Math.min(now + term, validBefore + term);
          replayed = true;
        } else if (before.state === 'pending') {
          unsure = 'pending';
        }
      }
      /*
       * Nobody knows yet whether the money moved. Say so, and do NOT quote a
       * price: a client that reads an offer pays it. Once the authorization has
       * expired the transfer cannot happen any more, and a fresh offer is safe.
       */
      if (!expiresAt && (result.unavailable || (unsure && !(validBefore && validBefore + 60 < now)))) {
        emit({ type: result.unavailable ? 'unavailable' : 'pending', ...about });
        return json(
          {
            error: result.unavailable
              ? 'The payment service did not answer, so this payment was not taken. Send the same proof again shortly.'
              : 'This payment is still settling. Do not sign another one: send this same proof again and it is answered with the pass if the money moved.',
            status: result.unavailable ? 'payment_not_checked' : 'settlement_pending',
            reference: nonceOf(payment),
            retry_after_seconds: 10,
          },
          503,
          { 'retry-after': '10' },
        );
      }
      if (!expiresAt || expiresAt <= now) {
        emit({ type: 'failed', ...about });
        return refuse(days, result.reason ?? 'Payment could not be settled.');
      }

      const ref = nonceOf(payment) ?? result.ref ?? null;
      const pass = await mintPass({ secret, ref, expiresAt, now });
      const expires = new Date(pass.expiresAt * 1000).toISOString();
      const sold = {
            payer: result.payer ?? null,
            ref,
            token: pass.token,
            expiresAt: expires,
            userAgent: ua,
            priceCents: o.priceCents,
            days,
            totalCents: o.priceCents * days,
            currency: o.currency,
            property: sale.property,
            resourcePath: sale.resource_path,
            ipHash: sale.ip_hash,
            source: 'x402',
            network: result.network ?? payment.network ?? null,
            txHash,
            asset: expected.asset ?? (direct ? 'XNO' : null),
            atomicAmount: expected.amount,
            decimals: payment.network === 'nano' ? 30 : 6,
            quoteId,
            referralCode: referralCodeOf(request),
            metadata: { ...sale, ...(result.payer ? { payer: result.payer } : {}) },
      };
      if (o.onSale && !replayed) {
        try {
          await o.onSale(sold);
        } catch {
          // Accounting must never cost a buyer the pass it paid for.
        }
      }
      /*
       * A replay is usually a sale already reported, but not when the first
       * settlement answer was lost: nobody called onSale then. Hand the same sale
       * to onEvent, whose readers dedupe on `ref`; onSale keeps its old promise of
       * firing once.
       */
      if (replayed) emit({ type: 'recovered', ...about, sale: sold });
      return json(
        {
          ok: true,
          pass: pass.token,
          expires_at: expires,
          days,
          minutes: days * o.passMinutes,
          header: o.header,
          replayed,
          use: `curl -H "${o.header}: ${pass.token}" ${o.siteUrl}/`,
        },
        200,
        {
          [o.header]: pass.token,
          [`${o.header}-expires`]: expires,
          'payment-response': paymentResponseHeader({
            transaction: txHash ?? ref,
            network: result.network ?? payment.network,
            payer: result.payer,
          }),
        },
      );
    }

    emit({ type: 'challenge', userAgent: ua, quoteId, ref: null });
    const massCtx = context.mass ?? null;
    if (wantsHtml(request.headers.get('accept')) || new URL(request.url).searchParams.get('format') === 'html') {
      const ctx = await pageCtxFor(request, asked, usage, quota);
      if (massCtx) ctx.mass = massCtx;
      return html(o.page(ctx), 402, { ...rateHeaders, ...required(asked) });
    }
    if (massCtx) {
      return json(
        receipt(asked, {
          error: massCtx.surge
            ? `${o.siteName} is being scraped in bulk, so its pages are read with a pass right now: ${price} a day.`
            : 'This address has read more pages than a person does. Buy a pass to keep reading.',
        }),
        402,
        required(asked),
      );
    }

    if (usage && quota) {
      // Say what ran out, when it comes back, and what a pass costs, in that
      // order. A caller reading this is deciding between waiting, rotating
      // addresses, and paying, and the numbers are the argument.
      return json(
        receipt(asked, {
          error:
            `Free allowance used: ${quota.requests} requests per ` +
            `${quota.windowSeconds}s. It resets in ${usage.resetSeconds}s. ` +
            `A pass removes the limit for ${price} a day.`,
          quota: {
            requests: quota.requests,
            windowSeconds: quota.windowSeconds,
            used: usage.count,
            resetSeconds: usage.resetSeconds,
          },
          ...(o.benefits ? { unlocks: o.benefits } : {}),
        }),
        402,
        { ...rateHeaders, ...required(asked) },
      );
    }

    return json(receipt(asked, { error: `Payment required for training crawlers. Read ${howUrl} for how.` }), 402, required(asked));
  }

  /* ------------------------------------------------------------ checkout -- */

  /** Sign and read the cookie that carries a session id to the return page. */
  const signId = async (id) => {
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`checkout:${id}`)));
    return Array.from(sig.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  };
  const sessionFromCookie = async (request) => {
    const raw = cookieValue(request, checkoutCookie);
    if (!raw) return null;
    const dot = raw.lastIndexOf('.');
    if (dot < 0) return null;
    const id = decodeURIComponent(raw.slice(0, dot));
    if (!isSessionId(id)) return null;
    return (await signId(id)) === raw.slice(dot + 1) ? id : null;
  };

  const notice = (status, title, body, headers = {}) =>
    html(o.renderNotice({ siteName: o.siteName, siteUrl: o.siteUrl, buyUrl: howUrl, title, body }), status, headers);

  /** Read a form or JSON body, whichever the buyer sent. */
  const readForm = async (request) => {
    const type = (request.headers.get('content-type') ?? '').toLowerCase();
    try {
      if (type.includes('application/json')) {
        const j = await request.json();
        return j && typeof j === 'object' ? j : {};
      }
      const text = await request.text();
      return Object.fromEntries(new URLSearchParams(text.slice(0, 8192)));
    } catch {
      return {};
    }
  };

  /** POST /crawl/checkout: create a CoinPay session for a pass and send the buyer to it. */
  async function startCheckout(request) {
    if (!cpCheckout || !enabled) return notice(404, 'Checkout is not available here', 'This site does not sell passes through checkout yet.');
    if (request.method !== 'POST') return notice(405, 'Use the button', `Open <a href="${howUrl}">the pass page</a> and press Buy.`, { allow: 'POST' });
    const form = await readForm(request);
    const email = String(form.email ?? '').trim().toLowerCase();
    if (!isEmail(email)) return notice(400, 'An email address is needed', `CoinPay sends the receipt there. <a href="${howUrl}">Go back</a> and enter one.`);
    const n = Number.parseInt(String(form.days ?? '1'), 10);
    const days = Number.isFinite(n) && n >= 1 ? Math.min(n, o.maxDays) : 1;
    const fromRaw = String(form.from ?? '');
    const from = fromRaw.startsWith('/') && !fromRaw.startsWith('//') ? fromRaw.slice(0, 1024) : o.path;

    let account = null;
    if (o.checkout.account) {
      try {
        account = (await o.checkout.account(request)) || null;
      } catch {}
    }
    const property = propertyOf(request);
    const ctx = await saleContext(request, 'checkout');
    const cents = o.priceCents * days;
    const minutes = o.checkout.expiresInMinutes ?? 60;
    const created = await cpCheckout.create({
      amount: Number((cents / 100).toFixed(2)),
      currency: 'USD',
      description: `${days === 1 ? 'Day pass' : `${days}-day pass`} for ${o.siteName}`,
      customer_email: email,
      account_id: account ? String(account) : email,
      property,
      metadata: {
        kind: 'crawl_pass',
        source: 'x402-gateway',
        property,
        resource_path: from,
        days,
        price_cents: o.priceCents,
        user_agent: ctx.user_agent,
        ip_hash: ctx.ip_hash,
      },
      success_url: `${o.siteUrl}${checkoutPath}/return?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: howUrl,
      expires_in_minutes: minutes,
    });
    if (!created.ok) {
      return created.missing
        ? notice(503, 'Checkout is not open yet', `Card-free checkout is still being switched on. Meanwhile a pass can be bought over x402: see <a href="${howUrl}">the pass page</a>.`)
        : notice(502, 'Checkout could not start', `CoinPay did not create the payment (${esc(created.reason)}). Try again in a minute, or <a href="${howUrl}">go back</a>.`);
    }
    const cookie = `${checkoutCookie}=${encodeURIComponent(created.id)}.${await signId(created.id)}; Path=${checkoutPath}; Max-Age=${(minutes + 60) * 60}; HttpOnly; Secure; SameSite=Lax`;
    if ((request.headers.get('accept') ?? '').includes('application/json')) {
      return json({ id: created.id, url: created.url }, 200, { 'set-cookie': cookie });
    }
    return new Response(null, { status: 303, headers: { location: created.url, 'set-cookie': cookie, ...noStore } });
  }

  /**
   * Mint the pass a paid session bought, from what CoinPay says about it.
   * Resolves to `{ ok: true, token, expiresAt, days, state }`, or
   * `{ ok: false, pending|dead, state }`.
   *
   * The pass runs from when the session was paid, so reloading the return
   * page re-mints the same pass rather than a longer one.
   */
  async function passForSession(id) {
    if (!cpCheckout || !isSessionId(id)) return { ok: false, state: null };
    const session = await cpCheckout.get(id);
    if (!session) return { ok: false, state: null };
    const state = sessionState(session);
    if (state.id && state.id !== id) return { ok: false, state };
    if (!state.paid) return { ok: false, pending: !state.dead, dead: state.dead, state };
    // A session for another property of the same business opens nothing here.
    const property = o.property && typeof o.property === 'string' ? o.property : new URL(o.siteUrl).hostname;
    if (state.property && typeof o.property !== 'function' && String(state.property).toLowerCase() !== property.toLowerCase()) {
      return { ok: false, foreign: true, state };
    }
    if (state.metadata?.kind && state.metadata.kind !== 'crawl_pass') return { ok: false, foreign: true, state };
    if (state.currency !== 'USD' || !Number.isFinite(state.cents) || state.cents < o.priceCents) return { ok: false, state };
    const days = Math.min(o.maxDays, Math.floor(state.cents / o.priceCents));
    const now = Math.floor(Date.now() / 1000);
    const from = state.paidAt && state.paidAt <= now ? state.paidAt : now;
    const expiresAt = from + days * o.passMinutes * 60;
    if (expiresAt <= now) return { ok: false, expired: true, state };
    const pass = await mintPass({ secret, ref: `checkout:${id}`, expiresAt: expiresAt, now: Math.min(from, now) });
    return { ok: true, token: pass.token, expiresAt: pass.expiresAt, days, state };
  }

  /** Tell onSale about a checkout sale. Swallows the hook's errors, like the x402 path. */
  const reportCheckout = async (id, minted, request) => {
    if (!o.onSale) return;
    const st = minted.state;
    try {
      await o.onSale({
        payer: st.email ?? null,
        ref: `checkout:${id}`,
        token: minted.token,
        expiresAt: new Date(minted.expiresAt * 1000).toISOString(),
        userAgent: st.metadata?.user_agent ?? request?.headers.get('user-agent') ?? '',
        priceCents: o.priceCents,
        days: minted.days,
        totalCents: st.cents,
        currency: 'USD',
        property: st.property ?? propertyOf(request ?? new Request(o.siteUrl)),
        resourcePath: st.metadata?.resource_path ?? null,
        ipHash: st.metadata?.ip_hash ?? null,
        source: 'checkout',
        email: st.email ?? null,
        accountId: st.accountId ?? null,
        checkoutSessionId: id,
        metadata: st.metadata,
      });
    } catch {}
  };

  /** GET /crawl/checkout/return: the buyer is back from CoinPay; show the pass. */
  async function checkoutReturn(request) {
    if (!cpCheckout) return notice(404, 'Checkout is not available here', 'This site does not sell passes through checkout yet.');
    const fromCookie = await sessionFromCookie(request);
    const q = new URL(request.url).searchParams;
    const fromQuery = ['session_id', 'checkout_session_id', 'session'].map((k) => q.get(k)).find((v) => isSessionId(v ?? ''));
    const id = fromCookie ?? fromQuery ?? null;
    if (!id) return notice(400, 'No checkout to show', `This page opens after paying at CoinPay. <a href="${howUrl}">Buy a pass</a>.`);
    const minted = await passForSession(id);
    if (!minted.ok) {
      if (minted.pending) {
        return notice(
          202,
          'Waiting for the payment to confirm',
          'CoinPay has not marked this payment paid yet. Crypto payments need a block or two; this page checks again every 15 seconds.',
          { refresh: '15' },
        );
      }
      if (minted.dead) return notice(410, 'This checkout closed unpaid', `Nothing was charged. <a href="${howUrl}">Start again</a>.`);
      if (minted.expired) return notice(410, 'This pass has already run out', `<a href="${howUrl}">Buy another</a>.`);
      return notice(502, 'Could not read this checkout', 'CoinPay did not answer for this payment. Reload in a minute; a paid pass is not lost.');
    }
    // Report the sale once per browser: the cookie is cleared on the way out.
    if (fromCookie) await reportCheckout(id, minted, request);
    const expires = new Date(minted.expiresAt * 1000).toISOString();
    const maxAge = Math.max(0, minted.expiresAt - Math.floor(Date.now() / 1000));
    const headers = new Headers({ 'content-type': 'text/html; charset=utf-8', ...noStore, [o.header]: minted.token, [`${o.header}-expires`]: expires });
    headers.append('set-cookie', `${o.passCookie}=${minted.token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);
    headers.append('set-cookie', `${checkoutCookie}=; Path=${checkoutPath}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
    const body = o.renderPassPage({
      siteName: o.siteName,
      siteUrl: o.siteUrl,
      buyUrl: howUrl,
      token: minted.token,
      expiresAt: expires,
      days: minted.days,
      header: o.header,
      cookie: o.passCookie,
      email: minted.state.email,
    });
    return new Response(body, { status: 200, headers });
  }

  /**
   * A CoinPay webhook about a checkout session. The body is only a hint: the
   * session is read back from CoinPay with this site's key, so a forged call
   * mints nothing. Resolves to the minted pass (for a site that emails it) or
   * null. Mount it on a site's existing webhook route, or let the gateway
   * answer POST /crawl/checkout/webhook itself.
   */
  async function checkoutPaid(bodyOrId, request) {
    const id = typeof bodyOrId === 'string' ? bodyOrId : sessionIdFromWebhook(bodyOrId);
    if (!id) return null;
    const minted = await passForSession(id);
    if (!minted.ok) return null;
    await reportCheckout(id, minted, request);
    return { token: minted.token, expiresAt: new Date(minted.expiresAt * 1000).toISOString(), days: minted.days, email: minted.state.email, accountId: minted.state.accountId, ref: `checkout:${id}` };
  }

  async function checkoutWebhook(request) {
    if (request.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405, { allow: 'POST' });
    let body = {};
    try {
      body = await request.json();
    } catch {}
    const minted = await checkoutPaid(body, request);
    return json({ ok: true, minted: Boolean(minted) }, 200);
  }

  /** The routes under the sales page. Null for anything else. */
  async function checkoutRoute(request, path) {
    if (path === checkoutPath) return startCheckout(request);
    if (path === `${checkoutPath}/return`) return checkoutReturn(request);
    if (path === `${checkoutPath}/webhook`) return checkoutWebhook(request);
    return null;
  }

  /* ------------------------------------------------------------- pricing -- */

  /**
   * One allowance as the pricing page states it, read off a resolved quota.
   * `requests: null` means this kind of caller is not counted; `none` is what
   * a caller with no quota gets (null: uncounted, 0: nothing free).
   */
  const allowance = (quota, none = null, extra = {}) => ({
    requests: quota ? quota.requests : none,
    windowSeconds: quota ? quota.windowSeconds : null,
    per: quota?.identify ? 'caller' : 'address',
    paths: quota?.paths ?? null,
    ...extra,
  });

  /**
   * What is free here, by kind of caller, from the rules `handle` enforces:
   * `freeQuota` for ordinary callers, the mass-scrape gate's per-address page
   * loads, `botQuota` for the crawlers the lists charge (and impostors, which
   * are charged with them), `suspectAllowance` for a browser string that does
   * not add up, the welcome lists, the script challenge, the forged-referrer
   * rule and the site-wide gates. A whole entry is null when this site has no
   * such rule.
   *
   * `handed` is the allowance of a counter the gateway does not hold (an
   * app-wide throttle that meters every route and calls `sell` when it runs
   * out), stated in place of `freeQuota` exactly as `sell` quotes it on a 402.
   */
  const freeTier = (handed = null) => {
    const own =
      handed && Number.isFinite(handed.requests) && handed.requests >= 1 && Number.isFinite(handed.windowSeconds) && handed.windowSeconds > 0
        ? {
            requests: Math.floor(handed.requests),
            windowSeconds: Math.floor(handed.windowSeconds),
            per: 'caller',
            paths: Array.isArray(handed.paths) && handed.paths.length ? handed.paths.map(String) : null,
          }
        : null;
    const kinds = [o.headless.length ? 'headless' : null, o.chargeStaleBrowsers ? 'stale' : null, o.chargeSpoofedBrowsers ? 'spoofed' : null].filter(Boolean);
    const perAddress = o.massScrape?.perAddress ?? null;
    /*
     * Who `isWelcome` lets through: search crawlers checked by address
     * (`welcome`), retrieval crawlers checked by address (`verifiedRetrieval`),
     * and retrieval names no address-checked list claims. A name on a checked
     * list is never believed on the name alone, switched off or not.
     */
    const checked = [...WELCOME_CRAWLERS, ...VERIFIED_RETRIEVAL, ...(o.welcome ?? []), ...(o.verifiedRetrieval ?? [])].map((c) => c.token.toLowerCase());
    const named = o.retrieval.some((name) => !checked.some((token) => String(name).toLowerCase().includes(token)));
    const welcomed = [o.welcome?.length ? 'search' : null, o.verifiedRetrieval?.length || named ? 'retrieval' : null].filter(Boolean);
    return {
      people: own ?? allowance(o.freeQuota),
      pageLoads: perAddress ? allowance(perAddress, null, { per: 'address', paths: o.massScrape.paths }) : null,
      crawlers: allowance(o.botQuota, 0, { impostors: Boolean(o.chargeImpostors && o.welcome?.length) }),
      suspectBrowsers: kinds.length ? allowance(o.suspectAllowance, 0, { kinds }) : null,
      welcomeCrawlers: welcomed.length ? allowance(null, null, { kinds: welcomed }) : null,
      // Paths a caller must run the script challenge on before reading; `some` when the site's `when` picks the requests.
      challenge: o.challenge && secret ? { paths: o.challenge.paths, some: Boolean(o.challenge.when) } : null,
      // A page load whose headers say nobody followed a link, yet names this site as its referrer, is sold a pass.
      forgedReferrer: o.forgedReferrer,
      // The site-wide gates: 'check' (massScrape: a browser check or a pass during a surge), 'pass' (coldDirect alone: direct loads are sold a pass).
      surge: o.massScrape ? 'check' : o.coldDirect ? 'pass' : null,
    };
  };

  /** What the x402 offer is payable in, in words: the methods `offer()` lists. */
  const payableIn = () => [...METHODS.map((m) => m.label), ...(nanoFor(1) ? ['XNO on Nano'] : [])];

  /*
   * One copy for everyone, for five minutes. The exception is JSON chosen by
   * the Accept header alone: it shares its address with the HTML page, and a
   * shared cache that ignores `Vary` would hand it to the next browser, so
   * that one answer is `private`. `?format=json` has an address of its own.
   */
  const pricingCache = (shared) => ({ 'cache-control': `${shared ? 'public' : 'private'}, max-age=300`, vary: 'Accept' });

  /**
   * The pricing page: what is free, what a pass costs and how to buy one, as
   * HTML for a browser or JSON for `Accept: application/json` (`?format=json`
   * and `?format=html` settle it whatever the Accept header says).
   *
   * Every number is read from this gateway's resolved options, so the page
   * cannot disagree with what `handle` enforces. It reads no cookie and sets
   * none, spends nothing against any allowance, and carries no per-caller
   * state, so it is cacheable for everyone. GET and HEAD only. It states this
   * gateway's rules: a limit the site keeps by other means is not on it
   * unless it is handed in as `context.quota`.
   *
   * The Buy button is the sales page's own form, posted to the same checkout
   * route, and like there it shows only while CoinPay serves checkout
   * sessions; otherwise the page gives the x402 steps instead.
   *
   * @param {Request} request
   * @param {{quota?: {requests: number, windowSeconds: number, paths?: string[]}|null}} [context]  the allowance of a counter the site keeps itself, stated in place of `freeQuota`
   * @returns {Promise<Response>}
   */
  async function pricing(request, context = {}) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ error: 'The pricing page is read with GET or HEAD.' }, 405, { allow: 'GET, HEAD' });
    }
    const url = new URL(request.url);
    const format = url.searchParams.get('format');
    const accept = String(request.headers.get('accept') ?? '').toLowerCase();
    const asJson = format === 'json' || (format !== 'html' && !wantsHtml(accept) && accept.includes('application/json'));
    const headers = asJson
      ? { 'content-type': 'application/json; charset=utf-8', ...pricingCache(format === 'json'), 'access-control-allow-origin': '*' }
      : { 'content-type': 'text/html; charset=utf-8', ...pricingCache(true) };
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers });

    const hosted = Boolean(enabled && cpCheckout && (await cpCheckout.available()));
    const free = freeTier(context?.quota ?? null);
    if (asJson) {
      const body = {
        site: { name: o.siteName, url: o.siteUrl },
        free,
        pass: {
          usdPerDay: Number((o.priceCents / 100).toFixed(6)),
          maxDays: o.maxDays,
          minutes: o.passMinutes,
          price,
          header: o.header,
          unlocks: o.benefits ?? [],
          buy: buyUrl,
        },
        checkout: hosted ? 'coinpay' : enabled ? 'x402' : null,
        how: howUrl,
      };
      return new Response(JSON.stringify(body, null, 2), { status: 200, headers });
    }
    // The address as it was asked for, without a trailing slash: where the form says the buyer started.
    const here = url.pathname.replace(/\/+$/, '');
    const from = here.startsWith('/') && !here.startsWith('//') && here.length <= 1024 ? here : o.pricingPath;
    const body = renderPricingPage({
      siteName: o.siteName,
      siteUrl: o.siteUrl,
      pricingUrl: `${o.siteUrl}${from}`,
      buyUrl,
      howUrl,
      price,
      minutes: o.passMinutes,
      maxDays: o.maxDays,
      maxTotal: money(o.priceCents * o.maxDays),
      header: o.header,
      enabled,
      free,
      benefits: o.benefits,
      powerKey: o.powerKeys ? { shop: SHOP_URL, header: POWER_KEY_HEADER } : null,
      checkout: hosted ? { action: checkoutPath, from, days: 1 } : null,
      methods: payableIn(),
    });
    return new Response(body, { status: 200, headers });
  }

  /*
   * The addresses the adapters' pricing fallback answers. None when it is
   * switched off, and none when `pricingPath` is an address the gateway
   * already answers itself (the sales page and its checkout routes, the
   * verification badge, the challenge stylesheet): those keep working as they
   * always have.
   */
  const pricingTaken =
    o.pricingPath === o.path ||
    o.pricingPath.startsWith(`${o.path}/`) ||
    o.pricingPath === VERIFY_PATH ||
    Boolean(o.challenge?.cssPath && `${o.pricingPath}/`.startsWith(o.challenge.cssPath));
  const pricingPaths = o.pricingFallback && !pricingTaken ? [o.pricingPath, `${o.pricingPath}/`] : [];

  /**
   * Whether an adapter should let the app answer this request and put the
   * pricing page in place of a 404: a GET or HEAD for exactly `pricingPath`
   * (or that with a trailing slash) while `pricingFallback` is on.
   *
   * Such a request skips `handle`, so reading the price is never charged and
   * never counted. Two rules that cost nothing to keep stay ahead of it: a
   * denied network is still refused, and a request carrying a payment proof
   * still goes to the sale.
   *
   * @param {Request} request
   * @returns {boolean}
   */
  function isPricingFallback(request) {
    if (!pricingPaths.length) return false;
    if (request.method !== 'GET' && request.method !== 'HEAD') return false;
    let path;
    try {
      path = new URL(request.url).pathname;
    } catch {
      return false;
    }
    if (!pricingPaths.includes(path)) return false;
    if (denied.length && inCidrs(clientIp(request), denied)) return false;
    return !hasProof(request);
  }

  /**
   * Browsers from data centres (0.25). p0dcasters.com 2027-01-01: 392k Chrome
   * page loads in 19 hours, 98% of them from 5,889 Tencent Cloud and Huawei
   * Cloud addresses, a few pages an hour each, every one with the challenge
   * solved and a fresh profile. Under every per-address limit, proven to the
   * surge gate, indistinguishable from a person by anything it sends. What it
   * cannot change cheaply is where it runs: people do not read podcast pages
   * from a cloud VM. A declared crawler is not judged here (the lists and the
   * address-verified welcome do that), only a client claiming to be a browser.
   */
  async function hostingGate(request, path) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return null;
    const ua = request.headers.get('user-agent') ?? '';
    if (!ua.startsWith('Mozilla/')) return null;
    if (!inRanges(clientIp(request), o.chargeHosting)) return null;
    if (o.appPaths && isAppPath(path, o.appPaths)) return null;
    if (isOpen(path)) return null;
    if (await honours(passFrom(request))) return null;
    if ((await authenticated(request)) === true) return null;
    if (isWelcome(request)) return null;
    hostingRefused += 1;
    hostingReport?.count(path);
    return sell(request);
  }

  /** The mass-scrape gate: a 402 when it is on (or this address reads too much), else null. */
  async function massGate(request, path) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return null;
    if (o.massScrape.paths) {
      if (!meters(o.massScrape, path)) return null;
    } else if (path === '/' || !isPageLoad(request)) {
      return null;
    }
    if (o.appPaths && isAppPath(path, o.appPaths)) return null;
    if (isOpen(path)) return null;
    if (await honours(passFrom(request))) return null;
    if ((await authenticated(request)) === true) return null;
    if (isWelcome(request)) return null;

    /*
     * People are not the swarm (0.19). Until now a surge sold a pass to every
     * anonymous page load, so on any site with real traffic (the default trips
     * at one page a second) people were asked to pay for as long as the site
     * was busy: saasrow 2026-11-25, every visitor in every browser, Tron on
     * KDE included. A browser that has passed the challenge today (a second of
     * script, once a day per address) reads, and is not counted toward the
     * surge either, or its own reading would keep the surge on. One that has
     * not is asked to pass it instead of being sold a pass. The swarm that
     * rotates its address every page pays the challenge on every page, which
     * is what the challenge is for; an address reading heavily is still sold
     * a pass whatever it has proved.
     */
    const ip = clientIp(request);
    const proof = surgeChallenge();
    const proven = Boolean(proof && ip && (await passedChallenge(request, { secret, cookie: proof.cookie, ip, work: proof.work, css: Boolean(proof.cssPath) })));

    let heavy = false;
    if (o.massScrape.perAddress) {
      const usage = ip ? await spend(o.massScrape.perAddress, `mass:${ip}`) : null;
      heavy = Boolean(usage?.overLimit);
    }
    if (proven && !heavy) return null;

    const seen = mass.hit();
    if (seen.tripped && o.massScrape.onChange) {
      try {
        o.massScrape.onChange(mass.state());
      } catch {}
    }
    if (!seen.on && !heavy) return null;
    massReport?.count(path);
    if (seen.on && !heavy && proof && ip && wantsHtml(request.headers.get('accept'))) {
      const token = await challengeToken(secret, ip);
      return html(challengePage({ token, cookie: proof.cookie, buyUrl, work: proof.work, cssPath: proof.cssPath }), 402, required(1));
    }
    return sell(request, { mass: { heavy, surge: seen.on } });
  }

  /**
   * Cold direct loads (0.21). pit.world 2026-12-17: one Chrome profile on a
   * new proxy address for every listing page, ~750 pages an hour, each a
   * navigation nobody started from a page (`Sec-Fetch-Site: none`, no Referer)
   * straight to a deep page. It ran at a fifth of the mass-scrape rate, so it
   * never tripped a surge by itself, and when a surge was on it solved the
   * challenge on every page (two requests an address, the second with the
   * cookie) and read free: paying a second of script per page is a price a
   * swarm is glad to pay.
   *
   * What it cannot change without becoming a browser somebody is using is how
   * it arrives. People reach a deep page by a link: from a search engine
   * (cross-site), from this site (same-origin). A typed address, a bookmark or
   * a link opened from another app is the rare case, and it is rarer still from
   * an address that has never followed a link here. So those are counted over
   * every address, and past the rate each one is sold a pass, whatever it has
   * proved, until the rate has stayed under for `holdSeconds`. The refusals are
   * counted too, or selling would end the surge that selling answers.
   */
  async function coldGate(request, path) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return null;
    if (path === '/' || !isPageLoad(request)) return null;
    if (o.coldDirect.paths && !meters(o.coldDirect, path)) return null;
    const site = (request.headers.get('sec-fetch-site') ?? '').trim().toLowerCase();
    if (!site) return null;
    const ip = clientIp(request);
    const t = Date.now();
    if (site === 'same-origin' || site === 'same-site') {
      // Followed a link inside the site: this address is somebody reading.
      if (ip) {
        coldKnown.delete(ip);
        coldKnown.set(ip, t + o.coldDirect.knownSeconds * 1000);
        if (coldKnown.size > 50_000) coldKnown.delete(coldKnown.keys().next().value);
      }
      return null;
    }
    if (site !== 'none') return null;
    if (o.appPaths && isAppPath(path, o.appPaths)) return null;
    if (isOpen(path)) return null;
    if (ip && coldKnown.get(ip) > t) return null;
    if (await honours(passFrom(request))) return null;
    if ((await authenticated(request)) === true) return null;
    if (isWelcome(request)) return null;

    if (!cold.hit().on) return null;
    coldReport?.count(path);
    return sell(request, { mass: { heavy: false, surge: true } });
  }

  /**
   * The challenge a surge asks browsers to pass: the site's own when it has
   * one, else a script with 16 bits of proof of work. Null without a secret to
   * sign it, and then a surge sells to everyone as before 0.19.
   */
  function surgeChallenge() {
    if (!secret) return null;
    if (o.challenge) return o.challenge;
    return { cookie: 'pf_js', work: challengeWork(true), cssPath: null };
  }

  /**
   * The gate. Null means "not for me, carry on".
   *
   * The sales page is answered for EVERYONE, so an operator can read it and a
   * client can pay at it whatever user agent it wears. Every other decision
   * starts from the user agent.
   */
  async function handle(request) {
    /*
     * Addresses that serve no readers are refused before anything else, with
     * a body small enough that refusing costs nothing. Not 402: there is no
     * pass on sale to a hosting range that spoofs a browser, because whoever
     * runs it has already declined to say who they are.
     */
    if (denied.length && inCidrs(clientIp(request), denied)) {
      return new Response('Not available from this network.\n', {
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8', ...noStore },
      });
    }

    const path = new URL(request.url).pathname;
    if (path === o.path) return sell(request);
    /*
     * The verification badge: what this gateway sells, for a directory or a
     * buyer agent that would otherwise have to provoke a 402 to find out.
     * Only when selling, and only for a read; anything else is the site's.
     */
    if (path === VERIFY_PATH && o.verifyBadge && (request.method === 'GET' || request.method === 'HEAD')) {
      const badge = verificationBadge();
      if (badge) {
        const answer = verificationBadgeHandler(badge);
        return request.method === 'HEAD' ? new Response(null, { status: 200, headers: answer.headers }) : answer;
      }
    }
    if (path.startsWith(`${checkoutPath}`) && (path === checkoutPath || path.startsWith(`${checkoutPath}/`))) {
      const answer = await checkoutRoute(request, path);
      if (answer) return answer;
    }
    /*
     * A payment is settled wherever it arrives. Before 0.19 a proof was only
     * read on the branches that end in sell(), so a buyer who was offered a
     * 402 by something else -- a site's own throttle quoting offer(), the
     * mass-scrape gate, an open path -- signed it, retried the same URL, and
     * fell through as an ordinary caller: the proof was never settled, no pass
     * was minted, and the site answered 402 again. Someone trying to pay is
     * the best signal there is, so the proof wins over every rule below.
     *
     * Two exceptions. An app path is the site's own business (CoinPay's
     * checkout carries these headers for a different purpose). And a caller
     * already holding a live pass is never charged again for the same day:
     * the pass is honoured and the proof is ignored, so a client that keeps
     * attaching its proof after paying cannot pay twice.
     */
    if (hasProof(request) && !(o.appPaths && isAppPath(path, o.appPaths)) && !(await honours(passFrom(request)))) {
      return sell(request);
    }
    // The site's own crawler is not the swarm, and is neither charged nor counted.
    if (isTrusted(request)) return null;
    // The challenge stylesheet answers everyone: fetching it is the test.
    if (o.challenge?.cssPath && secret && path.startsWith(o.challenge.cssPath)) {
      return stylesheetResponse(request, { secret, cookie: o.challenge.cookie, ip: clientIp(request), cssPath: o.challenge.cssPath });
    }
    /*
     * Mass scraping. A swarm that rotates its address every page passes every
     * per-address test, the script challenge included (nichedb 2026-11-14:
     * ~6,000 item pages an hour to ~4,650 addresses, 3,934 of them reading one
     * page each, all solving the stylesheet + proof-of-work challenge). What
     * it cannot hide is the total. Past the site-wide rate, every anonymous
     * read is sold: x402, a day pass or a Power Key. Checked before `exempt`,
     * because every fleet `exempt` only tests that a session cookie exists,
     * and a swarm can send one. A site's VERIFIED credential (`authenticate`)
     * still reads, as do welcome crawlers and the sign-in and app paths.
     */
    // Cold direct loads first: a swarm that solves the challenge is past the mass gate.
    if (cold) {
      const answer = await coldGate(request, path);
      if (answer) return answer;
    }
    if (mass) {
      const answer = await massGate(request, path);
      if (answer) return answer;
    }
    if (o.chargeHosting) {
      const answer = await hostingGate(request, path);
      if (answer) return answer;
    }
    /*
     * `exempt` is awaited (0.18.3) so a site can verify a session against its
     * database. Until then every fleet site passed a bare "the session cookie's
     * name is in Cookie" test here, and `Cookie: site_session=x` let any
     * crawler, GPTBot included, read free. A cookie that is merely present
     * belongs in `sessionCookie`, which only spares a suspect browser string.
     */
    if (o.exempt && (await o.exempt(request))) return null;
    // Signing in, paying and running an account are never sold. See APP_PATHS.
    if (o.appPaths && isAppPath(path, o.appPaths)) return null;

    /*
     * A valid pass is checked before anything else that could refuse, because
     * a pass is the thing being sold: whoever holds one is neither charged as
     * a crawler nor metered against the free allowance. It used to be read
     * only after the crawler lists matched, which was fine while the lists
     * were the only reason to refuse and is not now that a quota exists.
     */
    const token = passFrom(request);
    if (await honours(token)) {
      emit({ type: 'pass_use', userAgent: request.headers.get('user-agent') ?? '' });
      return null;
    }

    /*
     * A site's own credential beats every list. An agent seller reading its
     * own listing with its API key is a customer whatever string it wears;
     * a credential the site refuses is answered 401, because "pay for a crawl
     * pass" is the wrong answer to "your key is wrong". The hook verifies:
     * exempting a request because a header is present would let every
     * scraper bolt on a fake one.
     */
    const verdict = await authenticated(request);
    if (verdict === true) return null;
    if (verdict === false) {
      return json({ error: 'Invalid credentials.', status: 401 }, 401, { 'www-authenticate': 'Bearer' });
    }

    if (isOpen(path)) return null;

    /*
     * A forged referrer (0.20). `Sec-Fetch-Site: none` is what a browser
     * sends for a navigation nobody on a page started: a typed address, a
     * bookmark, a new window. Browsers send no Referer on one. A residential
     * swarm of real Chrome (r4ck.dev and nichedb.dev 2026-11-30, a fresh
     * profile and a new address every request or two, no cookies) sends both,
     * the Referer naming this very site: about one request in five. Nothing
     * else about it can be told from a person, so this is the tell.
     *
     * It sits here, after `exempt`, the app paths, the pass, `authenticate`
     * and the open paths, so a caller holding anything this site recognises
     * is never judged by it. After `exempt` is safe even where a site's
     * `exempt` only tests that a cookie is present: the swarm sends no
     * cookies, and a signed-in person whose browser ever sent this
     * combination keeps reading. Welcome crawlers are skipped explicitly
     * (they send no fetch metadata anyway). `forgedReferrer: false` turns it off.
     */
    if (
      o.forgedReferrer &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      forgedReferrer(request, o.siteUrl) &&
      !isWelcome(request)
    ) {
      forgedReport?.count(path);
      return sell(request);
    }

    if (declaredPaid(request)) {
      if (o.botQuota && meters(o.botQuota, path)) {
        const identity = o.botQuota.identify ? o.botQuota.identify(request) : clientIp(request);
        const usage = await spend(o.botQuota, identity ? `bot:${identity}` : null);
        if (usage?.overLimit) return sell(request, { usage, quota: o.botQuota });
        emit({ type: 'free_use', userAgent: request.headers.get('user-agent') ?? '' });
        return null;
      }
      return sell(request);
    }
    /*
     * A request carrying the site's session cookie is not judged by its browser
     * string (a signed-in person on an old browser is still a person), but the
     * cookie is something any client can send, so it buys nothing more: a
     * declared crawler above was already charged, and the challenge and quotas
     * below still apply. A forged cookie gets exactly what a modern browser
     * string would, which is what the client could have written anyway.
     */
    if (!hasSessionCookie(request) && suspectBrowser(request)) {
      const quota = o.suspectAllowance;
      // With `paths`, only those pages get the allowance (a homepage, say);
      // everywhere else a suspect string pays on sight, as before 0.16.
      if (!quota || !allowanceCovers(quota, path)) return sell(request);
      const usage = await spend(quota, quota.identify ? quota.identify(request) : `suspect:${clientIp(request)}`);
      if (usage?.overLimit) return sell(request, { usage, quota });
    }

    /*
     * A search crawler that is who it says it is reads free and unmetered.
     * Googlebot walking a large site from a handful of addresses outruns any
     * per-address allowance, and answering it 402 is how a site leaves the
     * index. Name and address must agree, so copying the string buys nothing.
     */
    if (isWelcome(request)) return null;

    /*
     * Every caller on a challenged path proves it runs scripts, except the
     * welcome crawlers just above (search crawlers verified by address,
     * retrieval crawlers and AI chat fetchers). Exempting anything that merely
     * calls itself a bot would let the swarm walk in wearing "compatible;".
     * Only GET and HEAD, and only with a secret to sign the answer. A caller
     * that asked for HTML gets the one-line script; anything else gets the
     * JSON offer, since it was never going to run a script.
     */
    if (
      o.challenge &&
      secret &&
      meters(o.challenge, path) &&
      (!o.challenge.when || o.challenge.when(request, new URL(request.url))) &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      const ip = clientIp(request);
      if (ip && !(await passedChallenge(request, { secret, cookie: o.challenge.cookie, ip, work: o.challenge.work, css: Boolean(o.challenge.cssPath) }))) {
        if (!wantsHtml(request.headers.get('accept'))) {
          return json(
            receipt(1, {
              error: `${path} is read in a browser (it sets a cookie with one line of script) or with a pass. Read ${howUrl} for how.`,
            }),
            402,
            required(1),
          );
        }
        const token = await challengeToken(secret, ip);
        return html(challengePage({ token, cookie: o.challenge.cookie, buyUrl, work: o.challenge.work, cssPath: o.challenge.cssPath }), 402, required(1));
      }
    }

    /*
     * Everyone else gets the free allowance. Running out is answered with a
     * price rather than a 429: the caller has just shown it wants more than
     * the free tier and is still holding the request, which is the best moment
     * this site will ever get to sell it a pass.
     */
    if (o.freeQuota && meters(o.freeQuota, path)) {
      const key = o.freeQuota.identify ? o.freeQuota.identify(request) : clientIp(request);
      const usage = await spend(o.freeQuota, key);
      // Under the limit the request carries on untouched. `handle` answers with
      // a Response or nothing at all, and quietly growing that contract to
      // smuggle headers out would break every adapter that checks it for truth.
      // The allowance is advertised on the 402, which is where it is read.
      if (usage?.overLimit) return sell(request, { usage });
    }

    return null;
  }

  return {
    handle,
    sell,
    enabled,
    options: o,
    /**
     * The pass a request presents, and whether it is one this gateway minted
     * and still honours.
     *
     * Exposed because the pass has to be honoured by everything that could
     * refuse a request, not only by `handle`. An app-wide throttle that meters
     * every route has to skip whoever already paid, and recomputing the
     * signing-secret fallback (`secret || coinpay.apiKey`) on its side is
     * exactly the kind of duplicate rule that drifts and starts charging
     * paying crawlers twice.
     */
    passFrom,
    verifyPass: honours,
    /** The mass-scrape gate's counter: on, the current rate, since/until. Null when off. */
    massScrapeState: () => (mass ? { ...mass.state(), reported: massReport?.sent() ?? null } : null),
    /** The cold-direct gate's counter, and how many addresses it knows as readers. Null when off. */
    coldDirectState: () => (cold ? { ...cold.state(), known: coldKnown.size, reported: coldReport?.sent() ?? null } : null),
    /** Browsers from data centres sold a pass since start, and how many were reported. Null when off. */
    hostingState: () => (o.chargeHosting ? { ranges: o.chargeHosting.starts.length, refused: hostingRefused, reported: hostingReport?.sent() ?? null } : null),
    /** Whether a request is one of the site's own trusted crawlers (name and address both). */
    isTrusted,
    /** Post any counted bot hits now (tests, shutdown). */
    flushBotHits: () =>
      Promise.all([massReport?.flush() ?? null, forgedReport?.flush() ?? null, coldReport?.flush() ?? null, hostingReport?.flush() ?? null]).then((sent) =>
        sent.every((x) => x === null) ? null : sent.every((x) => Boolean(x ?? true)),
      ),
    /**
     * Whether a request is a charged crawler by this gateway's rules (the
     * lists, a spoofed or a stale browser string), and whether it is a welcome
     * search crawler whose address matches its name. Exposed so a throttle
     * that meters every route charges and spares exactly the same callers.
     */
    isPaid,
    isWelcome,
    /**
     * The x402 offer this gateway would make, and the full receipt body around
     * it, without answering a request.
     *
     * A site with its own refusal -- a tiered limiter whose 429 body says which
     * rung the caller is on and what the next one costs -- wants to keep that
     * body and add a machine-readable offer to it, so an x402 client can pay
     * on the spot instead of being told in prose to go and fetch /crawl. The
     * alternative is every such site rebuilding payTo, price, currency and
     * network from its own copy of the config, which is how two of them end up
     * quoting different numbers.
     */
    offer,
    receipt,
    /** The body of /.well-known/x402-verify, or null when the gateway is not selling. */
    verificationBadge,
    /** robots.txt with this gateway's lists and sales path. */
    robotsTxt: (extra = {}) =>
      robotsTxt({
        siteUrl: o.siteUrl,
        path: o.path,
        training: [...o.training, ...o.scrapers, ...o.aiIndex],
        retrieval: o.retrieval,
        ...extra,
      }),
    /** The sales page as HTML, for a site that mounts it on a route of its own. */
    page: () => {
      const ctx = pageCtx();
      if (cpCheckout && cpCheckout.known()) ctx.checkout = { action: checkoutPath, from: o.path, days: 1 };
      return o.page(ctx);
    },
    /** The PAYMENT-REQUIRED header value for `days`, for a site that answers its own 402. */
    paymentRequired: (days = 1, error) => required(days, error)['payment-required'] ?? null,
    /** The sale context (property, page, UA, address hash) a request would be recorded with. */
    saleContext,
    /** Whether the checkout button shows: CoinPay serves checkout sessions and a key is set. */
    checkoutAvailable: async () => Boolean(cpCheckout && (await cpCheckout.available())),
    /** A CoinPay webhook handler (Fetch Request -> Response) that mints a paid session's pass. */
    checkoutWebhook,
    /** Mint the pass for a paid checkout session, from a webhook body or a session id. */
    checkoutPaid,
    /** The pricing page (Fetch Request -> Response): HTML for a browser, JSON for `Accept: application/json`. */
    pricing,
    /** Whether an adapter's pricing fallback may answer this request in place of an app 404. */
    isPricingFallback,
  };
}

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Whether the caller would rather read a page than a JSON offer. */
/** A top-level page load: a navigation, or a request that asks for HTML. */
export const isPageLoad = (request) => {
  const dest = request.headers.get('sec-fetch-dest');
  if (dest) return dest === 'document';
  return wantsHtml(request.headers.get('accept'));
};

/**
 * A navigation nobody started from a page (`Sec-Fetch-Site: none`) that still
 * names this site as its referrer. Browsers never send a Referer on such a
 * navigation, so the header was written by hand. The site is `siteUrl`'s
 * origin, or the request's own Host.
 */
export const forgedReferrer = (request, siteUrl) => {
  if ((request.headers.get('sec-fetch-site') ?? '').trim().toLowerCase() !== 'none') return false;
  const referer = (request.headers.get('referer') ?? '').trim();
  if (!referer) return false;
  let ref;
  try {
    ref = new URL(referer);
  } catch {
    return false;
  }
  try {
    if (siteUrl && ref.origin === new URL(siteUrl).origin) return true;
  } catch {}
  let host = (request.headers.get('host') ?? '').trim().toLowerCase();
  if (!host) {
    try {
      host = new URL(request.url).host.toLowerCase();
    } catch {}
  }
  return Boolean(host) && ref.host.toLowerCase() === host;
};

/** An opaque referral code a buyer chose to send along (`x-referral-code`, or `?referral=`). */
export function referralCodeOf(request) {
  const v = request.headers.get('x-referral-code') ?? new URL(request.url).searchParams.get('referral') ?? '';
  return /^[A-Za-z0-9]{10,32}$/.test(v) ? v : null;
}

/** Whether a request carries an x402 payment proof, in either header a payer sends. */
export const hasProof = (request) =>
  Boolean((request.headers.get('payment-signature') ?? '').trim() || (request.headers.get('x-payment') ?? '').trim());

export const wantsHtml = (accept = '') => String(accept ?? '').toLowerCase().includes('text/html');

/** Fetch destinations a page load produces: the document itself and what it pulls in. */
const PAGE_DESTS = new Set(['document', 'iframe', 'frame', 'image', 'style', 'script', 'font', 'video', 'audio', 'track', 'manifest']);

/**
 * Whether a request asks the way a browser loading a page does: it wants HTML,
 * it is a navigation or a subresource by its fetch metadata, or it is a Next.js
 * client navigation (an RSC payload, sent with Accept: *\/*).
 */
export function asksLikeABrowser(request) {
  const h = request.headers;
  if (wantsHtml(h.get('accept'))) return true;
  if (PAGE_DESTS.has(String(h.get('sec-fetch-dest') ?? '').toLowerCase())) return true;
  return h.has('rsc') || h.has('next-router-state-tree') || h.has('x-nextjs-data');
}

/** The value a proof authorizes, in the token's smallest unit, or null. */
export function paidValueOf(payment) {
  // A Nano proof states its amount in raw; CoinPay then holds the block to the offer.
  const raw = payment?.payload?.authorization?.value ?? (payment?.network === 'nano' ? payment?.payload?.amount : undefined);
  if (raw === undefined || raw === null || raw === '') return null;
  try {
    const value = BigInt(raw);
    return value > 0n ? value : null;
  } catch {
    return null;
  }
}

/**
 * How many terms a paid value buys at `unit` per term: a whole number in
 * [1, maxDays], or 0 when it is not one. Integer arithmetic on the smallest
 * unit, so a price that is not a round number of cents still divides exactly.
 *
 * @param {bigint|null} value
 * @param {string|number|bigint} unit
 * @param {number} maxDays
 * @returns {number}
 */
export function daysPaid(value, unit, maxDays) {
  if (value === null) return 0;
  let per;
  try {
    per = BigInt(unit);
  } catch {
    return 0;
  }
  if (per <= 0n || value % per !== 0n) return 0;
  const days = value / per;
  if (days < 1n || days > BigInt(maxDays)) return 0;
  return Number(days);
}

/**
 * The Nano settings. A node URL is opt-in and comes with a claims store, or
 * not at all: reading blocks from a node without remembering which ones were
 * credited would sell the same block again and again.
 */
function normaliseNano(nano) {
  const payTo = nanoPayee(nano?.payTo);
  if (!payTo) return null;
  if (!nano.rpcUrl) return { payTo, rate: nano.rate };
  const rpcUrl = nodeUrl(nano.rpcUrl);
  if (!rpcUrl) throw new Error('nano.rpcUrl must be https, or http on localhost');
  if (typeof nano.claims?.claim !== 'function') {
    throw new Error('nano.rpcUrl needs nano.claims, a store that remembers credited blocks across restarts (fileClaims from @profullstack/x402-gateway/nano-claims-file)');
  }
  return { payTo, rate: nano.rate, rpcUrl, claims: nano.claims };
}

function normalise(options) {
  const siteUrl = String(options.siteUrl ?? '').replace(/\/+$/, '');
  if (!siteUrl) throw new Error('createGateway needs siteUrl');
  const priceCents = options.priceCents === undefined ? 100 : options.priceCents;
  if (!Number.isFinite(priceCents) || priceCents <= 0) {
    throw new Error('priceCents must be a positive finite number');
  }
  const userAgent = String(options.userAgent || defaultUserAgent(siteUrl));
  const training = options.training ?? TRAINING_AGENTS;
  const scrapers = options.scrapers ?? SCRAPER_AGENTS;
  const headless = options.headless ?? HEADLESS_AGENTS;
  const aiIndex = options.aiIndex ?? [];
  // Headless strings are judged by `suspectBrowser`, after an allowance, not here.
  const paid = [...training, ...scrapers, ...aiIndex];
  return {
    siteUrl,
    siteName: options.siteName || new URL(siteUrl).hostname,
    coinpay: {
      apiKey: options.coinpay?.apiKey ?? '',
      baseUrl: (options.coinpay?.baseUrl ?? 'https://coinpayportal.com').replace(/\/+$/, ''),
    },
    payTo: options.payTo ?? '',
    nano: normaliseNano(options.nano),
    priceCents,
    currency: options.currency ?? 'USD',
    passMinutes: Number.isFinite(options.passMinutes) && options.passMinutes > 0 ? options.passMinutes : 1440,
    maxDays: Number.isInteger(options.maxDays) && options.maxDays >= 1 ? options.maxDays : 30,
    header: String(options.header ?? 'x-crawl-pass').toLowerCase(),
    path: options.path ?? '/crawl',
    openPaths: options.openPaths ?? [],
    verifyBadge: options.verifyBadge !== false,
    pricingFallback: options.pricingFallback !== false,
    pricingPath: normalisePricingPath(options.pricingPath),
    denyCidrs: options.denyCidrs ?? [],
    chargeSpoofedBrowsers: Boolean(options.chargeSpoofedBrowsers),
    chargeStaleBrowsers: options.chargeStaleBrowsers !== false,
    challengeStaleBrowsers: options.challengeStaleBrowsers !== false,
    chargeImpostors: options.chargeImpostors !== false,
    exempt: options.exempt ?? null,
    sessionCookie: options.sessionCookie ?? null,
    authenticate: typeof options.authenticate === 'function' ? options.authenticate : null,
    suspectAllowance: options.suspectAllowance === false ? null : normaliseQuota(options.suspectAllowance ?? { requests: 20, windowSeconds: 3600 }),
    appPaths: options.appPaths === false ? null : [...APP_PATHS, ...(options.appPaths ?? [])],
    training,
    scrapers,
    headless,
    aiIndex,
    challenge:
      options.challenge && Array.isArray(options.challenge.paths) && options.challenge.paths.length
        ? {
            paths: options.challenge.paths,
            cookie: options.challenge.cookie ?? 'pf_js',
            work: challengeWork(options.challenge.work),
            cssPath: options.challenge.css ? (options.challenge.cssPath ?? '/__pf/c/') : null,
            when: typeof options.challenge.when === 'function' ? options.challenge.when : null,
          }
        : null,
    massScrape: normaliseMass(options.massScrape, siteUrl),
    forgedReferrer: options.forgedReferrer !== false,
    coldDirect: normaliseCold(options.coldDirect),
    chargeHosting: normaliseHosting(options.chargeHosting),
    trustedCrawlers: (Array.isArray(options.trustedCrawlers) ? options.trustedCrawlers : [])
      .filter((t) => t && typeof t.userAgent === 'string' && t.userAgent && Array.isArray(t.cidrs) && t.cidrs.length)
      .map((t) => ({ userAgent: t.userAgent.toLowerCase(), cidrs: compileCidrs(t.cidrs) })),
    welcome: options.welcome === false ? null : (options.welcome ?? WELCOME_CRAWLERS),
    verifiedRetrieval: options.verifiedRetrieval === false ? null : (options.verifiedRetrieval ?? VERIFIED_RETRIEVAL),
    retrieval: options.retrieval ?? RETRIEVAL_AGENTS,
    isPaidAgent: options.isPaidAgent ?? ((ua) => isTrainingAgent(ua, paid)),
    secret: options.secret ?? '',
    page: options.page ?? renderPage,
    contact: options.contact ?? '',
    onSale: options.onSale ?? null,
    onEvent: options.onEvent ?? null,
    property: typeof options.property === 'function' || typeof options.property === 'string' ? options.property : null,
    ipSalt: options.ipSalt ?? '',
    checkout: options.checkout === false ? null : { ...(options.checkout ?? {}) },
    passCookie: String(options.passCookie ?? 'crawl_pass'),
    renderNotice: options.renderNotice ?? renderNotice,
    renderPassPage: options.renderPassPage ?? renderPassPage,
    freeQuota: normaliseQuota(options.freeQuota),
    botQuota: normaliseBotQuota(options.botQuota),
    benefits: Array.isArray(options.benefits) ? options.benefits : null,
    powerKeys: options.powerKeys === false ? null : (options.powerKeys ?? PROFULLSTACK_KEYS),
    revokedKeys: options.revokedKeys ?? null,
    userAgent,
    fetch: withUserAgent(options.fetch ?? globalThis.fetch, userAgent),
  };
}

function normaliseBotQuota(input) {
  if (input === false) return null;
  const config = input === undefined ? null : typeof input === 'number' ? { requests: input } : input;
  if (!config) return null;
  return normaliseQuota({ ...config, store: config.store ?? defaultBotQuotaStore });
}

/** Where the pricing fallback answers: an absolute path with no trailing slash, `/pricing` unless it is one. */
function normalisePricingPath(input) {
  if (typeof input !== 'string' || !input.startsWith('/') || input.startsWith('//')) return '/pricing';
  return input.replace(/\/+$/, '') || '/pricing';
}

/** Off unless asked for. `true`: the bundled list; an array replaces it; `{ranges, extra}` replaces and/or adds. */
function normaliseHosting(input) {
  if (!input) return null;
  if (Array.isArray(input)) return compileRanges(input);
  const config = typeof input === 'object' ? input : {};
  const base = Array.isArray(config.ranges) ? config.ranges : HOSTING_RANGES;
  return compileRanges([...base, ...(Array.isArray(config.extra) ? config.extra : [])]);
}

/** Off unless asked for: `true` for the defaults, or an object. */
function normaliseCold(input) {
  if (!input) return null;
  const config = typeof input === 'object' ? input : {};
  const pos = (v, d) => (Number.isFinite(v) && v > 0 ? v : d);
  return {
    paths: Array.isArray(config.paths) && config.paths.length ? config.paths : null,
    requests: pos(config.requests, 20),
    windowSeconds: pos(config.windowSeconds, 300),
    holdSeconds: pos(config.holdSeconds, 1800),
    knownSeconds: pos(config.knownSeconds, 86400),
  };
}

function normaliseMass(input, siteUrl) {
  if (input === false) return null;
  const config = input && typeof input === 'object' ? input : {};
  const pos = (v, d) => (Number.isFinite(v) && v > 0 ? v : d);
  const per = config.perAddress === false ? null : (config.perAddress ?? { requests: 120, windowSeconds: 3600 });
  const report = config.report === false ? null : { site: new URL(siteUrl).hostname, ...(config.report ?? {}) };
  return {
    // No paths: every page load but the homepage. Paths: those, whatever is asked for.
    paths: Array.isArray(config.paths) && config.paths.length ? config.paths : null,
    requests: pos(config.requests, 60),
    windowSeconds: pos(config.windowSeconds, 60),
    holdSeconds: pos(config.holdSeconds, 1800),
    perAddress: per ? normaliseQuota({ ...per, store: per.store ?? memoryQuotaStore() }) : null,
    report,
    onChange: typeof config.onChange === 'function' ? config.onChange : null,
  };
}

/** Whether a suspect allowance covers this path. Like `meters`, except '/' alone is the homepage, not every path. */
function allowanceCovers(quota, path) {
  if (!quota.paths) return true;
  return quota.paths.some((p) => (p === '/' ? path === '/' : p.endsWith('/') ? path.startsWith(p) : path === p));
}

/** `true` means the default 16 bits; a number is clamped to 0-24 (24 is ~16M digests, too slow for a phone). */
function challengeWork(work) {
  if (work === true) return 16;
  return Number.isInteger(work) ? Math.max(0, Math.min(24, work)) : 0;
}

export { METHODS as X402_METHODS };

/** A hint predicate that throws is no hint. */
function safeTest(fn, request) {
  try {
    return fn(request) === true;
  } catch {
    return false;
  }
}
