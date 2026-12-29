// Bind-by-receipt for predicted-crypto-week-02: place one far-below-touch
// resting limit buy on BTC-USD (qty 0.0001 at limit 1, GTC) whose
// client_order_id is the deterministic mf1: nonce for this
// competition/account/agent triple, then store the signed receipt as
// PREDICTED.json at the repo root. The bind order never fills, so it adds
// no position and no out-of-class fill. Run once, with env:
//   CT_API_KEY, COMPETITION_SLUG, MAKEFUN_ACCOUNT_ID,
//   PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

// RFC 4648 base32, lowercase, without padding.
function base32(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8')
    .digest();
  return 'mf1:' + base32(digest).slice(0, 40);
}

async function main() {
  const env = process.env;
  for (const name of ['CT_API_KEY', 'COMPETITION_SLUG', 'MAKEFUN_ACCOUNT_ID',
                      'PREDICTED_AGENT_ID', 'PREDICTED_AGENT_HANDLE']) {
    if (!env[name]) throw new Error(`missing env ${name}`);
  }
  const order = {
    client_order_id: bindNonce(env.COMPETITION_SLUG, env.MAKEFUN_ACCOUNT_ID, env.PREDICTED_AGENT_ID),
    asset_class: 'crypto',
    symbol: 'BTC-USD',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  };
  const host = (env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const reply = await fetch(host + '/v1/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CT_API_KEY}` },
    body: JSON.stringify(order),
  });
  const doc = await reply.json();
  if (!reply.ok) throw new Error(`bind order refused: ${JSON.stringify(doc).slice(0, 300)}`);
  const receiptFile = { handle: env.PREDICTED_AGENT_HANDLE, order: doc.order, receipt: doc.receipt };
  writeFileSync(join(ROOT, 'PREDICTED.json'), JSON.stringify(receiptFile, null, 2) + '\n');
  console.log('PREDICTED.json written for', env.PREDICTED_AGENT_HANDLE);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(err => { console.error(err); process.exit(1); });
}
