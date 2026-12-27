import { z } from 'zod';
import { IdSchema } from './entities.js';

export const CampaignPhoneSchema = z.string().regex(/^[1-9]\d{7,14}$/);
export const CampaignPairingSchema = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const visibleText = z
  .string()
  .min(1)
  .regex(/\S/)
  .refine(
    (text) =>
      !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text.replace(/[\n\t]/g, '')),
  );

export function templateSlots(body: string) {
  let count = 0;
  for (const match of body.matchAll(/\{\{(\d+)\}\}/g)) {
    if (String(++count) !== match[1] || count > 20) return -1;
  }
  return /[{}]/.test(body.replace(/\{\{\d+\}\}/g, '')) ? -1 : count;
}

export const CampaignTemplateSchema = z.strictObject({
  name: z.string().regex(/^[a-z0-9_]{1,512}$/),
  language: z.string().regex(/^[a-zA-Z_]{2,20}$/),
  header: visibleText
    .max(60)
    .refine((text) => templateSlots(text) === 0)
    .optional(),
  footer: visibleText
    .max(60)
    .refine((text) => templateSlots(text) === 0)
    .optional(),
  body: visibleText.max(1024).refine((body) => templateSlots(body) >= 0),
});
export type CampaignTemplate = z.infer<typeof CampaignTemplateSchema>;
export const CampaignContentSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: visibleText.max(4096) }),
  z
    .strictObject({
      type: z.literal('template'),
      template: CampaignTemplateSchema,
      parameters: z
        .array(
          visibleText.max(1024).refine((value) => !/[\n\t]| {5}/.test(value)),
        )
        .max(20),
    })
    .refine(
      ({ parameters, template }) =>
        parameters.length === templateSlots(template.body) &&
        template.body.replace(
          /\{\{(\d+)\}\}/g,
          (_, n: string) => parameters[Number(n) - 1] ?? '',
        ).length <= 1024,
    ),
]);
export type CampaignContent = z.infer<typeof CampaignContentSchema>;
export const CampaignEntrySchema = z.strictObject({
  row: z.number().int().min(2).max(1048576),
  phone: CampaignPhoneSchema,
  content: CampaignContentSchema,
});
export type CampaignEntry = z.infer<typeof CampaignEntrySchema>;
export const CampaignCatalogSchema = z.strictObject({
  sender: z.string().min(1).max(48),
  catalogId: z.uuid(),
  templates: z.array(CampaignTemplateSchema).max(100),
});
export type CampaignCatalog = z.infer<typeof CampaignCatalogSchema>;
// Pre-click failures double as per-row outcomes in the local Web report.
export const WebCampaignFailureSchema = z.enum([
  'WEB_TAB',
  'WEB_STOPPED',
  'WEB_INTERACTION',
  'WEB_LOADING',
  'WEB_DRAFT',
  'WEB_CHANGED',
  'WEB_INSERT',
  'WEB_CONTROL',
]);
export type WebCampaignFailure = z.infer<typeof WebCampaignFailureSchema>;
export const CampaignResultSchema = z.enum([
  ...WebCampaignFailureSchema.options,
  'WEB_SENT',
  'WEB_PAUSED',
  'WEB_UNVERIFIED',
  'WEB_NO_NUMBER',
  'WEB_BLOCKED',
  'ACCEPTED',
  'REJECTED',
  'UNKNOWN',
  'AUTH_ERROR',
  'RATE_LIMITED',
  'WINDOW_CLOSED',
  'TEMPLATE_ERROR',
  'OPTED_OUT',
  'PREVIOUS_ATTEMPT',
]);
export type CampaignResult = z.infer<typeof CampaignResultSchema>;
export const CampaignReviewSchema = z.strictObject({
  id: z.uuid(),
  expires: z.number().int().positive(),
  skipped: z
    .array(
      z.strictObject({
        row: CampaignEntrySchema.shape.row,
        reason: z.enum(['OPTED_OUT', 'PREVIOUS_ATTEMPT']),
      }),
    )
    .max(2000),
});
export type CampaignReview = z.infer<typeof CampaignReviewSchema>;
export const SuppressionSchema = z.strictObject({
  action: z.literal('SUPPRESS'),
  phone: CampaignPhoneSchema,
  blocked: z.boolean(),
});
export const CampaignSendSchema = z.strictObject({
  action: z.literal('SEND'),
  id: z.uuid(),
  entry: CampaignEntrySchema,
  consentConfirmed: z.literal(true),
  windowConfirmed: z.boolean(),
});
export const CampaignActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('CATALOG') }),
  SuppressionSchema,
  z.strictObject({
    action: z.literal('REVIEW'),
    catalogId: z.uuid(),
    entries: z.array(CampaignEntrySchema).min(1).max(2000),
  }),
  CampaignSendSchema,
]);
export type CampaignAction = z.infer<typeof CampaignActionSchema>;
export const CampaignRequestSchema = z.strictObject({
  profileId: IdSchema,
  command: z.discriminatedUnion('action', [
    ...CampaignActionSchema.options,
    z.strictObject({ action: z.literal('CHECK'), entry: CampaignEntrySchema }),
  ]),
});
export const CampaignErrorSchema = z.enum([
  ...WebCampaignFailureSchema.options,
  'OFFLINE',
  'PAIRING',
  'CATALOG_FAILED',
  'STALE',
  'DISABLED',
  'INVALID',
  'BUSY',
  'STORAGE',
  'PROFILE',
  'UNAVAILABLE',
  'LIMIT',
  'HOURS',
  'TAKEOVER',
]);
export const CampaignResponseSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ERROR'), code: CampaignErrorSchema }),
  z.strictObject({ kind: z.literal('OK') }),
  z.strictObject({
    kind: z.literal('CATALOG'),
    catalog: CampaignCatalogSchema,
  }),
  z.strictObject({ kind: z.literal('REVIEW'), review: CampaignReviewSchema }),
  z.strictObject({ kind: z.literal('RESULT'), result: CampaignResultSchema }),
]);
export type CampaignResponse = z.infer<typeof CampaignResponseSchema>;
