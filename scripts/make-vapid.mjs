// Generates a VAPID key pair for Web Push. Store the printed JSON as a Worker secret:
//   node scripts/make-vapid.mjs | npx wrangler secret put VAPID_PRIVATE_JWK
const { privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', privateKey);
process.stdout.write(JSON.stringify({ kty, crv, x, y, d }));
