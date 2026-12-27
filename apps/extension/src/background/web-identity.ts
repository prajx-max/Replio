import { z } from 'zod';
import { CampaignPhoneSchema } from '@assistant/contracts';
import {
  OpaquePeerSchema,
  opaquePeerHash,
  phoneHash,
  type WebIdentityHint,
} from '../messaging/web-identity.js';
import type { StorageArea } from '../storage/settings-repository.js';

const retentionMs = 24 * 60 * 60 * 1000;
const capacity = 512;
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const expiration = z.number().int().positive();
const schema = z.strictObject({
  tab: z.number().int().nonnegative(),
  salt: z.uuid(),
  identities: z
    .record(hash, z.strictObject({ peerHash: hash, expires: expiration }))
    .refine((entries) => Object.keys(entries).length <= capacity),
  conflicts: z
    .record(hash, expiration)
    .refine((entries) => Object.keys(entries).length <= capacity),
});
type Memory = z.infer<typeof schema>;

const empty = (tab: number): Memory => ({
  tab,
  salt: crypto.randomUUID(),
  identities: {},
  conflicts: {},
});

function trim<T>(entries: Record<string, T>, expires: (entry: T) => number) {
  const oldest = Object.keys(entries).sort(
    (a, b) => expires(entries[a]!) - expires(entries[b]!),
  );
  while (oldest.length > capacity) delete entries[oldest.shift()!];
}

// If a storage write is refused, never fall back to an older session record
// in this worker. A reset is also attempted for future worker instances.
const disabled = new WeakMap<StorageArea, Set<string>>();

/** Hints live only in the same browser session, business and WhatsApp tab.
 * The caller must independently verify the phone before learning any pair. */
export class WebIdentityMemory {
  private constructor(
    private readonly area: StorageArea,
    private readonly key: string,
    private readonly tab: number,
  ) {}

  static open(area: StorageArea, profileId: string, tab: number) {
    return new WebIdentityMemory(
      area,
      'replio.webIdentity.v1.' + profileId,
      tab,
    );
  }

  private async disable() {
    const keys = disabled.get(this.area) ?? new Set<string>();
    keys.add(this.key);
    disabled.set(this.area, keys);
    try {
      await this.area.set({ [this.key]: empty(this.tab) });
    } catch {
      // The current worker will continue to deny every hint.
    }
  }

  private async persist(state: Memory) {
    try {
      await this.area.set({ [this.key]: schema.parse(state) });
    } catch (error) {
      await this.disable();
      throw error;
    }
  }

  // undefined means no record (or invalid data) and null means unavailable.
  // Reading a nonexistent record never creates session storage.
  private async read(): Promise<Memory | undefined | null> {
    if (disabled.get(this.area)?.has(this.key)) return null;
    let stored: unknown;
    try {
      stored = (await this.area.get(this.key))[this.key];
    } catch {
      return null;
    }
    const parsed = schema.safeParse(stored);
    if (!parsed.success) return undefined;
    const state = parsed.data;
    if (state.tab !== this.tab) {
      await this.persist(empty(this.tab));
      return undefined;
    }

    const now = Date.now();
    const expired = (time: number) => time <= now || time > now + retentionMs;
    let changed = false;
    for (const [peer, expires] of Object.entries(state.conflicts)) {
      if (!expired(expires)) continue;
      delete state.conflicts[peer];
      changed = true;
    }
    const peers = new Set<string>();
    for (const [recipient, entry] of Object.entries(state.identities)) {
      if (
        expired(entry.expires) ||
        state.conflicts[entry.peerHash] !== undefined
      ) {
        delete state.identities[recipient];
        changed = true;
        continue;
      }
      // Two phone fingerprints must never authorize the same opaque peer.
      if (peers.has(entry.peerHash)) {
        await this.persist(empty(this.tab));
        return undefined;
      }
      peers.add(entry.peerHash);
    }
    if (changed) await this.persist(state);
    return state;
  }

  async hint(phone: string): Promise<WebIdentityHint | undefined> {
    if (!CampaignPhoneSchema.safeParse(phone).success) return;
    try {
      const state = await this.read();
      if (!state) return;
      const entry = state.identities[await phoneHash(state.salt, phone)];
      if (!entry || entry.expires <= Date.now()) return;
      return { salt: state.salt, peerHash: entry.peerHash };
    } catch {
      return;
    }
  }

  // Direct verification can disprove old hints even when a later pause,
  // draft check or unsuccessful send prevents learning a positive pair.
  observe(phone: string, peer: string): Promise<void> {
    return this.record(phone, peer, false);
  }

  // Only a confirmed outgoing message with direct phone proof may create
  // or renew a positive mapping.
  learn(phone: string, peer: string): Promise<void> {
    return this.record(phone, peer, true);
  }

  private async record(
    phone: string,
    peer: string,
    confirmed: boolean,
  ): Promise<void> {
    if (
      !CampaignPhoneSchema.safeParse(phone).success ||
      !OpaquePeerSchema.safeParse(peer).success
    )
      return;
    const state = await this.read();
    if (state === null) {
      // Direct evidence could contradict an older inaccessible record.
      await this.disable();
      throw new Error('Verified contact memory unavailable');
    }
    if (!state && !confirmed) return;
    const next = state ?? empty(this.tab);
    const [recipient, peerDigest] = await Promise.all([
      phoneHash(next.salt, phone),
      opaquePeerHash(next.salt, peer),
    ]);
    const expires = Date.now() + retentionMs;
    let changed = false;
    const forgetPeer = (id: string) => {
      for (const [key, identity] of Object.entries(next.identities))
        if (identity.peerHash === id) delete next.identities[key];
      next.conflicts[id] = expires;
      changed = true;
    };
    const previous = next.identities[recipient];
    if (previous && previous.peerHash !== peerDigest)
      forgetPeer(previous.peerHash);
    if (
      Object.entries(next.identities).some(
        ([key, entry]) => key !== recipient && entry.peerHash === peerDigest,
      )
    )
      forgetPeer(peerDigest);
    if (confirmed && next.conflicts[peerDigest] === undefined) {
      next.identities[recipient] = { peerHash: peerDigest, expires };
      changed = true;
    }
    if (!changed) return;
    trim(next.identities, (entry) => entry.expires);
    trim(next.conflicts, (entry) => entry);
    await this.persist(next);
  }
}
