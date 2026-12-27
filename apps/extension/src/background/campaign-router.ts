import { z } from 'zod';
import {
  CampaignPairingSchema,
  CampaignResponseSchema,
  type CampaignAction,
  type CampaignReview,
  type CampaignResponse,
  type CampaignRequestSchema,
} from '@assistant/contracts';
import { permitsDraftNow } from '@assistant/core';
import { CampaignMessageSchema } from '../messaging/campaign.js';
import type {
  SettingsRepository,
  StorageArea,
} from '../storage/settings-repository.js';
import { BACKEND_ORIGIN } from './backend-client.js';
import { isTrustedPage } from './message-router.js';
import { WebLedger, paused } from './web-ledger.js';
import type { Sender } from './message-router.js';

const grantSchema = z.strictObject({
  documentId: z.string(),
  profileId: z.string(),
  revision: z.number(),
  id: z.uuid(),
  expires: z.number(),
  started: z.boolean(),
  windowConfirmed: z.boolean(),
});
const denied = { kind: 'ERROR', code: 'PROFILE' } as const;
const stale = { kind: 'ERROR', code: 'STALE' } as const;

export async function request(
  profileId: string,
  token: string,
  command: z.infer<typeof CampaignRequestSchema>['command'],
): Promise<CampaignResponse> {
  const body = JSON.stringify({ profileId, command });
  if (new TextEncoder().encode(body).length > 8 * 1024 * 1024)
    return { kind: 'ERROR', code: 'LIMIT' };
  try {
    const res = await fetch(BACKEND_ORIGIN + '/api/campaigns', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(22000),
      headers: {
        'content-type': 'application/json',
        'x-assistant-token': token,
      },
      body,
    });
    if (res.status === 429) return { kind: 'ERROR', code: 'BUSY' };
    const value = CampaignResponseSchema.safeParse(await res.json());
    return value.success ? value.data : { kind: 'ERROR', code: 'UNAVAILABLE' };
  } catch {
    return { kind: 'ERROR', code: 'OFFLINE' };
  }
}

export function campaignRouter(
  repository: SettingsRepository,
  local: StorageArea,
  session: StorageArea,
  extensionId: string,
  call: (
    profileId: string,
    token: string,
    command: CampaignAction,
  ) => Promise<CampaignResponse> = request,
) {
  let active = false;
  async function handle(
    input: unknown,
    sender: Sender & { documentId?: string },
  ): Promise<CampaignResponse> {
    if (
      !isTrustedPage(sender, extensionId) ||
      sender.frameId !== 0 ||
      !sender.documentId ||
      sender.tab?.id === undefined ||
      sender.url !==
        'chrome-extension://' + extensionId + '/options.html?campaigns'
    )
      return denied;
    const parsed = CampaignMessageSchema.safeParse(input);
    if (!parsed.success) return { kind: 'ERROR', code: 'INVALID' };
    const { profileId, revision, command } = parsed.data;
    const settings = await repository.load();
    const profile = settings.profiles.find((item) => item.id === profileId);
    if (
      !profile ||
      settings.activeProfileId !== profileId ||
      settings.revision !== revision
    )
      return denied;
    const key = 'replio.campaignPair.v1.' + profileId;
    const grantKey = 'replio.campaignReview.v1.' + profileId;
    if (command.action === 'FORGET') {
      await local.set({ [key]: null });
      await session.set({ [grantKey]: null });
      return { kind: 'OK' };
    }
    const pairing = CampaignPairingSchema.safeParse(
      command.action === 'PAIR' ? command.token : (await local.get(key))[key],
    );
    if (!pairing.success) return { kind: 'ERROR', code: 'PAIRING' };
    const token = pairing.data;
    if (command.action === 'PAIR' || command.action === 'CATALOG') {
      const result = await call(profileId, token, { action: 'CATALOG' });
      if (result.kind === 'CATALOG') {
        if ((await repository.load()).revision !== revision) return denied;
        if (command.action === 'PAIR') await local.set({ [key]: token });
        await session.set({ [grantKey]: null });
      }
      return result;
    }
    if (command.action === 'SUPPRESS') {
      const result = await call(profileId, token, command);
      if (result.kind === 'OK') {
        const ledger = await WebLedger.open(local, profileId);
        await ledger.suppress(command.phone, command.blocked);
      }
      return result;
    }
    if (!settings.enabled || profile.replyMode === 'OFF')
      return { kind: 'ERROR', code: 'DISABLED' };
    if (command.action === 'REVIEW') {
      const ledger = await WebLedger.open(local, profileId);
      const skipped: CampaignReview['skipped'] = [];
      const entries = [];
      for (const entry of command.entries) {
        const reason = ledger.skip(await ledger.keys(entry));
        if (reason) skipped.push({ row: entry.row, reason });
        else entries.push(entry);
      }
      if (!entries.length) {
        await session.set({ [grantKey]: null });
        return {
          kind: 'REVIEW',
          review: {
            id: crypto.randomUUID(),
            expires: Date.now() + 3600000,
            skipped,
          },
        };
      }
      const result = await call(profileId, token, { ...command, entries });
      if (result.kind === 'REVIEW') {
        if (
          (await local.get(key))[key] !== token ||
          (await repository.load()).revision !== revision
        )
          return denied;
        await session.set({
          [grantKey]: grantSchema.parse({
            documentId: sender.documentId,
            profileId,
            revision,
            id: result.review.id,
            expires: result.review.expires,
            started: false,
            windowConfirmed: false,
          }),
        });
        return {
          kind: 'REVIEW',
          review: {
            ...result.review,
            skipped: [...result.review.skipped, ...skipped],
          },
        };
      }
      return result;
    }
    const parsedGrant = grantSchema.safeParse(
      (await session.get(grantKey))[grantKey],
    );
    if (!parsedGrant.success) return stale;
    const grant = parsedGrant.data;
    if (
      grant.documentId !== sender.documentId ||
      grant.profileId !== profileId ||
      grant.id !== command.id ||
      grant.expires <= Date.now() ||
      grant.revision !== revision
    )
      return stale;
    if (
      !permitsDraftNow({
        ...profile,
        workingHours: {
          ...profile.workingHours,
          outsideHoursAction: 'NO_REPLY',
        },
      })
    )
      return { kind: 'ERROR', code: 'HOURS' };
    if (command.action === 'START') {
      if (grant.started) return stale;
      await session.set({
        [grantKey]: {
          ...grant,
          started: true,
          windowConfirmed: command.windowConfirmed,
        },
      });
      return { kind: 'OK' };
    }
    if (
      !grant.started ||
      command.windowConfirmed !== grant.windowConfirmed ||
      (command.entry.content.type === 'text' && !grant.windowConfirmed)
    )
      return stale;
    const ledger = await WebLedger.open(local, profileId);
    if (ledger.skip(await ledger.keys(command.entry))) return stale;
    if (await paused(settings, local, command.entry.phone))
      return { kind: 'ERROR', code: 'TAKEOVER' };
    if (
      (await local.get(key))[key] !== token ||
      (await repository.load()).revision !== revision
    )
      return denied;
    return call(profileId, token, command);
  }
  return async (
    input: unknown,
    sender: Sender & { documentId?: string },
  ): Promise<CampaignResponse> => {
    if (active) return { kind: 'ERROR', code: 'BUSY' };
    active = true;
    try {
      return await handle(input, sender);
    } finally {
      active = false;
    }
  };
}
