import { z } from 'zod';
import type { CampaignEntry } from '@assistant/contracts';
import type { StorageArea } from '../storage/settings-repository.js';
import type { Settings } from '../messaging/contracts.js';

const digest = async (...parts: unknown[]) => {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  return hex(await crypto.subtle.digest('SHA-256', bytes));
};
const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
const hashKey = z.string().regex(/^[a-f0-9]{64}$/);
const schema = z.strictObject({
  salt: z.uuid(),
  suppressed: z.record(hashKey, z.literal(true)),
  attempts: z.record(hashKey, z.number().int().positive()),
});
export type RowKeys = { recipient: string; attempt: string };
export class WebLedger {
  private constructor(
    private area: StorageArea,
    private key: string,
    private data: z.infer<typeof schema>,
  ) {}
  static async open(area: StorageArea, profileId: string) {
    const key = 'replio.webLedger.v1.' + profileId;
    const stored = (await area.get(key))[key];
    const data =
      stored === undefined
        ? schema.parse({
            salt: crypto.randomUUID(),
            suppressed: {},
            attempts: {},
          })
        : schema.parse(stored);
    let dirty = stored === undefined;
    for (const [key, expires] of Object.entries(data.attempts)) {
      if (expires <= Date.now()) {
        delete data.attempts[key];
        dirty = true;
      }
    }
    if (dirty) await area.set({ [key]: data });
    return new WebLedger(area, key, data);
  }
  private recipient(phone: string) {
    return digest(this.data.salt, this.key, phone);
  }
  async keys(entry: CampaignEntry): Promise<RowKeys> {
    const recipient = await this.recipient(entry.phone);
    return { recipient, attempt: await digest(recipient, entry.content) };
  }
  skip(keys: RowKeys) {
    if (this.data.suppressed[keys.recipient]) return 'OPTED_OUT';
    if ((this.data.attempts[keys.attempt] ?? 0) > Date.now())
      return 'PREVIOUS_ATTEMPT';
    return null;
  }
  async suppress(phone: string, blocked: boolean) {
    const id = await this.recipient(phone);
    if (blocked) this.data.suppressed[id] = true;
    else delete this.data.suppressed[id];
    await this.area.set({ [this.key]: this.data });
  }
  async claim(keys: RowKeys, days: number) {
    if (this.skip(keys)) return false;
    this.data.attempts[keys.attempt] = Date.now() + 86400000 * days;
    await this.area.set({ [this.key]: this.data });
    return true;
  }
}

// Match the same salted chat IDs used by the incoming adapter. The staged
// identity also covers a formatted title or a phone-independent public ID.
export async function paused(
  settings: Settings,
  local: StorageArea,
  phone: string,
  identity?: { title: string; id: string },
) {
  const profileId = settings.activeProfileId;
  const pauses = Object.values(settings.takeovers).filter(
    (item) => item.profileId === profileId,
  );
  if (!pauses.length) return false;
  const salt = (await local.get('assistant.hashSalt.v1'))[
    'assistant.hashSalt.v1'
  ];
  // The API sender treats either hold as a blocker. The Web sender can
  // skip a known paused chat, but must stop if the lookup itself failed.
  if (typeof salt !== 'string' || !salt) return 'UNAVAILABLE' as const;
  for (const value of new Set([
    phone,
    '+' + phone,
    phone + '@c.us',
    phone + '@s.whatsapp.net',
    identity?.title,
    identity?.id,
  ])) {
    if (!value) continue;
    const bytes = new TextEncoder().encode(
      salt + ':' + profileId + ':' + value,
    );
    const hash = hex(await crypto.subtle.digest('SHA-256', bytes));
    if (pauses.some((item) => item.chatKey === hash || item.titleKey === hash))
      return true;
  }
  return false;
}
