import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// Формат: [версия 1][nonce 12][tag 16][шифротекст]
export function encrypt(key, plain, aad) {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(Buffer.from(aad));
  const data = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, c.getAuthTag(), data]);
}

export function decrypt(key, blob, aad) {
  if (blob[0] !== 1) throw new Error('Неизвестная версия шифрования');
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(1, 13));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(blob.subarray(13, 29));
  return Buffer.concat([d.update(blob.subarray(29)), d.final()]);
}
