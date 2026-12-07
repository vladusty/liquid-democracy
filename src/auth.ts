import type { Env } from './types';
import { hex, nowIso, randomToken, unhex } from './utils';

const PIN_ITERATIONS = 210_000;

export function validatePin(pin: unknown): string {
  const value = String(pin ?? '').trim();
  if (!/^\d{4,8}$/.test(value)) throw new Error('PIN must contain 4 to 8 digits');
  return value;
}

async function derivePin(pin: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export async function makePinRecord(pinInput: unknown) {
  const pin = validatePin(pinInput);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const digest = await derivePin(pin, salt, PIN_ITERATIONS);
  return { pinSalt: hex(salt), pinHash: hex(digest), pinIterations: PIN_ITERATIONS };
}

export async function verifyPin(pinInput: unknown, saltHex: string | null, hashHex: string | null, iterations: number | null): Promise<boolean> {
  try {
    if (!saltHex || !hashHex) return false;
    const pin = validatePin(pinInput);
    const digest = await derivePin(pin, unhex(saltHex), iterations || PIN_ITERATIONS);
    const expected = unhex(hashHex);
    if (digest.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < digest.length; i++) diff |= digest[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}

export async function tokenDigest(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return hex(new Uint8Array(digest));
}

export async function issueDeviceToken(env: Env, userId: number): Promise<string> {
  const token = randomToken(32);
  const digest = await tokenDigest(token);
  const ts = nowIso();
  await env.DB.prepare(
    'INSERT INTO trusted_devices(user_id,token_hash,created_at,last_seen_at) VALUES(?,?,?,?)',
  ).bind(userId, digest, ts, ts).run();
  return token;
}

export async function requireUserAuth(request: Request, env: Env, userId: number): Promise<'TEST_BYPASS' | 'DEVICE'> {
  if (env.TEST_PIN_BYPASS === 'true' && request.headers.get('x-liquid-test-bypass') === '1') {
    return 'TEST_BYPASS';
  }
  const token = (request.headers.get('x-liquid-device-token') || '').trim();
  if (!token) throw new Error('PIN required on this device');
  const digest = await tokenDigest(token);
  const row = await env.DB.prepare(
    'SELECT id FROM trusted_devices WHERE user_id=? AND token_hash=?',
  ).bind(userId, digest).first<{ id: number }>();
  if (!row) throw new Error('This device is not trusted for that profile; enter the PIN again');
  await env.DB.prepare('UPDATE trusted_devices SET last_seen_at=? WHERE id=?').bind(nowIso(), row.id).run();
  return 'DEVICE';
}
