import { createGateway } from './index.js';

/**
 * The gateway as Hono middleware.
 *
 *   import { x402Gateway } from '@profullstack/x402-gateway/hono';
 *   app.use('*', x402Gateway({ siteUrl, coinpay: { apiKey }, payTo }));
 *
 * Register it before the routes and after any outright user-agent block: a
 * crawler that is refused everywhere should not be sold anything. Takes either
 * options or a gateway already created with `createGateway`, so an app can
 * keep the gateway around for `robotsTxt()` and `page()`.
 *
 * A pricing page for every site (0.23). `/pricing` is where people and agents
 * look for a price, and an app that has no such route answers 404 there. So a
 * GET or HEAD for exactly `pricingPath` (default `/pricing`, with or without a
 * trailing slash) goes to the app first, and only when the app answers 404 is
 * that 404 replaced with `gateway.pricing()`. An app with a route of its own
 * there, whatever it answers (a page, a redirect, an error), is never touched.
 * Such a request does not pass through `handle`, so reading the price is not
 * charged and spends nothing from any allowance. `pricingFallback: false`
 * switches it off, and every request goes through `handle` as before 0.23.
 */
export function x402Gateway(gatewayOrOptions) {
  const gateway =
    gatewayOrOptions && typeof gatewayOrOptions.handle === 'function'
      ? gatewayOrOptions
      : createGateway(gatewayOrOptions);
  // A wrapper that only has `handle` (or a gateway from before 0.23) gets no fallback.
  const fallback = typeof gateway.isPricingFallback === 'function' && typeof gateway.pricing === 'function';
  return async (c, next) => {
    if (fallback && gateway.isPricingFallback(c.req.raw)) {
      await next();
      if (c.res?.status === 404) {
        let page = null;
        try {
          page = await gateway.pricing(c.req.raw);
        } catch {
          // The app's own 404 stands: a pricing page that cannot be built is not an error to serve.
        }
        if (page) {
          /*
           * Cleared first, so the page goes out as it is. Assigning over a
           * response Hono already holds copies that response's headers onto
           * the new one, and a 404's cookies or cache rules have no place on
           * a page that is the same for everyone.
           */
          c.res = undefined;
          c.res = page;
        }
      }
      return;
    }
    const answer = await gateway.handle(c.req.raw);
    if (answer) return answer;
    await next();
  };
}
