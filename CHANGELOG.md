# Changelog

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
