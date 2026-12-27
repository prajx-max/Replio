import { describe, expect, it, vi } from 'vitest';
import {
  MetaWhatsApp,
  type WhatsAppConfig,
} from '../src/providers/whatsapp.js';

const account: WhatsAppConfig = {
  profileId: 'fixture-business',
  phoneNumberId: '10001',
  wabaId: '20002',
  accessToken: 'fictional-test-token',
};
const recipient = '12025550123';
const sender = {
  id: account.phoneNumberId,
  display_phone_number: '+1 202-555-0187',
};
const body = 'Hi {{1}}, your order is {{2}}.';
const template = { name: 'order_update', language: 'en_US', body };
const approved = {
  name: template.name,
  language: template.language,
  status: 'APPROVED',
  parameter_format: 'POSITIONAL',
  components: [{ type: 'BODY', text: body }],
};
const plain = {
  type: 'text',
  text: 'Ready for pickup.\nPlease bring your receipt.',
} as const;
const receipt = {
  messaging_product: 'whatsapp',
  contacts: [{ input: recipient, wa_id: recipient }],
  messages: [{ id: 'wamid.dGVzdA==', message_status: 'accepted' }],
};
const base = 'https://graph.facebook.com/v25.0/';

// Each transport is supplied a finite set of synthetic responses. No test
// needs an account or falls through to the network if a call is unexpected.
function harness(...responses: Response[]) {
  const request = vi.fn<
    (url: string, options: RequestInit) => Promise<Response>
  >(async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected request');
    return response;
  });
  return { request, api: new MetaWhatsApp(request) };
}

function page(data: unknown[], after?: string) {
  return Response.json({
    data,
    ...(after
      ? {
          paging: {
            next: 'https://untrusted.example/next?access_token=ignored',
            cursors: { after },
          },
        }
      : {}),
  });
}

describe('WhatsApp Business account lookup', () => {
  it('checks the sender in this account and rebuilds both pagination URLs from cursors', async () => {
    const { api, request } = harness(
      page([{ ...sender, id: 'other' }], 'p+q/1'),
      page([sender]),
      page([approved, { ...approved, status: 'PAUSED' }], 'a&b'),
      page([
        {
          ...approved,
          language: 'es',
          components: [{ type: 'BODY', text: 'Hola.' }],
        },
      ]),
    );
    expect(await api.catalog(account)).toEqual({
      sender: sender.display_phone_number,
      templates: [template, { ...template, language: 'es', body: 'Hola.' }],
    });
    expect(request).toHaveBeenCalledTimes(4);
    for (const [index, [url, options]] of request.mock.calls.entries()) {
      const address = new URL(url);
      expect(address.origin + address.pathname).toBe(
        base + '20002/' + (index < 2 ? 'phone_numbers' : 'message_templates'),
      );
      expect(address.searchParams.get('after')).toBe(
        [null, 'p+q/1', null, 'a&b'][index],
      );
      expect(url).not.toContain(account.accessToken);
      expect(address.searchParams.has('access_token')).toBe(false);
      if (index >= 2)
        expect(address.searchParams.get('status')).toBe('APPROVED');
      expect(options).toMatchObject({
        method: 'GET',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + account.accessToken },
      });
      expect(options.signal).toBe(request.mock.calls[0]?.[1].signal);
    }
    expect(request.mock.calls[0]?.[1].signal).toBeInstanceOf(AbortSignal);
  });
  it('retains only approved positional text bodies, with no examples or duplicate copies', async () => {
    const { api } = harness(
      page([sender]),
      page([
        approved,
        { ...approved, example: 'secret data' },
        { ...approved, name: 'pending', status: 'PENDING' },
        { ...approved, name: 'wrong_language', language: 'en/x' },
        {
          ...approved,
          name: 'picture',
          components: [
            { type: 'HEADER', format: 'IMAGE' },
            ...approved.components,
          ],
        },
        {
          ...approved,
          name: 'text_footer',
          components: [
            { type: 'HEADER', format: 'TEXT', text: 'Order details' },
            ...approved.components,
            { type: 'FOOTER', text: 'Reply STOP' },
          ],
        },
        {
          ...approved,
          name: 'variable_header',
          components: [
            { type: 'HEADER', format: 'TEXT', text: 'Hi {{1}}' },
            ...approved.components,
          ],
        },
        {
          ...approved,
          name: 'nonbody',
          components: [{ type: 'FOOTER', text: 'stop' }],
        },
        { ...approved, name: 'named', parameter_format: 'NAMED' },
        {
          ...approved,
          name: 'gap',
          components: [{ type: 'BODY', text: 'Hi {{2}}' }],
        },
        {
          ...approved,
          name: 'var',
          components: [{ type: 'BODY', text: 'Hi {{name}}' }],
        },
        {
          ...approved,
          name: 'bad_format',
          components: [{ type: 'BODY', text: 'Hi', format: 'VIDEO' }],
        },
        {
          name: 'fixed',
          language: 'en',
          status: 'APPROVED',
          components: [{ type: 'BODY', text: 'Ready.' }],
        },
      ]),
    );
    expect((await api.catalog(account)).templates).toEqual([
      template,
      {
        ...template,
        name: 'text_footer',
        header: 'Order details',
        footer: 'Reply STOP',
      },
      { name: 'fixed', language: 'en', body: 'Ready.' },
    ]);
  });
  it('limits returned templates and stops before a sixth page', async () => {
    const catalog = harness(
      page([sender]),
      page(
        Array.from({ length: 100 }, (_, n) => ({
          ...approved,
          name: 'greeting_' + n,
        })),
        'more',
      ),
    );
    expect((await catalog.api.catalog(account)).templates).toHaveLength(100);
    expect(catalog.request).toHaveBeenCalledTimes(2);
    const overflow = harness(
      ...Array.from({ length: 5 }, (_, n) => page([], String(n))),
    );
    await expect(overflow.api.catalog(account)).rejects.toThrow();
    expect(overflow.request).toHaveBeenCalledTimes(5);
  });
  it.each([
    ['no sender', () => [page([{ ...sender, id: '10002' }])]],
    [
      'invalid number',
      () => [page([{ ...sender, display_phone_number: 'unknown' }])],
    ],
    ['cursor loop', () => [page([], 'x'), page([], 'x')]],
    [
      'missing cursor',
      () => [Response.json({ data: [], paging: { next: 'x' } })],
    ],
    ['bad page', () => [page([sender]), Response.json({ data: null })]],
    [
      'credential echo',
      () => [
        page([sender]),
        page([
          {
            ...approved,
            components: [{ type: 'BODY', text: account.accessToken }],
          },
        ]),
      ],
    ],
    [
      'ambiguous template',
      () => [
        page([sender]),
        page([
          approved,
          { ...approved, components: [{ type: 'BODY', text: 'Wrong' }] },
        ]),
      ],
    ],
    ['oversized page', () => [page([sender]), page(['A'.repeat(524288)])]],
    [
      'access denied',
      () => [
        Response.json(
          { error: { message: account.accessToken } },
          { status: 403 },
        ),
      ],
    ],
  ] as const)('fails safely on %s', async (_, responses) => {
    const fixtures = responses();
    const count = fixtures.length;
    const { api, request } = harness(...fixtures);
    await expect(api.catalog(account)).rejects.toThrow(
      /^WhatsApp account or templates unavailable$/,
    );
    expect(request).toHaveBeenCalledTimes(count);
  });
});

describe('WhatsApp Business message transport', () => {
  it('addresses one unsaved number with the exact reviewed text', async () => {
    const { api, request } = harness(Response.json(receipt));
    expect(await api.send(account, recipient, plain)).toBe('ACCEPTED');
    expect(request).toHaveBeenCalledExactlyOnceWith(base + '10001/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + account.accessToken,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: 'text',
        text: { preview_url: false, body: plain.text },
      }),
      signal: expect.any(AbortSignal),
      redirect: 'error',
    });
  });
  it('sends a template by reference and supplies only the mapped body values', async () => {
    for (const parameters of [['Sam', 'ready'], []]) {
      const { api, request } = harness(
        Response.json({ messages: [{ id: 'wamid.ok' }] }),
      );
      const content = {
        type: 'template' as const,
        template: parameters.length
          ? template
          : { ...template, body: 'Order ready.' },
        parameters,
      };
      expect(await api.send(account, recipient, content)).toBe('ACCEPTED');
      const payload: unknown = JSON.parse(
        String(request.mock.calls[0]?.[1].body),
      );
      expect(payload).toEqual({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: 'template',
        template: {
          name: template.name,
          language: { code: 'en_US' },
          ...(parameters.length
            ? {
                components: [
                  {
                    type: 'body',
                    parameters: [
                      { type: 'text', text: 'Sam' },
                      { type: 'text', text: 'ready' },
                    ],
                  },
                ],
              }
            : {}),
        },
      });
    }
  });
  it('rejects a malformed path, recipient, mismatched parameters and access-token disclosure before sending', async () => {
    const { api, request } = harness();
    const bad = { ...account, phoneNumberId: '../other' };
    await expect(api.catalog(bad)).rejects.toThrow();
    expect(await api.send(bad, recipient, plain)).toBe('AUTH_ERROR');
    expect(await api.send(account, '1?' + recipient, plain)).toBe('REJECTED');
    expect(
      await api.send(account, recipient, {
        type: 'template',
        template,
        parameters: ['Sam'],
      }),
    ).toBe('REJECTED');
    expect(
      await api.send(account, recipient, {
        type: 'text',
        text: 'Token ' + account.accessToken,
      }),
    ).toBe('REJECTED');
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    [400, 131047, 'WINDOW_CLOSED'],
    [400, 132000, 'TEMPLATE_ERROR'],
    [400, 132015, 'TEMPLATE_ERROR'],
    [400, 130429, 'RATE_LIMITED'],
    [429, 4, 'RATE_LIMITED'],
    [400, 131048, 'RATE_LIMITED'],
    [403, 10, 'AUTH_ERROR'],
    [400, 190, 'AUTH_ERROR'],
    [400, 131026, 'REJECTED'],
    [503, 131000, 'UNKNOWN'],
    [408, 131000, 'UNKNOWN'],
  ] as const)(
    'maps HTTP %i with code %i to %s without retries',
    async (status, code, result) => {
      const { api, request } = harness(
        Response.json(
          { error: { code, message: account.accessToken } },
          { status },
        ),
      );
      expect(await api.send(account, recipient, plain)).toBe(result);
      expect(request).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    ['missing id', () => Response.json({ messages: [{}] })],
    ['invalid id', () => Response.json({ messages: [{ id: 'abc' }] })],
    [
      'wrong product',
      () => Response.json({ ...receipt, messaging_product: 'other' }),
    ],
    [
      'held',
      () =>
        Response.json({
          messages: [
            {
              id: 'wamid.pending',
              message_status: 'held_for_quality_assessment',
            },
          ],
        }),
    ],
    [
      'ambiguous receipt',
      () => Response.json({ ...receipt, error: { code: 190 } }),
    ],
    [
      'wrong contact',
      () => Response.json({ ...receipt, contacts: [{ input: '12025550100' }] }),
    ],
    [
      'multiple receipts',
      () =>
        Response.json({ messages: [...receipt.messages, ...receipt.messages] }),
    ],
    ['no data', () => new Response(null, { status: 204 })],
    [
      'oversized response',
      () => Response.json({ ...receipt, unrelated: 'a'.repeat(65536) }),
    ],
    ['invalid JSON', () => new Response('<html/>', { status: 400 })],
    [
      'network loss',
      () => {
        throw new Error(account.accessToken);
      },
    ],
  ] as const)(
    'records %s as unknown and never retries',
    async (_, response) => {
      const request = vi.fn(async () => response());
      expect(
        await new MetaWhatsApp(request).send(account, recipient, plain),
      ).toBe('UNKNOWN');
      expect(request).toHaveBeenCalledTimes(1);
    },
  );
});
