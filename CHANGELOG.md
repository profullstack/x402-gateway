# Changelog

## 0.24.0 (2027-01-01)

- **A payment nobody can confirm is never quoted again.** When CoinPay did not answer a settle, the exception reached the site and the buyer got an error page; when it answered 500, the gateway replied with a fresh 402 offer. Either way the transfer may already have been broadcast, and a client that reads an offer pays it. Both now answer `503` with `status: "settlement_pending"`, a `reference`, `Retry-After` and no `PAYMENT-REQUIRED`. Sending the same proof again returns the pass if the money moved. Once the signed authorization has expired the transfer can no longer happen, and the offer comes back. An outage while verifying (no money moved) is `503` `payment_not_checked`. **Changed:** a 5xx from settle used to be a 402. Definite refusals (4xx) are still a 402 with the offer.
- **`onEvent`**: lifecycle reports beside `onSale`. `challenge`, `proof`, `verified`, `failed`, `unavailable`, `pending`, `pass_use`, `free_use` and `recovered`. Never awaited, and a throw is ignored. `onSale` is unchanged and still fires once, before the receipt. A sale recovered after a lost answer comes as `recovered` with the whole `sale`, because nobody called `onSale` for it: dedupe on `sale.ref`.
- `onSale` also gets `asset`, `atomicAmount`, `decimals`, `quoteId` and `referralCode` (from `x-referral-code` or `?referral=`).
- **`createPaidOperation`**: one priced call (a report, an export, a job) instead of a day pass. One order per proof, bound to the tenant, operation, request digest and price. Concurrent retries settle once and run once; a failed run is retried free under the same order id and then becomes `refund_due`. Bring a store: `sqlOperationStore(query)` for Postgres, `memoryOperationStore()` for tests.
- Tested with the standard `@x402/fetch` client and `@profullstack/x402-client`, with real EIP-712 signatures, against a sandbox facilitator. No live payment was made.

## 0.23.0 (2026-12-29)

- **A pricing page for every site.** Most sites that mount this gateway answered 404 at `/pricing`, which is where people and AI agents look for a price. `gateway.pricing(request)` now answers it: what is free (the allowance for ordinary callers, the page loads one address may make, what declared crawlers and suspect browser strings get, which crawlers are let through uncounted, where a browser check comes first, and what a bulk scrape changes), what a pass costs and the most one purchase buys, what a pass unlocks, and how to buy one. Every number is read from the gateway's resolved options, the ones `handle` enforces. A browser gets an HTML page in the style of the sales page, titled "Pricing · <siteName>"; `Accept: application/json` or `?format=json` gets the same facts as JSON with stable keys (`site`, `free`, `pass`, `checkout`, `how`). The Buy button is the sales page's own form posted to the same checkout route, shown under the same rule, and when it cannot show the page gives the x402 steps instead. GET and HEAD only (405 otherwise), `Cache-Control: public, max-age=300` (`private` for JSON chosen by Accept alone, which shares the page's address), no cookie read or set, nothing spent from any allowance.
- **Hono: an app 404 at `/pricing` becomes the pricing page** (`pricingFallback`, on by default). A GET or HEAD for exactly `/pricing` or `/pricing/` goes to the app first, and only a 404 from the app is replaced. An app with its own `/pricing` (any other status, redirects included) is never touched. These requests no longer pass through the gateway's gate, so the gateway neither charges nor counts them, and that holds for an app's own `/pricing` too; `denyCidrs` and a payment proof are still honoured first, and middleware registered after the gateway still runs. `pricingPath` moves the address. `pricingFallback: false` restores the adapter exactly as it was.
- **Next: `pricingRoute(gateway)`** from `@profullstack/x402-gateway/next` mounts the page in one line (`export const GET = pricingRoute(gateway)` in `app/pricing/route.ts`). There is no automatic fallback in a Next proxy, which cannot see an app 404; add `'/pricing'` to `openPaths` so the proxy does not gate it.
- The page states the gateway's own limits and says so. `gateway.pricing(request, { quota })` states an allowance the site counts itself (an app-wide throttle) in place of `freeQuota`. `gateway.isPricingFallback(request)`, `renderPricingPage` and the types `PricingDocument`, `PricingAllowance`, `PricingContext` and `PricingPageContext` are exported. `handle`, the sales page, checkout, pass minting, verification and settlement are unchanged.

## 0.22.0 (2026-12-17)

- **The gateway answers `GET /.well-known/x402-verify`.** #23 added `src/verify-badge.js` for issue #19 (an x402 directory asking how to index a gateway's endpoints), but nothing imported it: the file was in the package and the endpoint was not on any site. While the gateway is selling it now answers the path itself, for every caller, with the methods it really offers (XNO only when `nano` is set), the payee, the sales page and the price of one pass. It is the same information as a 402 offer, so a directory or a buyer agent can read it without provoking one. CORS-open, cached five minutes, GET and HEAD only. A gateway with no key or `payTo` does not answer it, and `verifyBadge: false` leaves the path to the site.
- `gateway.verificationBadge()` returns the object (null when not selling). `buildVerificationBadge`, `verificationBadgeHandler` and `VERIFY_PATH` are exported, with types; the badge gains `resource` and `price`.

## 0.21.0 (2026-12-17)

- **A slow swarm that solves the challenge is sold, not served** (`coldDirect`, off by default). pit.world 2026-12-17: one Chrome profile on a new proxy address for every listing page, about 750 pages an hour. That is a fifth of the default `massScrape` rate, so it never tripped a surge by itself, and while a surge was on each address solved the challenge (two requests, the second with the cookie) and read free. Every one of its loads was a navigation nobody started from a page: `Sec-Fetch-Site: none`, no Referer, straight to a deep page, from an address that had never followed a link on the site. With `coldDirect: true` those loads are counted over every address, and past 20 in 300 seconds each one is answered with the 402 offer, a challenge proof notwithstanding, until the rate has stayed under for 30 minutes. The homepage, arrivals by a link from a search engine or another site, navigation inside the site, passes, Power Keys, `authenticate`, app paths, open paths and welcome crawlers are untouched, and an address that followed a link inside the site in the last day is never judged. Options: `requests`, `windowSeconds`, `holdSeconds`, `knownSeconds`, `paths`. Refusals are counted to CrawlProof as `bot:swarm` when `massScrape` reports.
- `gateway.coldDirectState()` returns the counter (`on`, `count`, `threshold`, `since`, `until`, `peak`, `known`, `reported`), or null when off.

## 0.20.0 (2026-11-30)

- **A forged referrer is sold, not served.** A page load with `Sec-Fetch-Site: none` (a typed address, a bookmark, a new window) that still carries a `Referer` naming this site (`siteUrl`'s origin, or the request's own Host) is answered with the 402 offer. Browsers never send a Referer on such a navigation; a residential swarm of real Chrome on r4ck.dev and nichedb.dev (2026-11-30, fresh profile and new address every request or two, no cookies) does, on about one request in five. Passes, Power Keys, `exempt`, `authenticate`, app paths, open paths and welcome crawlers are never judged by it, and only GET and HEAD are. On by default; `forgedReferrer: false` turns it off. When `massScrape` reports to CrawlProof, these refusals are posted too, in the bucket `bot:forged_referer`.
- `forgedReferrer(request, siteUrl)` is exported.

## 0.19.0 (2026-11-30)

- **A payment is settled wherever it arrives.** A request carrying `PAYMENT-SIGNATURE` or `X-PAYMENT` now goes straight to the sale, ahead of the exempt, open-path, welcome and allowance rules. Before this, a proof was only read on the branches that end in a 402 from the gateway itself, so a buyer offered a 402 by anything else (a site's own throttle quoting `offer()`, which rssamplifier does, or the mass-scrape gate) signed it, retried the same URL and fell through as an ordinary caller: never settled, no pass, 402 again. Two exceptions: `appPaths` stay the site's own business, and a caller that already presents a live pass is honoured and never charged again, so a client that keeps attaching its proof after paying cannot pay twice.
- `hasProof(request)` is exported.

## 0.18.5 (2026-11-25)

- **A mass-scrape surge no longer refuses people.** A browser that passed the challenge today reads during a surge and is not counted toward it; one that has not gets the challenge page (about a second, once a day per address) instead of the paywall. JSON clients still get the x402 offer, an address past `perAddress` still pays, and without a secret a surge sells to everyone as before. Uses the site's own `challenge` settings when it has them, else a script with 16 bits of proof of work. Seen on saasrow 2026-11-25: every visitor, in every browser, was asked to pay while the site was busy.

## 0.18.4 (2026-11-22)

Sitemaps are always readable. `/sitemap.xml`, `/sitemap-<part>.xml`, `/sitemap_index.xml` (and `.xml.gz`)
and anything under `/sitemaps/` join `robots.txt` in the open paths, so a refused crawler that
follows the `Sitemap:` line in robots.txt reads the sitemap instead of a 402.

## 0.18.3 (2026-11-22)

**Security.** A session cookie that is merely present no longer has to be an exemption.

Every Profullstack site passed `exempt: (r) => cookie.includes('<site>_session=')`. Any client can
send that header, so `Cookie: <site>_session=x` let GPTBot and every other declared crawler read
free, past the challenge and the free allowance.

- New option `sessionCookie` (string, RegExp, a synchronous `(request) => boolean` predicate, or an
  array of these): the site's session cookie name, or any unverified signed-in signal (a token's
  shape). Its presence is a hint, not a pass. Such a request is not charged for a suspect (stale or
  spoofed) browser string, so a signed-in person on an old browser still reads. Declared crawlers
  and impostors are still charged, and the challenge, `denyCidrs`, `massScrape` and the quotas all
  still apply. A forged cookie buys exactly what a modern browser string would.
- `exempt` is now awaited, so a site can verify a session (a signature or a database lookup).
  It must verify. Move any cookie-presence `exempt` to `sessionCookie`.
