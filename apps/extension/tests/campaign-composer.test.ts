// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSelectors, type AdapterConfig } from '@assistant/contracts';
import { webcrypto } from 'node:crypto';
import { CampaignComposer } from '../src/content/whatsapp/campaign.js';
import {
  opaquePeerHash,
  type WebIdentityHint,
} from '../src/messaging/web-identity.js';

const phone = '12025550101';
const title = '+1 202 555 0101';
const text = 'Appointment #0002\n10 AM & 11 AM <test>';
const peer = phone + '@c.us';
const config: AdapterConfig = {
  profileId: 'fixture-profile',
  salt: 'fixture-salt-1234567890',
  enabled: true,
  selectors: { ...defaultSelectors, sendButtonWaitMs: 300 },
  duplicateWindowSeconds: 120,
};
let header: HTMLElement,
  list: HTMLElement,
  editor: HTMLElement,
  button: HTMLButtonElement;
let composer: CampaignComposer;
async function identifyAndStage(destination: string, message: string) {
  const state = await composer.identify(destination);
  return state === 'READY' ? composer.stage(destination, message) : state;
}
let click = vi.fn();
async function finish<T>(request: Promise<T>, elapsed = 1200) {
  await vi.advanceTimersByTimeAsync(elapsed);
  return request;
}
function append(value: string, id?: string, direction = 'out') {
  const row = document.createElement('div');
  row.className = 'message-' + direction;
  if (id) row.dataset.id = id;
  const body = document.createElement('span');
  body.dataset.testid = 'msg-text';
  body.textContent = value;
  row.append(body);
  list.append(row);
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  document.body.innerHTML =
    '<main id="main"><header><span data-testid="conversation-info-header-chat-title"></span></header><div role="application"></div><footer><div role="textbox" contenteditable="true"></div><button aria-label="Send"></button></footer></main>';
  header = document.querySelector('header span')!;
  header.textContent = header.title = title;
  list = document.querySelector('[role=application]')!;
  editor = document.querySelector('[role=textbox]')!;
  button = document.querySelector('button')!;
  click = vi.fn();
  button.addEventListener('click', click);
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: vi.fn((_command: string, _ui: boolean, value: string) => {
      editor.textContent = value;
      return true;
    }),
  });
  composer = new CampaignComposer(document, config, 400);
});
afterEach(() => {
  composer.dispose();
  Reflect.deleteProperty(document, 'execCommand');
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('reviewed campaign composer', () => {
  it('does not focus, type or send during the worker pause check', async () => {
    const focus = vi.spyOn(editor, 'focus');
    header.title = header.textContent = 'Paused contact';
    header.dataset.chatId = peer;
    append(text, 'true_' + peer + '_previous');
    expect(await finish(composer.identify(phone))).toBe('READY');
    expect(composer.identity()).toEqual({ id: peer, title: 'Paused contact' });
    expect(focus).not.toHaveBeenCalled();
    expect(await composer.commit()).toBe('BLOCKED');
    composer.dispose();
    expect(await composer.stage(phone, text)).toBe('BLOCKED');
    expect(editor.textContent).toBe('');
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });
  it.each([
    'no check',
    'changed phone',
    'new draft',
    'temporary title change',
    'replaced editor',
  ])(
    'requires the verified empty chat at insertion after %s',
    async (change) => {
      if (change !== 'no check')
        expect(await finish(composer.identify(phone))).toBe('READY');
      if (change === 'new draft') editor.textContent = 'My draft';
      if (change === 'temporary title change') {
        header.title = '+12025550102';
        header.title = title;
      }
      if (change === 'replaced editor')
        editor.replaceWith(editor.cloneNode(true));
      expect(
        await composer.stage(
          change === 'changed phone' ? '12025550102' : phone,
          text,
        ),
      ).toBe('BLOCKED');
      expect(editor.textContent).toBe(change === 'new draft' ? 'My draft' : '');
      expect(document.execCommand).not.toHaveBeenCalled();
      expect(await composer.commit()).toBe('BLOCKED');
    },
  );
  it('supports preflight on a hidden tab with an empty chat or a sidebar, never a dialog or draft', () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    expect(composer.preflight()).toBe('OK');
    editor.textContent = ' ';
    expect(composer.preflight()).toBe('DRAFT');
    document.body.innerHTML =
      '<aside id="pane-side"></aside><div role="dialog"></div>';
    expect(composer.preflight()).toBe('WAIT');
    document.querySelector('[role=dialog]')?.remove();
    expect(composer.preflight()).toBe('OK');
    document.body.replaceChildren();
    expect(composer.preflight()).toBe('WAIT');
  });
  it('waits through the splash and sidebar until the new conversation has mounted', () => {
    const main = document.querySelector('#main')!;
    const bar = document.querySelector('header')!;
    const footer = document.querySelector('footer')!;
    main.remove();
    main.replaceChildren();
    document.body.innerHTML = '<div role="progressbar">Starting WhatsApp</div>';
    expect(composer.preflight(true)).toBe('WAIT');
    document.body.innerHTML = '<aside id="pane-side"></aside>';
    expect(composer.preflight()).toBe('OK');
    expect(composer.preflight(true)).toBe('WAIT');
    document.body.append(main);
    main.append(footer);
    expect(composer.preflight(true)).toBe('WAIT');
    main.prepend(bar);
    expect(composer.preflight(true)).toBe('WAIT');
    footer.before(list);
    expect(composer.preflight(true)).toBe('OK');
    editor.textContent = 'Operator draft';
    expect(composer.preflight(true)).toBe('DRAFT');
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });
  it('requires the newly opened conversation to be visible before staging', () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    expect(composer.preflight()).toBe('OK');
    expect(composer.preflight(true)).toBe('WAIT');
  });
  it.each([true, false])(
    'finds the phone span after a toolbar tooltip (span has title: %s)',
    async (hasTitle) => {
      const search = document.createElement('button');
      search.title = 'Search';
      header.before(search);
      header.removeAttribute('data-testid');
      header.dir = 'auto';
      if (!hasTitle) header.removeAttribute('title');
      expect(composer.preflight(true)).toBe('OK');
      expect(await finish(identifyAndStage(phone, text))).toBe('READY');
      expect(composer.identity()?.title).toBe(title);
      expect(editor.textContent).toBe(text);
      expect(click).not.toHaveBeenCalled();
    },
  );
  it('matches international digits with directional marks, narrow spaces and nonbreaking hyphens', async () => {
    header.title = '\u200e+91 90000-01234\u200f';
    header.textContent = '\u2066+91\u202f90000\u201101234\u2069';
    expect(await finish(identifyAndStage('919000001234', text))).toBe('READY');
    expect(editor.textContent).toBe(text);
    expect(click).not.toHaveBeenCalled();
  });
  it('uses the conversation log when a higher-priority application wrapper includes the footer', async () => {
    const shell = document.createElement('div');
    shell.setAttribute('role', 'application');
    list.setAttribute('role', 'log');
    list.before(shell);
    shell.append(list, editor.closest('footer')!);
    expect(composer.preflight(true)).toBe('OK');
    expect(await finish(identifyAndStage(phone, text))).toBe('READY');
    click.mockImplementation(() => {
      editor.replaceChildren();
      append(text);
    });
    expect(await finish(composer.commit())).toBe('SENT');
    expect(click).toHaveBeenCalledOnce();
  });
  it('waits for a stable unsaved number and one separate commit, even without any earlier messages', async () => {
    header.textContent = header.title = 'Loading';
    setTimeout(() => {
      header.textContent = header.title = title;
    }, 120);
    click.mockImplementation(() => {
      editor.replaceChildren();
      setTimeout(() => append(text, 'true_' + peer + '_first'), 120);
    });
    expect(await finish(identifyAndStage(phone, text))).toBe('READY');
    expect(composer.identity()).toEqual({ title, id: title });
    expect(editor.textContent).toBe(text);
    expect(editor.children.length).toBe(0);
    expect(click).not.toHaveBeenCalled();
    const commit = composer.commit();
    expect(await composer.commit()).toBe('BLOCKED');
    expect(await finish(commit)).toBe('SENT');
    expect(composer.identity()).toBeNull();
    expect(await identifyAndStage(phone, text)).toBe('BLOCKED');
    expect(click).toHaveBeenCalledOnce();
  });
  it('provides the observed chat ID to the worker and accepts an exact appended public bubble', async () => {
    header.dataset.chatId = peer;
    const wrapper = document.createElement('span');
    wrapper.title = title;
    header.replaceWith(wrapper);
    wrapper.append(header);
    append('Old');
    click.mockImplementation(() => {
      editor.replaceChildren();
      append(text);
    });
    expect(await finish(identifyAndStage(phone, text))).toBe('READY');
    expect(composer.identity()).toEqual({ title, id: peer });
    expect(await finish(composer.commit())).toBe('SENT');
  });
  describe('saved contacts', () => {
    const name = 'Asha Rao';
    const otherPeer = '12025550102@c.us';
    beforeEach(() => {
      header.title = header.textContent = name;
    });
    it.each([
      '#main',
      '#main header',
      '#main header span',
      '#main [role="application"]',
    ])(
      'verifies the full phone ID on %s with no existing chat rows',
      async (selector) => {
        document.querySelector<HTMLElement>(selector)!.dataset.chatId = peer;
        expect(await finish(identifyAndStage(phone, text))).toBe('READY');
        expect(composer.identity()).toEqual({ title: name, id: peer });
        expect(editor.textContent).toBe(text);
        expect(click).not.toHaveBeenCalled();
      },
    );
    it('waits for the active conversation to establish the recipient and sends only the reviewed message', async () => {
      const id = phone + '@s.whatsapp.net';
      const staging = identifyAndStage(phone, text);
      await vi.advanceTimersByTimeAsync(150);
      expect(document.execCommand).not.toHaveBeenCalled();
      append('Earlier question', 'false_' + id + '_first', 'in');
      append('Earlier reply', 'true_' + id + '_second');
      expect(await finish(staging)).toBe('READY');
      expect(composer.identity()).toEqual({ title: name, id });
      expect(editor.textContent).toBe(text);
      expect(click).not.toHaveBeenCalled();
      click.mockImplementation(() => {
        editor.replaceChildren();
        append(text, 'true_' + id + '_third');
      });
      expect(await finish(composer.commit())).toBe('SENT');
      expect(await composer.commit()).toBe('BLOCKED');
      expect(click).toHaveBeenCalledOnce();
    });
    it.each([
      [
        'a different contact with the same name',
        () => append('Old', 'false_' + otherPeer + '_a', 'in'),
      ],
      [
        'an opaque ID that resembles the phone',
        () => append('Old', 'true_' + phone + '@lid_a'),
      ],
      [
        'a group ID containing the phone',
        () => append('Old', 'true_' + phone + '@g.us_a'),
      ],
      [
        'contradictory chat and message IDs',
        () => {
          list.dataset.chatId = peer;
          append('Old', 'false_' + otherPeer + '_a', 'in');
        },
      ],
      [
        'different peers in two visible messages',
        () => {
          append('Old', 'false_' + otherPeer + '_a', 'in');
          append('Recent', 'true_' + peer + '_b');
        },
      ],
      [
        'a message nested inside another bubble',
        () => {
          append('Outer text');
          append('Quoted text', 'true_' + peer + '_nested');
          list.firstElementChild!.append(list.lastElementChild!);
        },
      ],
      [
        'a quoted message preview',
        () => {
          append('Quoted text', 'false_' + peer + '_quoted', 'in');
          const quote = document.createElement('blockquote');
          quote.append(list.firstElementChild!);
          list.append(quote);
        },
      ],
      [
        'an invisible message',
        () => {
          append('Hidden', 'true_' + peer + '_old');
          list.firstElementChild!.setAttribute('hidden', '');
        },
      ],
      [
        'a status with a matching ID',
        () => {
          const status = document.createElement('span');
          status.setAttribute('role', 'status');
          status.dataset.chatId = peer;
          header.after(status);
        },
      ],
      [
        'a mismatched phone in the tooltip despite a matching chat ID',
        () => {
          header.dataset.chatId = peer;
          header.title = '+1 202 555 0102';
        },
      ],
    ] as const)('does not type or send for %s', async (_reason, setup) => {
      setup();
      expect(await finish(identifyAndStage(phone, text))).toBe('UNVERIFIED');
      expect(editor.textContent).toBe('');
      expect(document.execCommand).not.toHaveBeenCalled();
      expect(await composer.commit()).toBe('BLOCKED');
      expect(click).not.toHaveBeenCalled();
    });
    it('rechecks the message peer before clicking when the saved name has not changed', async () => {
      append('Earlier question', 'false_' + peer + '_a', 'in');
      expect(await finish(identifyAndStage(phone, text))).toBe('READY');
      list.firstElementChild!.setAttribute(
        'data-id',
        'false_' + otherPeer + '_b',
      );
      expect(composer.identity()).toBeNull();
      expect(await composer.commit()).toBe('BLOCKED');
      expect(click).not.toHaveBeenCalled();
    });
    describe('previously verified opaque peer', () => {
      const lid = '870135790@lid';
      const otherLid = '870135791@lid';
      const salt = 'af8b9ae0-db91-41c8-8873-1e0a005a0475';
      let hint: WebIdentityHint;
      let open = vi.fn();
      beforeEach(async () => {
        // The production digest is asynchronous Web Crypto. Use real
        // timers here so the digest and identification polling cooperate.
        vi.useRealTimers();
        vi.stubGlobal('crypto', webcrypto);
        hint = { salt, peerHash: await opaquePeerHash(salt, lid) };
        composer.dispose();
        composer = new CampaignComposer(
          document,
          { ...config, campaignOnly: true },
          450,
        );
        append('Earlier question', 'false_' + lid + '_first', 'in');
        open = vi.fn();
        header.addEventListener('click', open);
      });
      afterEach(() => {
        vi.unstubAllGlobals();
      });
      it('verifies a known opaque peer and sends once without opening Contact info', async () => {
        expect(await composer.identify(phone, hint)).toBe('READY');
        expect(composer.detail).toBe('KNOWN_PEER');
        expect(composer.identity()).toEqual({ title: name, id: lid });
        expect(open).not.toHaveBeenCalled();
        expect(document.execCommand).not.toHaveBeenCalled();
        expect(await composer.stage(phone, text)).toBe('READY');
        expect(composer.detail).toBe('KNOWN_PEER');
        click.mockImplementation(() => {
          editor.replaceChildren();
          append(text, 'true_' + lid + '_second');
        });
        expect(await composer.commit()).toBe('SENT');
        // Successful cached proof does not return fresh learning evidence.
        expect(composer.confirmedPeer).toBeUndefined();
        expect(await composer.commit()).toBe('BLOCKED');
        expect(click).toHaveBeenCalledOnce();
        expect(open).not.toHaveBeenCalled();
      });
      it('can use a known peer on the active pane without any historical message ID', async () => {
        list.replaceChildren();
        list.dataset.chatId = lid;
        expect(await composer.identify(phone, hint)).toBe('READY');
        expect(composer.detail).toBe('KNOWN_PEER');
        expect(composer.identity()).toEqual({ title: name, id: lid });
        expect(open).not.toHaveBeenCalled();
      });
      it.each([
        [
          'a different peer',
          () => {
            list.firstElementChild!.setAttribute(
              'data-id',
              'false_' + otherLid + '_first',
            );
          },
        ],
        [
          'a missing peer',
          () => {
            list.firstElementChild!.removeAttribute('data-id');
          },
        ],
        [
          'a saved label shaped like the known peer',
          () => {
            header.title = header.textContent = lid;
            list.firstElementChild!.removeAttribute('data-id');
          },
        ],
        [
          'a conflicting phone ID',
          () => {
            list.dataset.chatId = otherPeer;
          },
        ],
        [
          'a conflicting number in the chat title',
          () => {
            header.title = header.textContent = '+12025550102';
          },
        ],
        [
          'a group conversation',
          () => {
            list.dataset.chatId = '123@g.us';
          },
        ],
        [
          'a conflicting existing Contact info drawer',
          () => {
            const panel = document.createElement('aside');
            panel.dataset.testid = 'drawer-right';
            panel.innerHTML =
              '<header>Contact info</header><section><h2>Asha Rao</h2><span dir="auto">+12025550102</span></section>';
            document.body.append(panel);
          },
        ],
        [
          'a hidden old message',
          () => {
            list.firstElementChild!.setAttribute('hidden', '');
          },
        ],
      ] as const)(
        'does not authorize from cached proof for %s',
        async (_name, change) => {
          change();
          expect(await composer.identify(phone, hint)).toBe('UNVERIFIED');
          expect(composer.identity()).toBeNull();
          expect(await composer.stage(phone, text)).toBe('BLOCKED');
          expect(document.execCommand).not.toHaveBeenCalled();
          expect(await composer.commit()).toBe('BLOCKED');
          expect(click).not.toHaveBeenCalled();
        },
      );
      it('uses fresh Contact info when the fingerprint does not match', async () => {
        composer.dispose();
        composer = new CampaignComposer(
          document,
          { ...config, campaignOnly: true },
          1800,
        );
        list.firstElementChild!.setAttribute(
          'data-id',
          'false_' + otherLid + '_first',
        );
        header.addEventListener('click', () => {
          const panel = document.createElement('aside');
          panel.dataset.testid = 'drawer-right';
          panel.innerHTML =
            '<header>Contact info</header><section><h2>Asha Rao</h2><span dir="auto">+12025550101</span></section>';
          document.body.append(panel);
        });
        expect(await composer.identify(phone, hint)).toBe('READY');
        expect(composer.detail).toBe('CONTACT_INFO');
        expect(composer.identity()).toEqual({ title: name, id: otherLid });
        expect(open).toHaveBeenCalledOnce();
      });
      it('prefers fresh phone verification without opening a drawer even during a memory lookup', async () => {
        list.replaceChildren();
        header.title = header.textContent = title;
        expect(await composer.identify(phone, hint)).toBe('READY');
        expect(composer.detail).toBe('PHONE_TITLE');
        expect(open).not.toHaveBeenCalled();
        expect(await composer.stage(phone, text)).toBe('READY');
        click.mockImplementation(() => {
          editor.replaceChildren();
          append(text, 'true_' + otherLid + '_outgoing');
        });
        // A previously empty chat can learn a first peer only after the
        // direct visible phone and the fresh outgoing message are confirmed.
        expect(await composer.commit()).toBe('SENT');
        expect(composer.confirmedPeer).toBe(otherLid);
      });
      it.each(['before staging', 'before commit'])(
        'blocks a changed peer %s',
        async (phase) => {
          expect(await composer.identify(phone, hint)).toBe('READY');
          if (phase === 'before commit')
            expect(await composer.stage(phone, text)).toBe('READY');
          list.firstElementChild!.setAttribute(
            'data-id',
            'false_' + otherLid + '_first',
          );
          if (phase === 'before staging') {
            expect(await composer.stage(phone, text)).toBe('BLOCKED');
            expect(document.execCommand).not.toHaveBeenCalled();
          }
          expect(await composer.commit()).toBe('BLOCKED');
          expect(click).not.toHaveBeenCalled();
        },
      );
      it('blocks a temporary peer change restored before the click', async () => {
        expect(await composer.identify(phone, hint)).toBe('READY');
        expect(await composer.stage(phone, text)).toBe('READY');
        const row = list.firstElementChild!;
        row.setAttribute('data-id', 'false_' + otherLid + '_first');
        row.setAttribute('data-id', 'false_' + lid + '_first');
        expect(await composer.commit()).toBe('BLOCKED');
        expect(click).not.toHaveBeenCalled();
      });
    });
    describe('contact info for an opaque conversation ID', () => {
      const lid = '870135790@lid';
      let panel: HTMLElement, field: HTMLElement, label: HTMLElement;
      let open = vi.fn();
      beforeEach(() => {
        composer.dispose();
        composer = new CampaignComposer(
          document,
          { ...config, campaignOnly: true },
          2500,
        );
        append('Earlier question', 'false_' + lid + '_first', 'in');
        panel = document.createElement('aside');
        panel.dataset.testid = 'drawer-right';
        const heading = document.createElement('header');
        heading.textContent = 'Contact info';
        const section = document.createElement('section');
        label = document.createElement('h2');
        label.textContent = name;
        field = document.createElement('span');
        field.dir = 'ltr';
        field.textContent = title;
        section.append(label, field);
        panel.append(heading, section);
        open = vi.fn(() => document.body.append(panel));
        header.addEventListener('click', open);
      });
      // WhatsApp Business paints its Contact info button over the title.
      // Programmatic clicks on the label do not hit the sibling button.
      function businessHeader() {
        const bar = header.closest('header')!;
        bar.dataset.testid = 'conversation-header';
        const row = document.createElement('div');
        row.dataset.testid = 'conversation-info-header';
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.dataset.testid = 'conversation-info-header-button';
        trigger.title = 'Contact info';
        trigger.setAttribute('aria-label', 'Contact info');
        trigger.setAttribute('aria-disabled', 'false');
        const content = document.createElement('div');
        content.dataset.testid = 'conversation-info-header-content';
        header.replaceWith(row);
        content.append(header);
        row.append(trigger, content);
        const toolbar = document.createElement('button');
        toolbar.title = 'Add to list';
        bar.append(toolbar);
        header.removeEventListener('click', open);
        const unintended = vi.fn();
        header.addEventListener('click', unintended);
        toolbar.addEventListener('click', unintended);
        trigger.addEventListener('click', open);
        return { trigger, unintended };
      }
      it('opens the Business info button once before inserting the exact row into an empty chat', async () => {
        const { unintended } = businessHeader();
        list.replaceChildren();
        list.textContent =
          'Your business uses a secure service to manage this chat.';
        panel = document.createElement('div');
        panel.dataset.testid = 'drawer-right';
        panel.innerHTML =
          '<div data-testid="chat-info-drawer">' +
          '<header><button aria-label="Close"></button><div data-testid="contact-info-header"><h2><span>Contact info</span></h2></div><button aria-label="Edit"></button></header>' +
          '<section><div><div><span><div><div><span data-testid="contact-info-subtitle selectable-text" dir="auto"></span></div></div></span>' +
          '<div data-testid="contact-info-secondary-title"><span data-testid="selectable-text" dir="auto"></span></div></div></div>' +
          '<div data-testid="contact_info_common_groups_separator"></div></section></div>';
        panel.querySelector(
          '[data-testid~="contact-info-subtitle"]',
        )!.textContent = name;
        const staged = identifyAndStage(phone, text);
        await vi.advanceTimersByTimeAsync(1400);
        expect(open).toHaveBeenCalledOnce();
        expect(unintended).not.toHaveBeenCalled();
        expect(document.execCommand).not.toHaveBeenCalled();
        panel
          .querySelector('[data-testid="contact-info-secondary-title"] span')!
          .append(field);
        expect(await finish(staged)).toBe('READY');
        expect(composer.detail).toBe('CONTACT_INFO');
        expect(editor.textContent).toBe(text);
        expect(click).not.toHaveBeenCalled();
      });
      it.each([
        'wrong label',
        'disabled',
        'hidden',
        'duplicate',
        'outside',
        'menu',
      ] as const)(
        'does not click another control when the Business contact control is %s',
        async (failure) => {
          const { trigger, unintended } = businessHeader();
          if (failure === 'wrong label')
            trigger.setAttribute('aria-label', 'Voice call');
          if (failure === 'disabled')
            trigger.setAttribute('aria-disabled', 'true');
          if (failure === 'hidden') trigger.hidden = true;
          if (failure === 'duplicate') trigger.after(trigger.cloneNode(true));
          if (failure === 'outside') header.closest('header')!.append(trigger);
          if (failure === 'menu') trigger.setAttribute('aria-haspopup', 'menu');
          expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
            'UNVERIFIED',
          );
          expect(unintended).not.toHaveBeenCalled();
          expect(open).not.toHaveBeenCalled();
          expect(editor.textContent).toBe('');
          expect(click).not.toHaveBeenCalled();
        },
      );
      function plainPanel() {
        panel = document.createElement('div');
        panel.innerHTML = [
          '<div><button aria-label="Close"></button><span dir="auto"></span></div>',
          '<div><div><span dir="auto"></span></div><div></div></div>',
        ].join('');
        const caption = panel.querySelector('span')!;
        caption.textContent = '\u200eContact\u00a0info\u200f';
        label = panel.lastElementChild!.querySelector('span')!;
        label.textContent = name;
        field.textContent = '\u2066+1\u00a0202\u202f555 0101\u2069';
        panel.lastElementChild!.lastElementChild!.append(field);
      }
      it('verifies a split international number in a sectionless identity block with opaque theme rows', async () => {
        list.replaceChildren();
        list.dataset.testid = 'conversation-panel-messages';
        const main = list.closest('main')!;
        main.style.setProperty('--incoming-background', '#ffffff');
        main.style.setProperty('--outgoing-background', '#123456');
        const row = document.createElement('div');
        row.dataset.testid = 'conv-msg-1';
        const container = document.createElement('div');
        container.dataset.testid = 'msg-container';
        const bubble = document.createElement('div');
        bubble.style.backgroundColor = '#123456';
        const body = document.createElement('span');
        body.className = 'selectable-text copyable-text';
        body.textContent = 'Earlier reply';
        bubble.append(body);
        container.append(bubble);
        row.append(container);
        list.append(row);

        const profile = document.createElement('div');
        const line = document.createElement('div');
        const phoneText = document.createElement('span');
        phoneText.dir = 'auto';
        for (const part of ['\u2066+91\u00a0', '90000\u202f', '01234\u2069']) {
          const span = document.createElement('span');
          span.textContent = part;
          phoneText.append(span);
        }
        line.append(phoneText);
        profile.append(label, line);
        panel.querySelector('section')!.replaceWith(profile);
        expect(await finish(identifyAndStage('919000001234', text), 3000)).toBe(
          'READY',
        );
        expect(open).toHaveBeenCalledOnce();
        expect(document.execCommand).toHaveBeenCalledOnce();
        expect(editor.textContent).toBe(text);
        expect(click).not.toHaveBeenCalled();
      });
      it.each([
        [
          'a plain title bar and nested identity in an unmarked panel',
          plainPanel,
        ],
        [
          'a Contact info heading without a header element',
          () => {
            const section = panel.querySelector('section')!;
            panel = document.createElement('div');
            const caption = document.createElement('div');
            caption.setAttribute('role', 'heading');
            caption.textContent = 'Contact info';
            panel.append(caption, section);
          },
        ],
        [
          'a marked drawer with a Back icon before the title',
          () => {
            panel.querySelector('header')!.innerHTML =
              '<button><svg><title>Back</title></svg></button><span>Contact info</span>';
          },
        ],
        ['a plain adjacent phone label', () => field.removeAttribute('dir')],
        [
          'a dedicated phone field',
          () => {
            field.removeAttribute('dir');
            field.dataset.testid = 'contact-info-phone';
          },
        ],
        [
          'an edit icon next to the name',
          () => {
            const row = document.createElement('div');
            const edit = document.createElement('button');
            edit.setAttribute('aria-label', 'Edit contact');
            const icon = document.createElement('span');
            icon.dataset.icon = 'edit';
            edit.append(icon);
            label.replaceWith(row);
            row.append(label, edit);
          },
        ],
        [
          'a nonmodal contact drawer',
          () => {
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'false');
          },
        ],
        [
          'a fresh empty editor after the drawer opens',
          () => {
            header.addEventListener('click', () => {
              const previous = editor;
              editor = document.createElement('div');
              editor.setAttribute('role', 'textbox');
              editor.setAttribute('contenteditable', 'true');
              previous.replaceWith(editor);
            });
          },
        ],
      ] as const)(
        'verifies a single contact with %s',
        async (_reason, setup) => {
          setup();
          expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
            'READY',
          );
          expect(composer.identity()).toEqual({ title: name, id: lid });
          expect(open).toHaveBeenCalledOnce();
          expect(document.execCommand).toHaveBeenCalledOnce();
          expect(editor.textContent).toBe(text);
          expect(click).not.toHaveBeenCalled();
        },
      );
      it.each([
        [
          'a copy of the unmarked panel inside the chat',
          () => {
            plainPanel();
            open.mockImplementation(() => list.append(panel));
          },
        ],
        [
          'a heading and number inside the chat list',
          () => {
            plainPanel();
            open.mockImplementation(() => {
              const side = document.createElement('aside');
              side.id = 'pane-side';
              side.append(panel);
              document.body.append(side);
            });
          },
        ],
        [
          'a generic text block with no panel controls',
          () => {
            plainPanel();
            panel.querySelector('button')!.remove();
          },
        ],
        [
          'a different number under an unmarked Contact info title',
          () => {
            plainPanel();
            field.textContent = '+1 202 555 0102';
          },
        ],
        [
          'an unrelated dialog alongside the unmarked panel',
          () => {
            plainPanel();
            header.addEventListener('click', () => {
              const dialog = document.createElement('div');
              dialog.setAttribute('role', 'dialog');
              dialog.setAttribute('aria-label', 'Confirm');
              document.body.append(dialog);
            });
          },
        ],
        [
          'two different adjacent phone lines',
          () => {
            const second = document.createElement('span');
            second.dir = 'ltr';
            second.textContent = '+1 202 555 0102';
            field.after(second);
          },
        ],
        [
          'a phone in About below an unrelated row',
          () => {
            const unrelated = document.createElement('div');
            unrelated.textContent = 'Other details';
            const about = document.createElement('div');
            about.dataset.testid = 'contact-info-about';
            field.replaceWith(unrelated, about);
            about.append(field);
          },
        ],
        [
          'a phone link under About in a sectionless panel',
          () => {
            const profile = document.createElement('div');
            const heading = document.createElement('div');
            heading.textContent = 'About';
            const link = document.createElement('a');
            link.href = 'tel:+' + phone;
            link.textContent = title;
            profile.append(label, heading, link);
            panel.querySelector('section')!.replaceWith(profile);
          },
        ],
        [
          'a generic number in About when the contact phone is absent',
          () => {
            const profile = document.createElement('div');
            const heading = document.createElement('div');
            heading.textContent = 'About';
            const unrelated = document.createElement('span');
            unrelated.dataset.testid = 'phone-number';
            unrelated.textContent = title;
            profile.append(label, heading, unrelated);
            panel.querySelector('section')!.replaceWith(profile);
          },
        ],
        [
          'a modal dialog',
          () => {
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'true');
          },
        ],
        [
          'a second unrelated dialog',
          () => {
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'false');
            header.addEventListener('click', () => {
              const other = document.createElement('aside');
              other.setAttribute('role', 'dialog');
              document.body.append(other);
            });
          },
        ],
        [
          'a different peer with the same name as the drawer opens',
          () => {
            header.addEventListener('click', () => {
              list.firstElementChild!.setAttribute(
                'data-id',
                'false_870135791@lid_other',
              );
            });
          },
        ],
        [
          'a pre-populated hidden drawer becoming visible',
          () => {
            panel.hidden = true;
            document.body.append(panel);
            setTimeout(() => {
              panel.hidden = false;
            }, 1100);
          },
        ],
      ] as const)('never types or sends with %s', async (_reason, setup) => {
        setup();
        expect(await finish(identifyAndStage(phone, text), 3000)).not.toBe(
          'READY',
        );
        expect(editor.textContent).toBe('');
        expect(document.execCommand).not.toHaveBeenCalled();
        expect(await composer.commit()).toBe('BLOCKED');
        expect(click).not.toHaveBeenCalled();
      });
      it('preserves a manual draft typed while Contact info loads', async () => {
        header.addEventListener('click', () => {
          editor.textContent = 'Personal draft';
        });
        expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
          'BLOCKED',
        );
        expect(composer.blockedReason).toBe('WEB_DRAFT');
        expect(editor.textContent).toBe('Personal draft');
        expect(document.execCommand).not.toHaveBeenCalled();
        expect(await composer.commit()).toBe('BLOCKED');
        expect(click).not.toHaveBeenCalled();
      });
      it('uses the number beside the name in a separate contact section with no drawer marker', async () => {
        panel.removeAttribute('data-testid');
        const wrapper = document.createElement('div');
        field.replaceWith(wrapper);
        wrapper.append(field);
        const groups = document.createElement('section');
        groups.dataset.testid = 'groups-in-common';
        panel.append(groups);
        expect(await finish(identifyAndStage(phone, text), 3000)).toBe('READY');
        expect(composer.identity()).toEqual({ title: name, id: lid });
        expect(editor.textContent).toBe(text);
      });
      it('waits for a stable name, opens its contact info once and confirms a single outgoing message', async () => {
        const staging = identifyAndStage(phone, text);
        await vi.advanceTimersByTimeAsync(900);
        expect(open).not.toHaveBeenCalled();
        expect(document.execCommand).not.toHaveBeenCalled();
        expect(await finish(staging, 2100)).toBe('READY');
        expect(composer.identity()).toEqual({ title: name, id: lid });
        expect(editor.textContent).toBe(text);
        expect(click).not.toHaveBeenCalled();
        click.mockImplementation(() => {
          editor.replaceChildren();
          append(text, 'true_' + lid + '_second');
        });
        expect(await finish(composer.commit())).toBe('SENT');
        expect(await composer.commit()).toBe('BLOCKED');
        expect(open).toHaveBeenCalledOnce();
        expect(click).toHaveBeenCalledOnce();
      });
      describe('first outgoing message in a saved chat without a public peer', () => {
        beforeEach(() => {
          list.textContent = 'System notice';
        });
        it.each([peer, phone + '@s.whatsapp.net', lid])(
          'accepts a first peer %s only after the click with unchanged Contact info',
          async (first) => {
            expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
              'READY',
            );
            expect(composer.identity()).toEqual({ title: name, id: name });
            click.mockImplementation(() => {
              editor.replaceChildren();
              append(text, 'true_' + first + '_first');
            });
            expect(await finish(composer.commit())).toBe('SENT');
            expect(composer.confirmedPeer).toBe(
              first === lid ? lid : undefined,
            );
            expect(await composer.commit()).toBe('BLOCKED');
            expect(click).toHaveBeenCalledOnce();
            expect(document.execCommand).toHaveBeenCalledOnce();
          },
        );
        it('blocks a new peer before the click', async () => {
          expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
            'READY',
          );
          list.dataset.chatId = peer;
          expect(await composer.commit()).toBe('BLOCKED');
          expect(click).not.toHaveBeenCalled();
        });
        it.each([
          [
            'a conflicting first phone',
            () => append(text, 'true_' + otherPeer + '_first'),
          ],
          [
            'a different phone in the drawer',
            () => {
              field.textContent = '+1 202 555 0102';
              append(text, 'true_' + peer + '_first');
            },
          ],
          [
            'a replacement contact field',
            () => {
              field.replaceWith(field.cloneNode(true));
              append(text, 'true_' + peer + '_first');
            },
          ],
          [
            'a second peer while waiting for the bubble',
            () => {
              list.dataset.chatId = lid;
              setTimeout(() => {
                delete list.dataset.chatId;
                append(text, 'true_' + peer + '_first');
              }, 50);
            },
          ],
        ] as const)(
          'never confirms or retries with %s',
          async (_reason, change) => {
            expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
              'READY',
            );
            click.mockImplementation(() => {
              editor.replaceChildren();
              change();
            });
            expect(await finish(composer.commit())).toBe('UNKNOWN');
            expect(await composer.commit()).toBe('BLOCKED');
            expect(click).toHaveBeenCalledOnce();
          },
        );
      });
      it('reports when the saved contact has no verifiable phone field', async () => {
        field.remove();
        expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
          'UNVERIFIED',
        );
        expect(composer.unverifiedReason).toBe('WEB_NO_NUMBER');
        expect(open).toHaveBeenCalledOnce();
        expect(document.execCommand).not.toHaveBeenCalled();
        expect(click).not.toHaveBeenCalled();
      });
      it.each([
        'header',
        'message area',
        'visible replacement editor',
      ] as const)(
        'leaves an untouched unverified row after Contact info remounts the %s',
        async (part) => {
          field.remove();
          header.addEventListener('click', () => {
            if (part === 'header')
              header
                .closest('header')!
                .replaceWith(header.closest('header')!.cloneNode(true));
            if (part === 'message area') list.replaceWith(list.cloneNode(true));
            if (part === 'visible replacement editor') {
              const replacement = editor.cloneNode(true);
              editor.hidden = true;
              editor.after(replacement);
            }
          });
          expect(await finish(composer.identify(phone), 3000)).toBe(
            'UNVERIFIED',
          );
          expect(composer.identity()).toBeNull();
          expect(document.execCommand).not.toHaveBeenCalled();
          expect(click).not.toHaveBeenCalled();
          const next = new CampaignComposer(document, {
            ...config,
            campaignOnly: true,
          });
          expect(next.preflight()).toBe('OK');
          next.dispose();
        },
      );
      it.each([
        'wrapper only',
        'unrelated control',
        'unrelated text',
        'modal',
        'hidden draft',
        'two visible editors',
      ] as const)(
        'allows departure from the drawer layout only when the page is safe: %s',
        async (scenario) => {
          field.remove();
          open.mockImplementation(() => {
            const wrapper = document.createElement('div');
            wrapper.setAttribute('role', 'dialog');
            wrapper.append(panel);
            if (scenario === 'modal')
              wrapper.setAttribute('aria-modal', 'true');
            if (scenario === 'unrelated control') {
              const other = document.createElement('button');
              other.textContent = 'Confirm';
              wrapper.append(other);
            }
            if (scenario === 'unrelated text')
              wrapper.append('Confirm operation');
            document.body.append(wrapper);
            const replacement = editor.cloneNode(true);
            if (scenario !== 'two visible editors') editor.hidden = true;
            if (scenario === 'hidden draft')
              editor.textContent = 'Preserve this draft';
            editor.after(replacement);
          });
          const result = await finish(composer.identify(phone), 3000);
          const next = new CampaignComposer(document, {
            ...config,
            campaignOnly: true,
          });
          expect(next.preflight()).toBe(
            scenario === 'wrapper only'
              ? 'OK'
              : scenario === 'hidden draft'
                ? 'DRAFT'
                : 'WAIT',
          );
          expect(result).toBe(
            scenario === 'wrapper only' ? 'UNVERIFIED' : 'BLOCKED',
          );
          expect(next.preflight(true)).toBe('WAIT');
          expect(composer.identity()).toBeNull();
          expect(document.execCommand).not.toHaveBeenCalled();
          expect(click).not.toHaveBeenCalled();
          if (scenario === 'hidden draft')
            expect(editor.textContent).toBe('Preserve this draft');
          next.dispose();
        },
      );
      it('keeps checking for a late phone field and verifies it within the retry window', async () => {
        composer.dispose();
        composer = new CampaignComposer(document, {
          ...config,
          campaignOnly: true,
        });
        field.remove();
        const result = composer.identify(phone);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(open).toHaveBeenCalledOnce();
        expect(composer.identity()).toBeNull();
        panel.querySelector('section')!.append(field);
        await vi.advanceTimersByTimeAsync(300);
        expect(await result).toBe('READY');
        expect(composer.identity()).toEqual({ title: name, id: lid });
        expect(document.execCommand).not.toHaveBeenCalled();
        expect(click).not.toHaveBeenCalled();
      });
      it.each([
        'missing number',
        'hidden draft',
        'unrelated dialog',
        'ambiguous close',
      ] as const)(
        'recovers a drawer covering the composer only if safe: %s',
        async (scenario) => {
          composer.dispose();
          composer = new CampaignComposer(document, {
            ...config,
            campaignOnly: true,
          });
          field.textContent = 'Example company';
          panel.setAttribute('role', 'dialog');
          const close = document.createElement('button');
          close.setAttribute('aria-label', 'Close');
          panel.querySelector('header')!.prepend(close);
          const dismiss = vi.fn(() => {
            panel.remove();
            editor.hidden = false;
          });
          close.addEventListener('click', dismiss);
          if (scenario === 'ambiguous close')
            close.after(close.cloneNode(true));
          header.addEventListener('click', () => {
            editor.hidden = true;
            if (scenario === 'hidden draft') editor.textContent = 'Keep this';
            if (scenario === 'unrelated dialog') {
              const other = document.createElement('div');
              other.setAttribute('role', 'dialog');
              other.setAttribute('aria-label', 'Confirm');
              document.body.append(other);
            }
          });
          const result = composer.identify(phone);
          await vi.advanceTimersByTimeAsync(11_900);
          expect(dismiss).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(100);
          expect(await result).toBe(
            scenario === 'missing number' ? 'UNVERIFIED' : 'BLOCKED',
          );
          if (scenario === 'missing number') {
            expect(composer.unverifiedReason).toBe('WEB_NO_NUMBER');
            expect(composer.detail).toBe('PHONE_NOT_FOUND');
            expect(dismiss).toHaveBeenCalledOnce();
            const next = new CampaignComposer(document, {
              ...config,
              campaignOnly: true,
            });
            expect(next.preflight()).toBe('OK');
            next.dispose();
          } else {
            expect(dismiss).not.toHaveBeenCalled();
            expect(panel.isConnected).toBe(true);
            if (scenario === 'hidden draft')
              expect(editor.textContent).toBe('Keep this');
          }
          expect(document.execCommand).not.toHaveBeenCalled();
          expect(click).not.toHaveBeenCalled();
          expect(await composer.commit()).toBe('BLOCKED');
        },
      );
      it.each([
        [
          'the wrong number',
          () => {
            field.textContent = '+1 202 555 0102';
          },
        ],
        [
          'a different saved name',
          () => {
            label.textContent = 'Sam Lee';
          },
        ],
        [
          'a group drawer',
          () => {
            panel.querySelector('header')!.textContent = 'Group info';
          },
        ],
        [
          'the number in About',
          () => {
            field.dataset.testid = 'contact-info-about';
          },
        ],
        [
          'the number in a status',
          () => {
            field.setAttribute('role', 'status');
          },
        ],
        [
          'a hidden number',
          () => {
            field.hidden = true;
          },
        ],
        [
          'a link to a different number',
          () => {
            const link = document.createElement('a');
            link.href = 'tel:+12025550102';
            field.replaceWith(link);
            link.append(field);
          },
        ],
      ] as const)(
        'skips a newly opened drawer with %s',
        async (_reason, setup) => {
          setup();
          expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
            'UNVERIFIED',
          );
          expect(open).toHaveBeenCalledOnce();
          expect(document.execCommand).not.toHaveBeenCalled();
          expect(await composer.commit()).toBe('BLOCKED');
          expect(click).not.toHaveBeenCalled();
        },
      );
      it.each([
        ['an already open drawer', () => document.body.append(panel)],
        [
          'an already open unmarked panel',
          () => {
            plainPanel();
            document.body.append(panel);
          },
        ],
        [
          'a group chat',
          () => {
            list.dataset.chatId = '123@g.us';
          },
        ],
        [
          'a conflicting known phone',
          () => {
            list.dataset.chatId = otherPeer;
          },
        ],
      ] as const)(
        'does not try the contact drawer for %s',
        async (_reason, setup) => {
          setup();
          expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
            'UNVERIFIED',
          );
          expect(open).not.toHaveBeenCalled();
          expect(document.execCommand).not.toHaveBeenCalled();
          expect(await composer.commit()).toBe('BLOCKED');
          expect(click).not.toHaveBeenCalled();
        },
      );
      it.each([
        [
          'number changed',
          () => {
            field.textContent = '+1 202 555 0102';
          },
        ],
        ['drawer remounted', () => panel.replaceWith(panel.cloneNode(true))],
        ['drawer closed', () => panel.remove()],
      ] as const)(
        'blocks the pending send after contact info changed (%s)',
        async (_reason, change) => {
          expect(await finish(identifyAndStage(phone, text), 3000)).toBe(
            'READY',
          );
          change();
          expect(composer.identity()).toBeNull();
          expect(await composer.commit()).toBe('BLOCKED');
          expect(open).toHaveBeenCalledOnce();
          expect(click).not.toHaveBeenCalled();
        },
      );
    });
  });
  it.each([
    [
      'wrong visible number',
      () => {
        header.textContent = '+12025550102';
      },
    ],
    [
      'contact name',
      () => {
        header.title = header.textContent = 'Customer';
      },
    ],
    [
      'a matching number in a status beside a saved contact name',
      () => {
        header.title = header.textContent = 'Customer';
        const status = document.createElement('span');
        status.setAttribute('role', 'status');
        status.dir = 'auto';
        status.title = status.textContent = title;
        header.after(status);
      },
    ],
    [
      'a matching tooltip with no visible number',
      () => {
        header.textContent = '';
      },
    ],
    [
      'a conflicting fallback phone alongside the intended number',
      () => {
        header.removeAttribute('data-testid');
        header.dir = 'auto';
        const other = document.createElement('span');
        other.dir = 'auto';
        other.textContent = '+1 202 555 0102';
        header.before(other);
      },
    ],
    [
      'conflicting title',
      () => {
        header.title = '+12025550102';
      },
    ],
    [
      'hidden header',
      () => {
        header.hidden = true;
      },
    ],
    ['second phone title', () => header.after(header.cloneNode(true))],
    [
      'conflicting nested title',
      () => {
        const nested = document.createElement('span');
        nested.title = '+12025550102';
        nested.textContent = title;
        header.replaceChildren(nested);
      },
    ],
    [
      'different peer',
      () => {
        header.dataset.chatId = '12025550102@c.us';
      },
    ],
    [
      'mixed IDs',
      () => {
        header.dataset.chatId = peer;
        append('Old', 'true_123@lid_row');
      },
    ],
    ['group row', () => append('Old', 'true_123@g.us_row')],
    [
      'group title',
      () => {
        header.dataset.chatId = '123@g.us';
      },
    ],
    [
      'dialog',
      () => {
        document.body.insertAdjacentHTML(
          'beforeend',
          '<div role="dialog"></div>',
        );
      },
    ],
  ] as const)('does not insert on %s', async (_name, change) => {
    change();
    expect(await finish(identifyAndStage(phone, text))).toBe('UNVERIFIED');
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(await composer.commit()).toBe('BLOCKED');
  });
  it('refuses to adopt an existing draft even when its content matches', async () => {
    editor.textContent = text;
    expect(await finish(identifyAndStage(phone, text))).toBe('BLOCKED');
    expect(composer.blockedReason).toBe('WEB_DRAFT');
    expect(document.execCommand).not.toHaveBeenCalled();
  });
  it('reports a missing Send control separately when the exact draft was inserted', async () => {
    button.remove();
    expect(await finish(identifyAndStage(phone, text))).toBe('BLOCKED');
    expect(editor.textContent).toBe(text);
    expect(composer.blockedReason).toBe('WEB_CONTROL');
    expect(await composer.commit()).toBe('BLOCKED');
    expect(click).not.toHaveBeenCalled();
  });
  it('does not write if focus changed the destination', async () => {
    editor.addEventListener('focus', () => {
      header.title = header.textContent = '+12025550102';
    });
    expect(await finish(identifyAndStage(phone, text))).toBe('BLOCKED');
    expect(composer.blockedReason).toBe('WEB_CHANGED');
    expect(document.execCommand).not.toHaveBeenCalled();
  });
  it('does not send when the composer loses the reviewed line breaks', async () => {
    vi.mocked(document.execCommand).mockImplementation(() => {
      editor.textContent = text.replace('\n', '');
      return true;
    });
    expect(await finish(identifyAndStage(phone, text))).toBe('BLOCKED');
    expect(composer.blockedReason).toBe('WEB_INSERT');
    expect(await composer.commit()).toBe('BLOCKED');
    expect(click).not.toHaveBeenCalled();
  });
  it.each([
    [
      'changed peer',
      () => {
        header.dataset.chatId = '123@lid';
      },
    ],
    [
      'temporary edit',
      () => {
        editor.textContent = 'Manual';
        editor.textContent = text;
      },
    ],
    ['detached editor', () => editor.replaceWith(editor.cloneNode(true))],
    ['changed message panel', () => list.replaceWith(list.cloneNode(true))],
    [
      'hidden document',
      () => {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      },
    ],
    ['freeze', () => document.dispatchEvent(new Event('freeze'))],
    ['duplicate control', () => button.after(button.cloneNode(true))],
    [
      'disabled button',
      () => {
        button.disabled = true;
      },
    ],
    ['disposal', () => composer.dispose()],
  ] as const)('blocks a pending send on %s', async (_name, change) => {
    expect(await finish(identifyAndStage(phone, text))).toBe('READY');
    change();
    expect(await finish(composer.commit())).toBe('BLOCKED');
    expect(click).not.toHaveBeenCalled();
  });
  it.each([
    ['no new row', () => {}],
    ['same ID remounted', () => append(text, 'true_' + peer + '_old')],
    ['an incoming row', () => append(text, undefined, 'in')],
    ['another body', () => append('Another message')],
    [
      'chat change',
      () => {
        header.textContent = '+12025550102';
        append(text);
      },
    ],
    [
      'uncleared draft',
      () => {
        editor.textContent = text;
        append(text);
      },
    ],
  ] as const)(
    'records uncertainty without retry on %s',
    async (_name, change) => {
      append(text, 'true_' + peer + '_old');
      click.mockImplementation(() => {
        editor.replaceChildren();
        change();
      });
      expect(await finish(identifyAndStage(phone, text))).toBe('READY');
      expect(await finish(composer.commit())).toBe('UNKNOWN');
      expect(await composer.commit()).toBe('BLOCKED');
      expect(click).toHaveBeenCalledOnce();
    },
  );
  it('never retries a click that throws', async () => {
    const nativeClick = vi.spyOn(button, 'click').mockImplementation(() => {
      throw new Error('Interrupted');
    });
    expect(await finish(identifyAndStage(phone, text))).toBe('READY');
    expect(await composer.commit()).toBe('UNKNOWN');
    expect(await composer.commit()).toBe('BLOCKED');
    expect(nativeClick).toHaveBeenCalledOnce();
  });
});
