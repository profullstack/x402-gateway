import { ExactEvmScheme } from '@x402/evm';
import { wrapFetchWithPaymentFromConfig } from '@x402/fetch';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

export const SITE = 'https://shop.test';
export const BOT = 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)';
export const standard = (fetch, key = generatePrivateKey()) =>
  wrapFetchWithPaymentFromConfig(fetch, { schemes: [{ network: 'eip155:8453', client: new ExactEvmScheme(privateKeyToAccount(key)) }] });

/** Signs the offer on a 402 the way the standard client does, and keeps the proof so a test can send it twice. */
export async function proofFor(fetch, url, init) {
  let header = null;
  const spy = (input, i) => {
    const r = new Request(input, i);
    header ??= r.headers.get('payment-signature');
    return header ? Promise.resolve(new Response('{}')) : fetch(r);
  };
  await standard(spy)(url, init);
  return header;
}

