import { z } from 'zod';
import {
  CampaignPhoneSchema,
  CampaignContentSchema,
  WebCampaignFailureSchema,
} from '@assistant/contracts';
import { OpaquePeerSchema, WebIdentityHintSchema } from './web-identity.js';
import { businessPreview } from './build.js';

export const WebRowSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('WEB_PROBE'),
    phone: CampaignPhoneSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('WEB_IDENTIFY'),
    documentKey: z.uuid(),
    attempt: z.uuid(),
    phone: CampaignPhoneSchema,
    knownPeer: WebIdentityHintSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('WEB_STAGE'),
    documentKey: z.uuid(),
    attempt: z.uuid(),
    phone: CampaignPhoneSchema,
    content: CampaignContentSchema.options[0],
  }),
  z.strictObject({
    type: z.literal('WEB_COMMIT'),
    documentKey: z.uuid(),
    attempt: z.uuid(),
  }),
]);
export type WebRow = z.infer<typeof WebRowSchema>;
export const WebProbeSchema = z.strictObject({
  documentKey: z.uuid(),
  state: z.enum(['OK', 'DRAFT', 'WAIT', 'INTERRUPTED', 'INTERACTION']),
  matches: z.boolean(),
});
// Diagnostics cross the worker boundary as fixed labels only, never DOM text.
export const WebStageDetailSchema = z.enum([
  'HEADER_UNVERIFIED',
  'CONTACT_NOT_OPENED',
  'CONTACT_CONTROL_UNAVAILABLE',
  'PANEL_NOT_FOUND',
  'NAME_NOT_FOUND',
  'PHONE_NOT_FOUND',
  'AMBIGUOUS_PHONE',
  'NUMBER_MISMATCH',
  'CHAT_CHANGED',
  'DIALOG_BLOCKED',
  'COMPOSER_MISSING',
  'DRAFT_NOT_VERIFIED',
  'SEND_NOT_FOUND',
  'PHONE_TITLE',
  'PHONE_ID',
  'CONTACT_INFO',
  'KNOWN_PEER',
  ...(businessPreview
    ? ([
        'EDIT_UNAVAILABLE',
        'EDITOR_NOT_OPENED',
        'EDITOR_FIELDS_UNVERIFIED',
        'EDITOR_RETURN_FAILED',
        'EDITOR_CONFIRMED',
      ] as const)
    : []),
]);
export type WebStageDetail = z.infer<typeof WebStageDetailSchema>;
export const WebStageSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('READY'),
    detail: WebStageDetailSchema.optional(),
    identity: z.strictObject({
      title: z.string().min(1).max(200),
      id: z.string().min(1).max(256),
    }),
  }),
  z.strictObject({
    state: z.literal('UNVERIFIED'),
    detail: WebStageDetailSchema.optional(),
    reason: z.enum(['WEB_UNVERIFIED', 'WEB_NO_NUMBER']).optional(),
  }),
  z.strictObject({
    state: z.literal('BLOCKED'),
    detail: WebStageDetailSchema.optional(),
    reason: WebCampaignFailureSchema.optional(),
  }),
]);
export const WebCommitSchema = z.union([
  z.enum(['SENT', 'UNKNOWN', 'BLOCKED']),
  z.strictObject({ state: z.literal('SENT'), peer: OpaquePeerSchema }),
]);
