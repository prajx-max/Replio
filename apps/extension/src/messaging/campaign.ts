import { z } from 'zod';
import {
  CampaignActionSchema,
  CampaignEntrySchema,
  CampaignSendSchema,
  SuppressionSchema,
  CampaignPairingSchema,
  CampaignResponseSchema,
  IdSchema,
} from '@assistant/contracts';
import type { CampaignEntry, CampaignResponse } from '@assistant/contracts';
import { businessPreview } from './build.js';
import { WebStageDetailSchema } from './web-row.js';

export const CampaignMessageSchema = z.strictObject({
  type: z.literal('CAMPAIGN'),
  version: z.literal(1),
  profileId: IdSchema,
  revision: z.number().int().nonnegative(),
  command: z.discriminatedUnion('action', [
    ...CampaignActionSchema.options,
    z.strictObject({ action: z.literal('PAIR'), token: CampaignPairingSchema }),
    z.strictObject({ action: z.literal('FORGET') }),
    z.strictObject({
      action: z.literal('START'),
      id: z.uuid(),
      consentConfirmed: z.literal(true),
      windowConfirmed: z.boolean(),
    }),
  ]),
});
export const WebCampaignMessageSchema = CampaignMessageSchema.extend({
  type: z.literal('WEB_CAMPAIGN'),
  command: z.discriminatedUnion('action', [
    z.strictObject({
      action: z.literal('WEB_REVIEW'),
      entries: z.array(CampaignEntrySchema).min(1).max(2000),
    }),
    z.strictObject({ action: z.literal('WEB_END'), id: z.uuid() }),
    SuppressionSchema,
    z.strictObject({
      action: z.literal('START'),
      id: z.uuid(),
      consentConfirmed: z.literal(true),
      windowConfirmed: z.literal(false),
    }),
    CampaignSendSchema.extend({ windowConfirmed: z.literal(false) }),
    ...(businessPreview
      ? [
          CampaignSendSchema.extend({
            action: z.literal('WEB_VERIFY'),
            windowConfirmed: z.literal(false),
          }),
        ]
      : []),
  ]),
});
const verification = z.strictObject({
  kind: z.literal('VERIFICATION'),
  response: CampaignResponseSchema,
  detail: WebStageDetailSchema.nullable(),
});
export type Verification = z.infer<typeof verification>;

export async function verifyRecipient(
  profileId: string,
  revision: number,
  id: string,
  entry: CampaignEntry,
): Promise<Verification> {
  if (!businessPreview)
    return {
      kind: 'VERIFICATION',
      response: { kind: 'ERROR', code: 'INVALID' },
      detail: null,
    };
  try {
    const raw: unknown = await chrome.runtime.sendMessage(
      WebCampaignMessageSchema.parse({
        type: 'WEB_CAMPAIGN',
        version: 1,
        profileId,
        revision,
        command: {
          action: 'WEB_VERIFY',
          id,
          entry,
          consentConfirmed: true,
          windowConfirmed: false,
        },
      }),
    );
    const result = verification.safeParse(raw);
    if (result.success) return result.data;
    const response = CampaignResponseSchema.parse(raw);
    if (response.kind === 'ERROR')
      return { kind: 'VERIFICATION', response, detail: null };
  } catch {
    // Lost worker or a different build. Never interpret this as a match.
  }
  return {
    kind: 'VERIFICATION',
    response: { kind: 'ERROR', code: 'UNAVAILABLE' },
    detail: null,
  };
}
export type WebCampaignMessage = z.infer<typeof WebCampaignMessageSchema>;
export type CampaignCommand =
  | z.infer<typeof CampaignMessageSchema>['command']
  | Exclude<WebCampaignMessage['command'], { action: 'WEB_VERIFY' }>;
export type CampaignCall = (
  command: CampaignCommand,
) => Promise<CampaignResponse>;
export function campaignCall(
  profileId: string,
  revision: number,
  web = false,
): CampaignCall {
  return async (command) => {
    try {
      const raw: unknown = await chrome.runtime.sendMessage(
        (web ? WebCampaignMessageSchema : CampaignMessageSchema).parse({
          type: web ? 'WEB_CAMPAIGN' : 'CAMPAIGN',
          version: 1,
          profileId,
          revision,
          command,
        }),
      );
      return CampaignResponseSchema.parse(raw);
    } catch {
      return { kind: 'ERROR', code: 'UNAVAILABLE' };
    }
  };
}
