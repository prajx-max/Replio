import { z } from 'zod';
import {
  CampaignContentSchema,
  CampaignPhoneSchema,
  CampaignTemplateSchema,
  type CampaignContent,
  type CampaignResult,
  type CampaignTemplate,
} from '@assistant/contracts';
import { CampaignSenderSchema } from '../services/campaign-credentials.js';

export type WhatsAppConfig = z.infer<typeof CampaignSenderSchema>;
type Outcome = Exclude<
  CampaignResult,
  'OPTED_OUT' | 'PREVIOUS_ATTEMPT' | `WEB_${string}`
>;

export interface WhatsAppTransport {
  catalog(config: WhatsAppConfig): Promise<{
    sender: string;
    templates: CampaignTemplate[];
  }>;
  send(
    config: WhatsAppConfig,
    phone: string,
    content: CampaignContent,
  ): Promise<Outcome>;
}

const graph = 'https://graph.facebook.com/v25.0';
const pageSchema = z.object({
  error: z.never().optional(),
  data: z.array(z.unknown()).max(100),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z
        .object({ after: z.string().min(1).max(4096).optional() })
        .optional(),
    })
    .optional(),
});
const numberSchema = z.object({
  id: z.string(),
  display_phone_number: z
    .string()
    .max(48)
    .regex(/^\+?[0-9() .-]+$/)
    .refine(
      (value) =>
        CampaignPhoneSchema.safeParse(value.replace(/\D/g, '')).success,
    ),
});
const templateSchema = z
  .object({
    status: z.literal('APPROVED'),
    name: z.string(),
    language: z.string(),
    parameter_format: z.literal('POSITIONAL').optional(),
    components: z
      .array(
        z.object({
          type: z.enum(['HEADER', 'BODY', 'FOOTER']),
          text: z.string(),
          format: z.literal('TEXT').optional(),
        }),
      )
      .min(1)
      .max(3)
      .refine((parts) =>
        /^(HEADER,)?BODY(,FOOTER)?$/.test(parts.map((p) => p.type).join(',')),
      ),
  })
  .transform<CampaignTemplate>(({ name, language, components }) => ({
    name,
    language,
    header: components.find((p) => p.type === 'HEADER')?.text,
    footer: components.find((p) => p.type === 'FOOTER')?.text,
    body: components.find((p) => p.type === 'BODY')?.text ?? '',
  }))
  .pipe(CampaignTemplateSchema);

const receiptSchema = z.object({
  error: z.never().optional(),
  messaging_product: z.literal('whatsapp').optional(),
  contacts: z.tuple([z.object({ input: z.string() })]).optional(),
  messages: z.tuple([
    z.object({
      id: z
        .string()
        .max(512)
        .regex(/^wamid\.[a-zA-Z0-9+/=_-]+$/),
      message_status: z.literal('accepted').optional(),
    }),
  ]),
});
const errorSchema = z.object({
  error: z.object({ code: z.number().int() }),
  messages: z.never().optional(),
});

function outcome(response: Response, result: unknown, phone: string): Outcome {
  // A request with no definitive receipt or refusal must never be retried.
  if (response.ok) {
    const receipt = receiptSchema.safeParse(result);
    if (!receipt.success) return 'UNKNOWN';
    const input = receipt.data.contacts?.[0].input;
    if (input !== undefined && input !== phone && input !== '+' + phone)
      return 'UNKNOWN';
    return 'ACCEPTED';
  }
  if (
    response.status < 400 ||
    response.status >= 500 ||
    response.status === 408
  )
    return 'UNKNOWN';
  const refusal = errorSchema.safeParse(result);
  if (!refusal.success) return 'UNKNOWN';
  const { code } = refusal.data.error;
  if (code === 131047) return 'WINDOW_CLOSED';
  if (code >= 132000 && code < 133000) return 'TEMPLATE_ERROR';
  if (
    response.status === 429 ||
    [4, 17, 32, 613, 80007, 130429, 131048, 131056, 131064].includes(code)
  )
    return 'RATE_LIMITED';
  if (
    [401, 403].includes(response.status) ||
    [10, 102, 190, 200, 131005].includes(code)
  )
    return 'AUTH_ERROR';
  return 'REJECTED';
}

async function boundedJson(
  response: Response,
  maxBytes: number,
): Promise<unknown> {
  if (!response.body || response.redirected) throw new Error();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error();
    }
    chunks.push(value);
  }
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  ) as unknown;
}

function messageBody(phone: string, content: CampaignContent) {
  const to = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: phone,
  };
  if (content.type === 'text')
    return {
      ...to,
      type: 'text',
      text: { preview_url: false, body: content.text },
    };
  // The approved body is reviewed locally. Only its named reference, locale
  // and ordered body parameters go to the API.
  return {
    ...to,
    type: 'template',
    template: {
      name: content.template.name,
      language: { code: content.template.language },
      ...(content.parameters.length
        ? {
            components: [
              {
                type: 'body',
                parameters: content.parameters.map((text) => ({
                  type: 'text',
                  text,
                })),
              },
            ],
          }
        : {}),
    },
  };
}

export class MetaWhatsApp implements WhatsAppTransport {
  constructor(
    private readonly request: (
      url: string,
      init: RequestInit,
    ) => Promise<Response> = globalThis.fetch,
  ) {}

  private async *pages(
    config: WhatsAppConfig,
    edge: 'phone_numbers' | 'message_templates',
    signal: AbortSignal,
  ) {
    const url = new URL(graph + '/' + config.wabaId + '/' + edge);
    url.searchParams.set('limit', '100');
    if (edge === 'phone_numbers')
      url.searchParams.set('fields', 'id,display_phone_number');
    else {
      url.searchParams.set(
        'fields',
        'name,language,status,components,parameter_format',
      );
      url.searchParams.set('status', 'APPROVED');
    }
    const cursors = new Set<string>();
    for (let page = 0; page < 5; page++) {
      const response = await this.request(url.href, {
        method: 'GET',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + config.accessToken },
        signal,
      });
      const result = await boundedJson(response, 512 * 1024);
      if (!response.ok) throw new Error();
      const { data, paging } = pageSchema.parse(result);
      yield* data;
      // A provider-supplied next URL can include other hosts or credentials.
      // Rebuild pagination from the cursor only, on the original WABA edge.
      if (!paging?.next) return;
      const after = paging.cursors?.after;
      if (!after || after.includes(config.accessToken) || cursors.has(after))
        throw new Error();
      cursors.add(after);
      url.searchParams.set('after', after);
    }
  }

  async catalog(config: WhatsAppConfig) {
    try {
      const account = CampaignSenderSchema.parse(config);
      const signal = AbortSignal.timeout(12000);
      let sender: string | undefined;
      for await (const item of this.pages(account, 'phone_numbers', signal)) {
        const parsed = numberSchema.safeParse(item);
        if (parsed.success && parsed.data.id === account.phoneNumberId) {
          sender = parsed.data.display_phone_number;
          break;
        }
      }
      if (!sender) throw new Error();
      const templates = new Map<string, CampaignTemplate>();
      for await (const item of this.pages(
        account,
        'message_templates',
        signal,
      )) {
        const parsed = templateSchema.safeParse(item);
        if (!parsed.success) continue;
        const template = parsed.data;
        const key = template.name + ':' + template.language;
        const previous = templates.get(key);
        if (previous && JSON.stringify(previous) !== JSON.stringify(template))
          throw new Error();
        templates.set(key, template);
        if (templates.size === 100) break;
      }
      const catalog = { sender, templates: [...templates.values()] };
      if (JSON.stringify(catalog).includes(account.accessToken))
        throw new Error();
      return catalog;
    } catch {
      throw new Error('WhatsApp account or templates unavailable');
    }
  }

  async send(
    config: WhatsAppConfig,
    phone: string,
    content: CampaignContent,
  ): Promise<Outcome> {
    const account = CampaignSenderSchema.safeParse(config);
    if (!account.success) return 'AUTH_ERROR';
    const message = CampaignContentSchema.safeParse(content);
    if (!message.success || !CampaignPhoneSchema.safeParse(phone).success)
      return 'REJECTED';
    const { phoneNumberId, accessToken } = account.data;
    const body = JSON.stringify(messageBody(phone, message.data));
    if (body.includes(accessToken)) return 'REJECTED';
    try {
      const response = await this.request(
        graph + '/' + phoneNumberId + '/messages',
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + accessToken,
            'Content-Type': 'application/json',
          },
          body,
          signal: AbortSignal.timeout(10000),
          redirect: 'error',
        },
      );
      return outcome(response, await boundedJson(response, 65536), phone);
    } catch {
      return 'UNKNOWN';
    }
  }
}
