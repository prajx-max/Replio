import { IdSchema, UsageSchema } from '@assistant/contracts';
import type { Usage } from '@assistant/contracts';
import type { StorageArea } from '../storage/settings-repository.js';

const recordSchema = UsageSchema.extend({ profileId: IdSchema });
export type Source = Exclude<keyof Usage, 'since'>;

// These are generation attempts, not billing records or WhatsApp sends.
// Keep only aggregate counts. Failed analytics must never retry a reply.
export class UsageStore {
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private readonly local: StorageArea) {}
  private key(profileId: string) {
    return 'assistant.usage.v1.' + profileId;
  }
  private async read(profileId: string) {
    const key = this.key(profileId);
    const raw = (await this.local.get(key))[key];
    if (raw === undefined)
      return { since: Date.now(), menu: 0, rule: 0, cache: 0, ai: 0 };
    const { profileId: owner, ...usage } = recordSchema.parse(raw);
    if (profileId !== owner) throw new Error('Invalid usage owner');
    return usage;
  }
  count(profileId: string, source: Source) {
    this.pending = this.pending
      .then(async () => {
        const counts = await this.read(profileId);
        counts[source]++;
        await this.local.set({
          [this.key(profileId)]: recordSchema.parse({ ...counts, profileId }),
        });
      })
      .catch(() => undefined);
  }
  async snapshot(profileId: string) {
    await this.pending;
    return this.read(profileId).catch(() => undefined);
  }
}
