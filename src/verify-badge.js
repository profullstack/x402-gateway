/**
 * x402 endpoint verification badge: a well-known metadata endpoint that lets
 * an x402 directory, indexer or buyer agent confirm that a gateway is live,
 * what methods it accepts and where to buy, without probing for a 402.
 *
 * The gateway answers GET /.well-known/x402-verify itself (0.22) with:
 * - version: the x402 protocol version (2)
 * - methods: the payment methods the gateway accepts
 * - settleFlow / settleProvider: how settlement works (verify-then-settle, CoinPay)
 * - payee: the address that is paid, the same one every 402 offer names
 * - resource / price: the sales page and what one pass costs
 * - generatedAt: when this answer was built
 *
 * This is read-only metadata: no secrets, no keys, no payment logic. Everything
 * in it is already in the 402 offer the gateway hands any caller.
 */

/** Where the gateway answers the badge. */
export const VERIFY_PATH = '/.well-known/x402-verify';

/**
 * Build the verification badge response for a given x402 gateway configuration.
 *
 * @param {object} opts - Gateway configuration
 * @param {number} opts.x402Version - 1 or 2
 * @param {Array} opts.methods - The METHODS array from x402.js
 * @param {string} [opts.payee] - The payee address (optional, for transparency)
 * @param {string} [opts.resource] - The sales page a payment is made at
 * @param {{amount: string, currency: string, minutes: number}} [opts.price] - One pass
 * @returns {object} The badge metadata
 */
export function buildVerificationBadge({ x402Version = 2, methods = [], payee, resource, price } = {}) {
  return {
    spec: 'x402-verify-badge/v1',
    version: x402Version,
    methods: methods.map((m) => ({
      key: m.key,
      network: m.network,
      asset: m.asset,
      label: m.label,
    })),
    settleFlow: 'verify-then-settle',
    settleProvider: 'CoinPay',
    payee: payee || undefined,
    resource: resource || undefined,
    price: price || undefined,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * The Response for GET /.well-known/x402-verify.
 *
 * Returns the badge as JSON with appropriate cache headers. Indexers should
 * cache for 5 minutes; the badge is cheap to compute but there's no reason
 * to hit the gateway on every poll.
 *
 * @param {object} badge - The badge object from buildVerificationBadge
 * @returns {Response} JSON response with cache headers
 */
export function verificationBadgeHandler(badge) {
  return new Response(JSON.stringify(badge, null, 2), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'access-control-allow-origin': '*',
    },
  });
}
