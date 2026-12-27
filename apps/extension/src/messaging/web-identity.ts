import { z } from 'zod';

// An opaque ID is useful for continuity only when it comes from the rendered
// active chat. A stored fingerprint is never a phone number or a send grant.
export const OpaquePeerSchema = z.string().regex(/^\d{1,32}@lid$/u);
const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/u);
export const WebIdentityHintSchema = z.strictObject({
  salt: z.uuid(),
  peerHash: fingerprintSchema,
});
export type WebIdentityHint = z.infer<typeof WebIdentityHintSchema>;

async function fingerprint(salt: string, purpose: string, value: string) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([salt, purpose, value]),
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

export const opaquePeerHash = (salt: string, peer: string) =>
  fingerprint(salt, 'peer', peer);
export const phoneHash = (salt: string, phone: string) =>
  fingerprint(salt, 'phone', phone);
