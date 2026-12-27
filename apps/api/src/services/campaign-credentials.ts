import { randomBytes } from 'node:crypto';
import { CampaignPairingSchema, IdSchema } from '@assistant/contracts';
import { z } from 'zod';
import { ServiceFailure } from '../providers/llm/failure.js';
import { sameSecret } from './configuration.js';
import { readCredentials, writeCredentials } from './connection-file.js';

const metaId = z.string().regex(/^[1-9][0-9]{0,23}$/);
const accessToken = z
  .string()
  .min(8)
  .max(4096)
  .regex(/^[a-zA-Z0-9._~+/-]+=*$/);
const sender = z.strictObject({
  profileId: IdSchema,
  phoneNumberId: metaId,
  wabaId: metaId,
});
const configuration = sender.extend({
  accessToken: z.union([accessToken, z.literal('')]).optional(),
  remember: z.boolean().default(false),
});
export const CampaignSenderSchema = sender.extend({ accessToken });
const savedSender = CampaignSenderSchema.extend({
  pairingCode: CampaignPairingSchema,
});
type SavedSender = z.infer<typeof savedSender>;
type Entry = Omit<SavedSender, 'accessToken'> & {
  environmentKey: string;
  remembered: boolean;
};
const format = {
  name: '.env.whatsapp',
  variable: 'REPLIO_WHATSAPP_CREDENTIALS_V1',
  validate(input: unknown) {
    const saved = z.array(savedSender).max(32).parse(input);
    for (const key of ['profileId', 'pairingCode'] as const) {
      if (new Set(saved.map((entry) => entry[key])).size !== saved.length)
        throw new Error('Duplicate WhatsApp connection');
    }
    return saved;
  },
} as const;

/** Separate from AI pairing. Only the local setup page gets a pairing code.
 * The WhatsApp token is read from the process environment at dispatch time. */
export class CampaignCredentials {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly file?: string) {
    if (file)
      for (const entry of readCredentials(file, format))
        this.install(entry, true);
  }
  private install({ accessToken, ...entry }: SavedSender, remembered: boolean) {
    const environmentKey =
      this.entries.get(entry.profileId)?.environmentKey ??
      'REPLIO_WHATSAPP_TOKEN_' + randomBytes(16).toString('hex');
    process.env[environmentKey] = accessToken;
    this.entries.set(entry.profileId, { ...entry, remembered, environmentKey });
  }
  private persist(profileId: string, replacement?: SavedSender) {
    if (!this.file) throw new ServiceFailure('CONFIGURATION_SAVE_FAILED');
    const saved: SavedSender[] = [];
    for (const {
      environmentKey,
      remembered,
      ...entry
    } of this.entries.values()) {
      if (entry.profileId === profileId || !remembered) continue;
      const token = process.env[environmentKey];
      if (!token) throw new ServiceFailure('CONFIGURATION_SAVE_FAILED');
      saved.push({ ...entry, accessToken: token });
    }
    if (replacement) saved.push(replacement);
    writeCredentials(this.file, format, saved);
  }
  configure(input: unknown) {
    const parsed = configuration.safeParse(input);
    if (!parsed.success) throw new ServiceFailure('INVALID_REQUEST');
    const { accessToken, remember, ...sender } = parsed.data;
    const previous = this.entries.get(sender.profileId);
    const previousToken = previous && process.env[previous.environmentKey];
    const sameSender =
      previous &&
      previous.phoneNumberId === sender.phoneNumberId &&
      previous.wabaId === sender.wabaId;
    const token = accessToken || (sameSender && previousToken);
    if (!token) throw new ServiceFailure('NOT_CONFIGURED');
    const next = {
      ...sender,
      accessToken: token,
      pairingCode:
        sameSender && previousToken && sameSecret(token, previousToken)
          ? previous.pairingCode
          : randomBytes(32).toString('base64url'),
    };
    // Fail before replacing a live capability if the save or removal fails.
    if (remember || previous?.remembered)
      this.persist(sender.profileId, remember ? next : undefined);
    this.install(next, remember);
    return this.describe(sender.profileId);
  }
  describe(profileId: string) {
    const entry = this.entries.get(profileId);
    const configured = Boolean(entry && process.env[entry.environmentKey]);
    return {
      configured,
      phoneNumberId: entry?.phoneNumberId ?? '',
      wabaId: entry?.wabaId ?? '',
      pairingCode: configured && entry ? entry.pairingCode : '',
      remembered: entry?.remembered ?? false,
      persistenceAvailable: Boolean(this.file),
    };
  }
  authorize(pairingCode: string) {
    if (!CampaignPairingSchema.safeParse(pairingCode).success) return null;
    for (const entry of this.entries.values()) {
      if (!sameSecret(pairingCode, entry.pairingCode)) continue;
      const accessToken = process.env[entry.environmentKey];
      if (!accessToken) return null;
      const { profileId, phoneNumberId, wabaId } = entry;
      return { profileId, phoneNumberId, wabaId, accessToken };
    }
    return null;
  }
  clear(profileId: string) {
    const entry = this.entries.get(profileId);
    if (!entry) return;
    if (entry.remembered) this.persist(profileId);
    delete process.env[entry.environmentKey];
    this.entries.delete(profileId);
  }
  close() {
    for (const entry of this.entries.values())
      delete process.env[entry.environmentKey];
    this.entries.clear();
  }
}
