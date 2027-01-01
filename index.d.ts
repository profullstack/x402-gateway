/** A Fetch-API request handler that answers, or returns null to let the request through. */
export type Handle = (request: Request) => Promise<Response | null>;

export interface GatewayEvent {
  type: 'challenge' | 'proof' | 'verified' | 'failed' | 'unavailable' | 'pending' | 'pass_use' | 'free_use' | 'recovered' | 'fulfilled' | 'refund_due';
  userAgent?: string;
  network?: string | null;
  /** The same for one caller all UTC day, so retries count once. Keyed: it does not identify anyone. */
  quoteId?: string | null;
  sku?: string;
  ref?: string | null;
  sale?: Sale;
  fulfillmentId?: string;
}

/** One paid order for a priced operation. */
export interface OperationOrder {
  key: string; id: string; tenant: string; sku: string; digest: string; network: string; asset: string | null; amount: string; priceCents: number;
  state: 'settling' | 'paid' | 'delivered' | 'refund_due'; attempts: number; lease: string; leaseUntil: number; result: string | null; txHash: string | null;
}
export interface OperationStore {
  claim(order: OperationOrder): Promise<{ order: OperationOrder; created: boolean }>;
  get(key: string): Promise<OperationOrder | null>;
  lease(key: string, lease: string, now: number, until: number): Promise<OperationOrder | null>;
  update(key: string, lease: string, patch: Partial<OperationOrder>): Promise<OperationOrder | null>;
  drop(key: string, lease: string): Promise<void>;
  schema?: string;
}
export interface PaidOperationOptions {
  siteUrl: string; tenant: string; sku: string; priceCents: number; payTo: string; store: OperationStore;
  coinpay: { apiKey?: string; baseUrl?: string };
  run: (request: Request, context: { orderId: string; attempt: number }) => unknown | Promise<unknown>;
  description?: string; unit?: string; leaseSeconds?: number; maxAttempts?: number; maxBodyBytes?: number; maxTimeoutSeconds?: number;
  fetch?: typeof fetch; now?: () => number;
  onSale?: (sale: Record<string, unknown>) => void | Promise<void>;
  onEvent?: (event: GatewayEvent) => void | Promise<void>;
}
/** One priced call, paid over x402, run once per payment. See src/operation.js. */
export function createPaidOperation(options: PaidOperationOptions): { handle(request: Request): Promise<Response>; offer(path: string): unknown; sku: string; priceCents: number };
export function memoryOperationStore(): OperationStore;
export function sqlOperationStore(query: (text: string, params: unknown[]) => Promise<any[]>, options?: { table?: string }): OperationStore & { schema: string };
export function settlementState(payment: unknown, coinpay: { apiKey: string; baseUrl: string; fetch?: typeof fetch }): Promise<{ state: 'settled' | 'pending' | 'no'; txHash: string | null; reason?: string }>;

export interface Sale {
  /** What was paid, in the token's smallest unit, and how many decimals that has. */
  atomicAmount?: string | null;
  decimals?: number | null;
  asset?: string | null;
  quoteId?: string | null;
  /** An opaque code the buyer sent in `x-referral-code` or `?referral=`. */
  referralCode?: string | null;
  payer: string | null;
  ref: string | null;
  token: string;
  expiresAt: string;
  userAgent: string;
  /** Per term (`passMinutes`). */
  priceCents: number;
  /** Terms this proof bought. */
  days: number;
  /** `priceCents * days`. */
  totalCents: number;
  currency: string;
  /** The site the sale is for (option `property`, default the siteUrl hostname). */
  property?: string;
  /** The page bought: the gated URL's path, or `?from=` on the sales page. */
  resourcePath?: string | null;
  /** Keyed hash of the buyer's address (never the address). */
  ipHash?: string | null;
  /** 'x402' for a proof, 'checkout' for a CoinPay hosted checkout. */
  source?: 'x402' | 'checkout';
  network?: string | null;
  txHash?: string | null;
  /** Checkout only. */
  email?: string | null;
  accountId?: string | null;
  checkoutSessionId?: string;
  /** What was sent to CoinPay with the sale. */
  metadata?: Record<string, unknown>;
}

export interface CheckoutOptions {
  /** Key for POST /api/checkout/sessions; defaults to `coinpay.apiKey`. */
  apiKey?: string;
  baseUrl?: string;
  /** The signed-in site user, recorded as `account_id`; the buyer's email otherwise. */
  account?: (request: Request) => string | null | undefined | Promise<string | null | undefined>;
  expiresInMinutes?: number;
}

export interface PageContext {
  siteName: string;
  siteUrl: string;
  buyUrl: string;
  /** Per day, e.g. "1.00 USD". */
  price: string;
  minutes: number;
  /** Days this page's offer quotes (`?days=`), 1 by default. */
  days: number;
  /** `price` times `days`. */
  total: string;
  maxDays: number;
  header: string;
  enabled: boolean;
  offer: Offer;
  training: string[];
  retrieval: string[];
  contact: string;
  /** Where a Power Key is bought and the header it goes in, or null when they are switched off. */
  powerKey?: { shop: string; header: string } | null;
  /** The "Buy a day pass" form, or null when CoinPay's hosted checkout is not available. */
  checkout?: { action: string; from: string; days: number } | null;
}

/**
 * One free allowance, as the pricing page states it. `requests: null` means
 * this kind of caller is not counted, `0` means nothing is free, and a number
 * is that many per `windowSeconds`.
 */
export interface PricingAllowance {
  requests: number | null;
  windowSeconds: number | null;
  /** What the count is kept against: the caller's address, or an identity the site supplied (`identify`). */
  per: 'address' | 'caller';
  /** Paths or prefixes the rule is limited to, or null for all of them. */
  paths: string[] | null;
}

/** The body of `gateway.pricing()` for `Accept: application/json` or `?format=json`. Keys are stable. */
export interface PricingDocument {
  site: { name: string; url: string };
  /** What is free, by kind of caller. An entry that is null is a rule this site does not have. */
  free: {
    /** Ordinary callers, people and programs: `freeQuota`, or a counter of the site's own handed to `pricing()`. With `paths`, only those are counted. */
    people: PricingAllowance;
    /** Page loads one address may make before it needs a pass (`massScrape.perAddress`). Without `paths` the homepage is not counted. */
    pageLoads: PricingAllowance | null;
    /** Crawlers the lists charge: `botQuota`. `requests: 0` means a pass from the first request; with `paths`, the allowance holds only there. `impostors`: a request wearing a welcome search crawler's name from outside its ranges is charged with them (`chargeImpostors`). */
    crawlers: PricingAllowance & { impostors: boolean };
    /** Browser strings that do not add up (`suspectAllowance`), and which kinds this site singles out. */
    suspectBrowsers: (PricingAllowance & { kinds: Array<'headless' | 'stale' | 'spoofed'> }) | null;
    /** Crawlers the site lets through uncounted, and which: `search` (`welcome`), `retrieval` (`verifiedRetrieval`, `retrieval`). Null when it welcomes none. */
    welcomeCrawlers: (PricingAllowance & { kinds: Array<'search' | 'retrieval'> }) | null;
    /** Paths where a browser runs the script challenge before reading and any other program needs a pass (`challenge`); `some` when the site's `when` picks the requests. Null without a challenge. */
    challenge: { paths: string[]; some: boolean } | null;
    /** Whether a page load with a forged referrer is sold a pass on its first request (`forgedReferrer`). */
    forgedReferrer: boolean;
    /** The site-wide bulk-scrape gates: `check` (`massScrape`: a browser check or a pass during a surge), `pass` (`coldDirect` alone: direct loads are sold a pass), or null. */
    surge: 'check' | 'pass' | null;
  };
  pass: {
    /** US dollars for one pass term. A term is `minutes` long: 1440, a day, unless the site set `passMinutes`. */
    usdPerDay: number;
    /** The most terms one purchase buys. */
    maxDays: number;
    /** How long one term lasts. */
    minutes: number;
    /** The same price as the sales page prints it, e.g. "1.00 USD". */
    price: string;
    /** Request header the pass is sent in. */
    header: string;
    /** The site's `benefits`, or an empty list. */
    unlocks: string[];
    /** Where an x402 client pays: the sales page. */
    buy: string;
  };
  /** How a pass is bought here: CoinPay's hosted checkout (and x402), x402 only, or null while payments are not switched on. */
  checkout: 'coinpay' | 'x402' | null;
  /** The sales page as HTML: the offer, the lists and every detail. */
  how: string;
}

/** An allowance the site counts itself, stated on the pricing page in place of `freeQuota`. */
export interface PricingContext {
  quota?: { requests: number; windowSeconds: number; paths?: string[] } | null;
}

export interface PricingPageContext {
  siteName: string;
  siteUrl: string;
  /** This page's own address. */
  pricingUrl: string;
  /** Where an x402 client pays (the sales page). */
  buyUrl: string;
  /** The sales page as HTML. */
  howUrl: string;
  /** One term, e.g. "1.00 USD". */
  price: string;
  minutes: number;
  maxDays?: number;
  /** What `maxDays` terms cost, e.g. "30.00 USD". */
  maxTotal?: string;
  header: string;
  enabled: boolean;
  free?: Partial<PricingDocument['free']>;
  benefits?: string[] | null;
  powerKey?: { shop: string; header: string } | null;
  /** The Buy form, or null when CoinPay's hosted checkout is not available. */
  checkout?: { action: string; from?: string; days?: number } | null;
  /** What the x402 offer is payable in, e.g. "USDC on Base". */
  methods?: string[];
}

export interface GatewayOptions {
  /** Canonical origin, no trailing slash. */
  siteUrl: string;
  /** Shown on the sales page; defaults to the hostname. */
  siteName?: string;
  /** A SCOPED CoinPay key (cp_live_… from the business's API Keys tab) with payments:create. */
  coinpay?: { apiKey?: string; baseUrl?: string };
  /** EVM address that receives the USDC. */
  payTo?: string;
  /**
   * Opt-in XNO on Nano: a `nano_` (or legacy `xrb_`) payee and the price of
   * 1 XNO in `currency`, as a number or a function read per offer. Without a
   * valid payee and a positive rate the offer is USDC only. CoinPay refuses
   * Nano proofs unless its NANO_RPC_URL is set.
   *
   * With `rpcUrl` (https, or http on localhost) and `claims`, Nano proofs are
   * read from that node instead: the send must commit to an order in its
   * representative (xno-binding v1), the proof carries that `orderId`, the
   * amount must be exact, and each block and order id is credited once.
   * `claims` must survive a restart: `fileClaims(path)` from
   * `@profullstack/x402-gateway/nano-claims-file`, or your own table.
   */
  nano?: { payTo: string; rate: number | (() => number); rpcUrl?: string; claims?: NanoClaims };
  /** Default 100 ($1). */
  priceCents?: number;
  currency?: string;
  /** What one price buys. Default 1440 (a day). */
  passMinutes?: number;
  /** The most terms one proof may buy at once (`?days=` and paid multiples are clamped to it). Default 30. */
  maxDays?: number;
  /** Request header the pass is presented in. Default 'x-crawl-pass'. */
  header?: string;
  /** The sales page. Default '/crawl'. */
  path?: string;
  /** Extra paths a refused crawler may still read. */
  openPaths?: string[];
  /** Answer GET /.well-known/x402-verify with the accepted methods, payee and price while selling. Default true. */
  verifyBadge?: boolean;
  /**
   * Let the Hono adapter answer GET and HEAD of `pricingPath` with `gateway.pricing()` when the app
   * itself answers 404 there. An app with its own route is never touched. Default true; `false`
   * restores the adapter as it was before 0.23.
   */
  pricingFallback?: boolean;
  /** The address the pricing fallback answers, with or without a trailing slash. Default '/pricing'. */
  pricingPath?: string;
  training?: string[];
  retrieval?: string[];
  /** Who is charged. Default: the training list, substring-matched on the user agent. */
  isPaidAgent?: (userAgent: string) => boolean;
  /** IPv4 CIDRs answered 403 before anything else (a VPS fleet's provider ranges). */
  denyCidrs?: string[];
  /** Charge a request that claims "Chrome/…" but lacks the Sec-Fetch-Mode header every Chromium sends. Default false. */
  chargeSpoofedBrowsers?: boolean;
  /** Charge a desktop browser string ~2 years behind its auto-updates (a scraper rotation pool), only on requests that do not ask like a browser (see asksLikeABrowser). Default true. */
  chargeStaleBrowsers?: boolean;
  /** Extra agents to charge and refuse in robots.txt, e.g. AI_INDEX_AGENTS. Default none: since 0.10 the AI indexers are welcome retrieval crawlers. */
  aiIndex?: string[];
  /** Retrieval crawlers believed only from their published addresses (OpenAI, Perplexity). Default VERIFIED_RETRIEVAL; false disables. */
  verifiedRetrieval?: WelcomeCrawler[] | false;
  /** Charge a request wearing a welcome search crawler's name from outside its published ranges. Default true. */
  chargeImpostors?: boolean;
  /** Require a one-line script (cookie + reload) on these paths before serving them. Off by default. */
  /** Only GETs to `paths` that `when` accepts (default: all of them), e.g. `(req, url) => url.search.length > 1` for faceted URLs. */
  challenge?: { paths: string[]; cookie?: string; /** Proof-of-work bits the script must solve; true = 16. Default 0 (cookie + reload only). */ work?: number | boolean; /** Link a per-address stylesheet whose fetch sets `<cookie>_css`; both cookies are then required. */ css?: boolean; /** Where that stylesheet is served. Default '/__pf/c/'. */ cssPath?: string; when?: (request: Request, url: URL) => boolean } | false;
  /** Mass-scrape gate, ON by default (`false` turns it off). Past `requests` anonymous page loads per `windowSeconds` site-wide (default 60/min), every anonymous page load is answered 402 with the x402 offer for `holdSeconds` (default 1800); one address past `perAddress` (default 120/hour) pays too. Runs before `exempt`. Refusals are reported to CrawlProof as `bot:swarm`. */
  /** 402 a page load with Sec-Fetch-Site: none and a Referer naming this site (0.20). Default true. */
  forgedReferrer?: boolean;
  /** Sell to page loads nobody started from a page (`Sec-Fetch-Site: none`) from addresses that never followed a link here, once they pass `requests` per `windowSeconds` site-wide (default 20 in 300 s). Off by default. */
  coldDirect?: boolean | { requests?: number; windowSeconds?: number; holdSeconds?: number; knownSeconds?: number; paths?: string[] };
  /** Sell a pass to a browser user agent from a cloud or hosting network (HOSTING_RANGES). `true`: the bundled list; an array replaces it; `{extra}` adds to it. Off by default. (0.25) */
  chargeHosting?: boolean | string[] | { ranges?: string[]; extra?: string[] };
  /** The site owner's own crawlers: user agent substring AND address range must both match; they read free and uncounted. (0.25) */
  trustedCrawlers?: Array<{ userAgent: string; cidrs: string[] }>;
  massScrape?: { paths?: string[]; requests?: number; windowSeconds?: number; holdSeconds?: number; perAddress?: { requests: number; windowSeconds?: number } | false; report?: { url?: string; token?: string; site?: string; bucket?: string; everySeconds?: number } | false; onChange?: (state: MassScrapeState) => void } | false;
  /** SEO resellers: charged, and refused in robots.txt. Default SCRAPER_AGENTS. */
  scrapers?: string[];
  /** Headless browsers that name themselves: charged. Default HEADLESS_AGENTS. */
  headless?: string[];
  /** Search crawlers never metered when their address matches their name. Default WELCOME_CRAWLERS; false disables. */
  welcome?: WelcomeCrawler[] | false;
  /** Requests never charged, e.g. ones carrying a signed-in cookie. */
  /** Never charged. Must VERIFY (signature or session lookup), may be async (0.18.3). Never a cookie-presence test: use `sessionCookie`. */
  exempt?: (request: Request) => boolean | Promise<boolean>;
  /** The site's session cookie name(s), or a sync predicate for an unverified signed-in signal (a token's shape). Presence is a hint only (0.18.3): such a request is not charged for a suspect browser string; declared crawlers, the challenge and quotas still apply. */
  sessionCookie?: SessionHint | SessionHint[];
  /** Verify the site's own credential: true never charged, false answered 401, null carries on. Since 0.16. */
  authenticate?: (request: Request) => boolean | null | undefined | Promise<boolean | null | undefined>;
  /** Pages per address a spoofed, stale or headless browser string reads before the 402 (default 20 an hour); false charges at once. Since 0.16. */
  suspectAllowance?: number | { requests: number; windowSeconds?: number; paths?: string[]; identify?: (request: Request) => string | null; store?: { hit: (key: string, windowSeconds: number) => unknown } } | false;
  /** @deprecated No effect since 0.15.3: a stale browser string asking for a page reads it outright. */
  challengeStaleBrowsers?: boolean;
  /** Extra sign-in, account and payment paths never charged, appended to APP_PATHS and matched by whole segment. `false` charges APP_PATHS like any page. */
  appPaths?: string[] | false;
  /** Pass signing secret. Defaults to the CoinPay key. */
  secret?: string;
  page?: (ctx: PageContext) => string;
  contact?: string;
  /** Awaited before the buyer's receipt is sent, and its errors are swallowed: a sale is recorded, and a recording failure never costs the buyer the pass. */
  onSale?: (sale: Sale) => void | Promise<void>;
  /**
   * Lifecycle reports: never awaited, and a throw is ignored. `challenge` (a 402 with
   * an offer), `proof`, `verified`, `failed`, `unavailable`, `pending`, `pass_use`,
   * `free_use` (inside `botQuota`), and `recovered` (a sale whose first settlement
   * answer was lost; `sale` is what onSale would have had, so dedupe on `sale.ref`).
   */
  onEvent?: (event: GatewayEvent) => void | Promise<void>;
  /** The site a sale is recorded for; defaults to the siteUrl hostname. A function reads it per request (e.g. from Host). */
  property?: string | ((request: Request) => string | null | undefined);
  /** Key for the recorded address hash; defaults to the pass secret. */
  ipSalt?: string;
  /** The human checkout (CoinPay hosted, any coin or PayPal). On by default; `false` hides it. */
  checkout?: CheckoutOptions | false;
  /** Cookie a pass is also read from. Default 'crawl_pass'. */
  passCookie?: string;
  /**
   * A free allowance for ordinary callers, after which the gateway answers 402
   * with the offer instead of letting the request through. A bare number means
   * that many requests per minute. A valid pass is never metered.
   */
  freeQuota?: number | FreeQuotaOptions;
  /** Free requests per minute for declared paid crawlers before a 402. Default: 100; uses an in-process store unless a shared store is supplied. `false` disables it. */
  botQuota?: number | FreeQuotaOptions | false;
  /** What a pass unlocks, listed on the sales page and in the 402 body. */
  benefits?: string[];
  /**
   * Power Keys honoured as a pass: kid -> base64url Ed25519 public key, as
   * @profullstack/keys ships them. Defaults to Profullstack's keys, so a key
   * bought at profullstack.com/shop opens this site with no configuration.
   * `false` switches it off.
   */
  powerKeys?: Record<string, string> | false;
  /** Power Key subjects no longer honoured (refunded, leaked). */
  revokedKeys?: Iterable<string>;
  /** User-Agent on every outbound call; defaults to `<host>[/<app version>] (+<siteUrl>) x402-gateway/<v>`. */
  userAgent?: string;
  fetch?: typeof fetch;
}

export interface QuotaHit {
  /** Requests in the current window, including this one. */
  count: number;
  /** Seconds until the window rolls over. */
  resetSeconds: number;
}

/** Somewhere to count requests. Supply one to share an allowance across a fleet. */
export interface QuotaStore {
  hit(key: string, windowSeconds: number): QuotaHit | Promise<QuotaHit>;
}

export interface FreeQuotaOptions {
  /** Free requests per window. */
  requests: number;
  /** Window length. Default 60. */
  windowSeconds?: number;
  /**
   * What to count against. Defaults to the caller's address, which a rotation
   * defeats; that is answered with price rather than detection, see the README.
   */
  identify?: (request: Request) => string | null;
  /** Default: an in-process counter, so each instance grants its own allowance. */
  store?: QuotaStore;
  /** Only meter these paths or prefixes. Default: everything the gate sees. */
  paths?: string[];
}

/** An in-process fixed-window counter. */
export function memoryQuotaStore(options?: {
  now?: () => number;
  sweepEvery?: number;
}): QuotaStore & { sweep(): void; readonly size: number };

export interface AcceptEntry {
  scheme: 'exact';
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  resource: string;
  description: string;
  mimeType: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string } | { decimals: number };
}

export interface Offer {
  x402Version: 2;
  accepts: AcceptEntry[];
}

export interface RobotsOptions {
  siteUrl?: string;
  disallow?: string[];
  allow?: string[];
  sitemap?: string;
  path?: string;
  refused?: string[];
  training?: string[];
  retrieval?: string[];
  comments?: string[];
}

/** What the caller spent against an allowance, as `spend()` reports it. */
export interface QuotaUsage {
  count: number;
  remaining: number;
  resetSeconds: number;
  overLimit: boolean;
}

/** The allowance a 402 should quote, when the caller kept the count itself. */
export interface SellContext {
  usage?: QuotaUsage | null;
  /** Defaults to the gateway's own `freeQuota`; set it when returning a botQuota offer. */
  quota?: { requests: number; windowSeconds: number } | null;
}

export interface Gateway {
  handle: Handle;
  sell: (request: Request, context?: SellContext) => Promise<Response>;
  enabled: boolean;
  options: Required<Omit<GatewayOptions, 'onSale' | 'fetch' | 'page' | 'isPaidAgent' | 'property' | 'checkout'>> & {
    property: GatewayOptions['property'] | null;
    checkout: CheckoutOptions | null;
    onSale: GatewayOptions['onSale'] | null;
    fetch: typeof fetch;
    page: (ctx: PageContext) => string;
    isPaidAgent: (userAgent: string) => boolean;
  };
  robotsTxt: (extra?: RobotsOptions) => string;
  page: () => string;
  /** The pass this request presents: a day pass from the gateway's header or a bearer token, or a Power Key. */
  passFrom: (request: Request) => string | null;
  /** Whether that token opens the site: a live day pass this gateway minted, or a valid, unrevoked Power Key. */
  verifyPass: (token: string | null) => Promise<boolean>;
  /** The cold-direct gate's counter. Null when `coldDirect` is off. */
  coldDirectState: () => (MassScrapeState & { known: number }) | null;
  /** Browsers from data centres sold a pass since start. Null when `chargeHosting` is off. */
  hostingState: () => { ranges: number; refused: number; reported: number | null } | null;
  /** Whether a request is one of the site's trusted crawlers (name and address). */
  isTrusted: (request: Request) => boolean;
  /** Whether the gateway's own rules charge this request (lists, spoofed or stale browser). */
  isPaid: (request: Request) => boolean;
  /** Whether this is a welcome search crawler whose address matches its name. */
  isWelcome: (request: Request) => boolean;
  /** The x402 offer this gateway would make, without answering a request. */
  offer: (days?: number) => Offer;
  /** The full 402 body around that offer: the offer plus the pass terms. */
  receipt: (days?: number, extra?: Record<string, unknown>) => Offer & Record<string, unknown>;
  /** The PAYMENT-REQUIRED header value (base64 JSON) for `days`, or null when payments are off. */
  paymentRequired: (days?: number, error?: string) => string | null;
  /** Who and where a request would be recorded as. */
  saleContext: (request: Request, source: 'x402' | 'checkout') => Promise<{ property: string; resource_path: string; user_agent: string; ip_hash: string | null; source: string }>;
  /** Whether the checkout button shows. */
  checkoutAvailable: () => Promise<boolean>;
  /** A webhook handler for CoinPay checkout events: re-reads the session from CoinPay and mints its pass. */
  checkoutWebhook: (request: Request) => Promise<Response>;
  /** Mint the pass for a paid session, from a webhook body or a session id. Null unless CoinPay says it is paid. */
  checkoutPaid: (
    bodyOrId: unknown,
    request?: Request,
  ) => Promise<{ token: string; expiresAt: string; days: number; email: string | null; accountId: string | null; ref: string } | null>;
  /** The body of /.well-known/x402-verify, or null when the gateway is not selling. */
  verificationBadge(): VerificationBadge | null;
  /**
   * The pricing page: what is free, what a pass costs and how to buy one. HTML for a browser, a
   * `PricingDocument` for `Accept: application/json` or `?format=json`. GET and HEAD; 405 otherwise.
   * Cached publicly for five minutes (JSON chosen by Accept alone is `private`, as it shares the page's
   * address); reads and sets no cookie and spends nothing from any allowance.
   */
  pricing: (request: Request, context?: PricingContext) => Promise<Response>;
  /** Whether an adapter's pricing fallback may answer this request in place of an app 404. */
  isPricingFallback: (request: Request) => boolean;
}

export function createGateway(options: GatewayOptions): Gateway;
/** Whether a request carries an x402 payment proof (PAYMENT-SIGNATURE or X-PAYMENT). */
export function hasProof(request: Request): boolean;
/** A navigation with Sec-Fetch-Site: none whose Referer names this site (siteUrl's origin or the request Host). */
export function forgedReferrer(request: Request, siteUrl: string): boolean;
export function wantsHtml(accept?: string | null): boolean;
/** Whether a request asks the way a browser loading a page does: Accept text/html, a page Sec-Fetch-Dest, or a Next.js RSC navigation. Stale browser strings asking this way are never charged for their age. */
export function asksLikeABrowser(request: Request): boolean;

export const TRAINING_AGENTS: string[];
export const SCRAPER_AGENTS: string[];
export const HEADLESS_AGENTS: string[];
/** Sign-in, account, payment and webhook paths the gateway never charges. */
export const APP_PATHS: readonly string[];
/** Whether `path` is one of `paths` (default APP_PATHS) or below it, by whole segment. */
export function isAppPath(path: string, paths?: readonly string[]): boolean;
export const AI_INDEX_AGENTS: string[];
export function challengeToken(secret: string, ip: string, day?: number): Promise<string>;
export function passedChallenge(request: Request, options: { secret: string; cookie: string; ip: string; work?: number; css?: boolean; now?: number }): Promise<boolean>;
export function challengePage(options: { token: string; cookie: string; buyUrl: string; work?: number; cssPath?: string | null }): string;
export function stylesheetToken(secret: string, ip: string, day?: number): Promise<string>;
export function stylesheetResponse(request: Request, options: { secret: string; cookie: string; ip: string | null; cssPath: string; now?: number }): Promise<Response>;
export function solves(seed: string, nonce: string | undefined, work: number): Promise<boolean>;
export function leadingZeros(bytes: Uint8Array, bits: number): boolean;
export function cookieValue(request: Request, name: string): string | null;
export interface WelcomeCrawler {
  token: string;
  cidrs: string[];
}
export const WELCOME_CRAWLERS: WelcomeCrawler[];
export const VERIFIED_RETRIEVAL: WelcomeCrawler[];
/** The welcome crawler a request claims to be from outside its published ranges, or null. */
export function impostorCrawler(request: Request, list: WelcomeCrawler[]): string | null;
export const RETRIEVAL_AGENTS: string[];
export function isTrainingAgent(userAgent?: string | null, agents?: string[]): boolean;

export function robotsTxt(options: RobotsOptions & { siteUrl: string }): string;

export interface VerificationBadge {
  spec: 'x402-verify-badge/v1';
  version: number;
  methods: Array<{ key: string; network: string; asset: string; label: string }>;
  settleFlow: 'verify-then-settle';
  settleProvider: 'CoinPay';
  payee?: string;
  resource?: string;
  price?: { amount: string; currency: string; minutes: number };
  generatedAt: string;
}
export const VERIFY_PATH: '/.well-known/x402-verify';
export function buildVerificationBadge(args?: { x402Version?: number; methods?: Array<{ key: string; network: string; asset: string; label: string }>; payee?: string; resource?: string; price?: { amount: string; currency: string; minutes: number } }): VerificationBadge;
export function verificationBadgeHandler(badge: VerificationBadge): Response;

/** ./edge (also re-exported from the root) */
export interface Cidr { base: number; mask: number; text: string }
export function parseCidr(cidr: string): Cidr | null;
export function compileCidrs(list?: string[]): Cidr[];
export function inCidrs(ip: string, compiled: Cidr[]): boolean;
export interface CompiledRanges { starts: Uint32Array; ends: Uint32Array }
export function compileRanges(list?: string[]): CompiledRanges;
export function inRanges(ip: string, compiled: CompiledRanges): boolean;
export const HOSTING_FETCHED: string;
export const HOSTING_NETWORKS: Record<string, string>;
export const HOSTING_RANGES: string[];
export function clientIp(request: Request): string;
export function isSpoofedBrowser(request: Request): boolean;
export function isStaleBrowser(userAgent: string, now?: number, maxMajorsBehind?: number): boolean;
export function currentMajor(browser: 'chrome' | 'firefox', now?: number): number;
export function welcomeCrawler(request: Request, list: WelcomeCrawler[] | null | undefined): string | null;
export function renderPage(ctx: PageContext): string;

export function mintPass(args: { secret: string; ref: string | null; expiresAt: number; now?: number }): Promise<{ token: string; expiresAt: number; ref: string | null }>;
export function readPass(token: string, args: { secret: string; now?: number }): Promise<{ exp: number; iat: number | null; ref: string | null } | null>;

export const METHODS: Array<{ key: string; network: string; asset: string; label: string }>;
export const X402_METHODS: typeof METHODS;
export function buildOffer(args: { payTo: string; priceCents: number; resource: string; description?: string; maxTimeoutSeconds?: number; methods?: typeof METHODS; nano?: { payTo: string; amount: string; binding?: boolean } | null }): Offer;
/** A Nano payee in canonical `nano_` form, or null (bad format or checksum). */
export function nanoPayee(address: unknown): string | null;
/** A checksum-valid Nano account in canonical `nano_` form, or null. */
export function canonicalAccount(address: unknown): string | null;
/** Where credited Nano blocks are remembered; both the hash and the order id are held once. */
export interface NanoClaims {
  claim(hash: string, orderId: string, at: number): { status: 'new' | 'same' | 'taken'; at?: number } | Promise<{ status: 'new' | 'same' | 'taken'; at?: number }>;
}
/** Claims in memory: a restart forgets them. For tests only. */
export function memoryClaims(): NanoClaims;
/** Claims appended and fsynced to `path`, read back on start (./nano-claims-file). */
export function fileClaims(path: string): NanoClaims & { readonly size: number };
/** A fresh random order id (16 bytes, base64url). */
export function newOrderId(): string;
/** The representative a payer sets on its send to bind it to an order (xno-binding v1). */
export function orderRepresentative(args: { orderId: string; payTo: string; amount: string }): Promise<string>;
/** Read a Nano proof's block from a node and claim it. */
export function settleNano(
  payment: Record<string, any>,
  expected: { amount: string; payTo: string },
  options: { rpcUrl: string; claims: NanoClaims; fetch?: typeof fetch; now?: () => number },
): Promise<{ ok: true; payer: string | null; ref: string; txHash: string; network: 'nano' } | { ok: false; reason: string; replay: boolean; claimedAt?: number }>;
/** A price in raw XNO (10^30 per XNO), rounded up, at `rate` per XNO; null if either is not positive. */
export function xnoRaw(priceCents: number, rate: number): string | null;
export function decodePayment(header: string | null | undefined): Record<string, unknown> | null;
export function decodeHeader(header: string | null | undefined): Record<string, unknown> | null;
export function encodeHeader(value: unknown): string;
export function paymentRequiredHeader(offer: Offer, args?: { url?: string; description?: string; error?: string }): string;
export function paymentResponseHeader(args: { transaction?: string | null; network?: string | null; payer?: string | null }): string;
export function renderNotice(ctx: { siteName: string; siteUrl: string; buyUrl: string; title: string; body: string }): string;
export function renderPassPage(ctx: { siteName: string; siteUrl: string; buyUrl: string; token: string; expiresAt: string; days: number; header: string; cookie: string; email?: string | null }): string;
export function renderPricingPage(ctx: PricingPageContext): string;
export function sessionIdFromWebhook(body: unknown): string | null;
export function expectedFor(payment: unknown, offer: Offer): { amount: string; resource: string; payTo: string; asset?: string } | null;
/** The value a proof authorizes, in the token's smallest unit, or null. */
export function paidValueOf(payment: unknown): bigint | null;
/** How many terms `value` buys at `unit` per term: a whole number in [1, maxDays], or 0. */
export function daysPaid(value: bigint | null, unit: string | number | bigint, maxDays: number): number;
export function verifyAndSettle(
  payment: unknown,
  expected: { amount: string; resource: string; payTo: string; asset?: string },
  coinpay: { apiKey: string; baseUrl: string; fetch?: typeof fetch; metadata?: Record<string, unknown> | null },
): Promise<{ ok: true; payer: string | null; ref: string | null; txHash: string | null; network: string | null } | { ok: false; reason: string; replay: boolean }>;

/** ./hono */
export function x402Gateway(gatewayOrOptions: Gateway | GatewayOptions): (c: { req: { raw: Request }; res?: Response }, next: () => Promise<void>) => Promise<Response | undefined>;

/** ./next */
export function x402Proxy(gatewayOrOptions: Gateway | GatewayOptions): (request: Request) => Promise<Response | undefined>;
export function robotsRoute(gateway: Gateway, extra?: RobotsOptions): () => Response;
/** A Route Handler for `app/pricing/route.ts`: `export const GET = pricingRoute(gateway)`. */
export function pricingRoute(gateway: Gateway, context?: PricingContext): (request: Request) => Promise<Response>;

export interface MassScrapeState { on: boolean; count: number; threshold: number; windowSeconds: number; since: string | null; until: string | null; peak: number; reported?: number | null }

export type SessionHint = string | RegExp | ((request: Request) => boolean);
