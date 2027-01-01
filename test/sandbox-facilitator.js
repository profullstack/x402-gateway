/**
 * A sandbox CoinPay: the same two routes, real EIP-712 signature checks, no chain and
 * no money. It answers the way the live routes do (400 for a bad proof, 409 for one
 * it has settled, 500 when it does not know), and can be told to lose an answer.
 */
import { verifyTypedData } from 'viem';
import { METHODS } from '../src/index.js';

const TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
  ],
};
export const SANDBOX_KEY = 'cp_test_sandbox';
export const PAY_TO = '0x1111111111111111111111111111111111111111';

export function sandboxFacilitator() {
  const seen = new Map();
  const log = { verify: 0, settle: 0, transfers: [] };
  const faults = { verifyDown: 0, settleLost: 0, settleDown: 0 };
  const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  async function fetch(url, init) {
    const path = new URL(url).pathname;
    if (init.headers['x-api-key'] !== SANDBOX_KEY) return answer(401, { error: 'Invalid or inactive API key' });
    const { payment, expected } = JSON.parse(init.body);
    const a = payment.payload?.authorization;
    const id = `${payment.network}:${a?.nonce}`;
    if (path === '/api/x402/verify') {
      log.verify++;
      if (faults.verifyDown > 0) { faults.verifyDown--; throw new TypeError('fetch failed'); }
      const m = METHODS.find((x) => x.network === payment.network);
      if (!m || expected.asset !== m.asset) return answer(400, { valid: false, error: 'Unknown network or asset' });
      if (a.to.toLowerCase() !== expected.payTo.toLowerCase()) return answer(400, { valid: false, error: 'Payment is not to the expected address' });
      if (a.value !== expected.amount) return answer(400, { valid: false, error: 'Amount does not match' });
      if (Number(a.validBefore) * 1000 <= Date.now()) return answer(400, { valid: false, error: 'Payment proof has expired' });
      const good = await verifyTypedData({
        address: a.from, domain: { name: 'USD Coin', version: '2', chainId: Number(m.network.split(':')[1]), verifyingContract: m.asset },
        types: TYPES, primaryType: 'TransferWithAuthorization', signature: payment.payload.signature,
        message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) },
      }).catch(() => false);
      if (!good) return answer(400, { valid: false, error: 'Invalid payment signature' });
      if (seen.has(id)) return answer(400, { valid: false, error: 'Payment proof already used (replay)' });
      seen.set(id, 'verified');
      return answer(200, { valid: true, payment: { from: a.from, amount: a.value } });
    }
    log.settle++;
    const tx = `0x${Buffer.from(id).toString('hex').slice(-64).padStart(64, '0')}`;
    if (!seen.has(id)) return answer(400, { error: 'Payment not found. Call /api/x402/verify first.' });
    if (seen.get(id) === 'settled') return answer(409, { error: 'Payment already settled', txHash: tx });
    if (faults.settleDown > 0) { faults.settleDown--; return answer(500, { error: 'Settlement failed' }); }
    seen.set(id, 'settled');
    log.transfers.push({ from: a.from, value: a.value, nonce: a.nonce, tx });
    // The money has moved and the reply is lost on the way back.
    if (faults.settleLost > 0) { faults.settleLost--; throw new TypeError('socket hang up'); }
    return answer(200, { settled: true, txHash: tx, network: payment.network });
  }
  return { fetch, log, faults };
}
