import { chromium, expect, test, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  xlsx,
  workbook,
  relationships,
} from '../apps/extension/tests/xlsx-fixture.js';

const origin = 'http://127.0.0.1:4174';
type SentMessage = { phone: string; text: string };
type Scenario =
  | 'slow'
  | 'saved'
  | 'details'
  | 'themed'
  | 'business'
  | 'business-pencil'
  | 'business-pencil-mismatch'
  | 'business-drawer'
  | 'business-drawer-mismatch'
  | 'business-drawer-verify'
  | 'paused'
  | 'missing-number'
  | 'missing-number-remount'
  | 'interrupt';

function editorScenario(scenario: Scenario) {
  const split = scenario.startsWith('business-drawer');
  return {
    scenario,
    pencil: split || scenario.startsWith('business-pencil'),
    split,
    mismatch: scenario.endsWith('-mismatch'),
    verifyOnly: scenario === 'business-drawer-verify',
  };
}

const fixture = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <style>
      #composer, #messages { white-space: pre-wrap; min-height: 32px; }
    </style>
  </head>
  <body>
    <div id="pane-side">Chats</div>
    <main id="main">
      <header><span data-testid="conversation-info-header-chat-title"></span></header>
      <div id="messages" role="application"></div>
      <footer>
        <div id="composer" role="textbox" contenteditable="true"></div>
        <button aria-label="Send" hidden>Send</button>
      </footer>
    </main>
  </body>
</html>`;

// Only clicking the visible Send button creates an outgoing bubble.
// The fixture never contacts a messaging API.
async function installChat(
  chat: Page,
  sent: SentMessage[],
  options: ReturnType<typeof editorScenario>,
) {
  const { scenario, pencil } = options;
  const prematureEdits: string[] = [];
  const displayedNumbers: string[] = [];
  await chat.exposeBinding('recordFixtureInfo', (_, phone: string) => {
    displayedNumbers.push(phone);
  });
  await chat.exposeBinding('recordPrematureEdit', (_, phone: string) => {
    prematureEdits.push(phone);
  });
  await chat.exposeBinding(
    'recordFixtureSend',
    async ({ frame }, message: SentMessage) => {
      expect(frame).toBe(chat.mainFrame());
      expect(new URL(frame.url()).origin).toBe(origin);
      if (pencil) {
        expect(displayedNumbers[sent.length]).toBe(message.phone);
        expect(
          await frame
            .locator(
              'input[aria-label="Phone"],[data-testid="save-contact-drawer"]',
            )
            .count(),
        ).toBe(0);
        expect(await frame.locator('#composer').innerText()).toBe(message.text);
      } else if (
        scenario === 'business' ||
        scenario === 'paused' ||
        scenario === 'missing-number' ||
        scenario === 'missing-number-remount'
      ) {
        expect(displayedNumbers[scenario === 'paused' ? 1 : sent.length]).toBe(
          message.phone,
        );
        await expect(
          frame.locator('[data-testid="contact-info-secondary-title"]'),
        ).toHaveText(
          message.phone === '12025550101'
            ? '+1 202 555 0101'
            : '+1 202 555 0102',
        );
        expect(await frame.locator('#composer').innerText()).toBe(message.text);
        expect(await frame.locator('#messages .message-out').count()).toBe(0);
      } else if (
        scenario === 'saved' ||
        scenario === 'details' ||
        scenario === 'themed'
      ) {
        expect(new URL(frame.url()).search).toBe('');
        expect(await frame.locator('#main header span').innerText()).toBe(
          message.phone === '12025550101' ? 'Asha Office' : 'Sam Home',
        );
        const previous = frame.locator('#messages > .message-in');
        if (scenario === 'saved') {
          expect(await previous.getAttribute('data-id')).toBe(
            'false_' + message.phone + '@c.us_PREVIOUS',
          );
        } else if (scenario === 'details') {
          expect(await previous.getAttribute('data-id')).toBeNull();
          expect(displayedNumbers[sent.length]).toBe(message.phone);
        } else {
          expect(
            await frame.locator('#messages [data-testid^="conv-msg-"]').count(),
          ).toBe(4);
          expect(
            await frame
              .locator('#messages :is(.message-in,.message-out,[data-id])')
              .count(),
          ).toBe(0);
          expect(displayedNumbers[sent.length]).toBe(message.phone);
          expect(await frame.locator('[data-fixture-phone]').innerText()).toBe(
            message.phone === '12025550101'
              ? '+1 202 555 0101'
              : '+1 202 555 0102',
          );
        }
      }
      sent.push(message);
    },
  );
  await chat.addInitScript((options) => {
    const { scenario, pencil, split, mismatch, verifyOnly } = options;
    window.addEventListener('DOMContentLoaded', () => {
      const phone = new URL(location.href).searchParams.get('phone');
      if (!phone) {
        if (scenario === 'paused') {
          // Only a saved name is available when the operator takes over.
          const title =
            document.querySelector<HTMLElement>('#main header span')!;
          title.title = title.textContent = 'Asha Office';
          return;
        }
        document.querySelector('#main')?.remove();
        return;
      }
      // The public deep link is consumed before the conversation mounts.
      history.replaceState(null, '', '/');
      const main = document.getElementById('main')!;
      const title = main.querySelector<HTMLElement>('header span')!;
      const composer = document.getElementById('composer')!;
      const send = document.querySelector<HTMLButtonElement>('footer button')!;
      const bridge = window as Window &
        typeof globalThis & {
          recordFixtureSend(message: SentMessage): Promise<void>;
          recordFixtureInfo(phone: string): Promise<void>;
          recordPrematureEdit(phone: string): Promise<void>;
        };
      const watchComposer = () => {
        const edits = new MutationObserver(() => {
          void bridge.recordPrematureEdit(phone);
        });
        edits.observe(composer, {
          childList: true,
          characterData: true,
          subtree: true,
        });
        return edits;
      };
      const messages = document.getElementById('messages')!;
      // This layout has no public message IDs or direction classes. The
      // adapter must recognize an outgoing bubble by its own theme color.
      const appendThemedMessage = (text: string) => {
        const row = document.createElement('div');
        row.dataset.testid = 'conv-msg-' + (messages.childElementCount + 1);
        const container = document.createElement('div');
        container.dataset.testid = 'msg-container';
        const bubble = document.createElement('div');
        bubble.style.backgroundColor = 'var(--outgoing-background)';
        const body = document.createElement('span');
        body.className = 'selectable-text copyable-text';
        body.textContent = text;
        bubble.append(body);
        container.append(bubble);
        row.append(container);
        messages.append(row);
      };
      if (
        pencil ||
        scenario === 'business' ||
        scenario === 'paused' ||
        scenario === 'missing-number' ||
        scenario === 'missing-number-remount'
      ) {
        // The button is painted over a separate title. Programmatic click()
        // on that title must not open the drawer in this reproduction.
        const first = phone !== '12025550102';
        title.title = title.textContent = first ? 'Asha Office' : 'Sam Home';
        const bar = title.closest('header')!;
        bar.dataset.testid = 'conversation-header';
        bar.innerHTML =
          '<div data-testid="conversation-info-header">' +
          '<button type="button" title="Contact info" aria-label="Contact info" aria-disabled="false" data-testid="conversation-info-header-button"></button>' +
          '<div data-testid="conversation-info-header-content"></div></div>' +
          '<button title="Add to list">Add to list</button><button title="Voice call">Call</button>';
        bar
          .querySelector('[data-testid="conversation-info-header-content"]')!
          .append(title);
        if (pencil && first) {
          const kind = document.createElement('span');
          kind.textContent = 'Business Account';
          title.after(kind);
        }
        messages.removeAttribute('role');
        messages.dataset.testid = 'conversation-panel-body';
        messages.textContent =
          'Your business uses a secure service to manage this chat.';
        const box = document.createElement('div');
        box.dataset.testid = 'compose-box';
        box.innerHTML =
          '<div data-testid="composer_contained_surface"><div data-testid="composer_input_line"></div><button>My reply</button></div>';
        composer.replaceWith(box);
        composer.dataset.testid = 'conversation-compose-box-input';
        composer.dataset.lexicalEditor = 'true';
        composer.innerHTML = '<p dir="auto"><br></p>';
        box
          .querySelector('[data-testid="composer_input_line"]')!
          .append(composer);
        const edits = watchComposer();
        const trigger = bar.querySelector('button')!;
        bar.addEventListener('click', (event) => {
          if (
            event.target !== trigger ||
            document.querySelector('[data-testid="drawer-right"]')
          ) {
            void bridge.recordPrematureEdit(phone);
            return;
          }
          const drawer = document.createElement('div');
          drawer.dataset.testid = 'drawer-right';
          drawer.innerHTML =
            '<span><div tabindex="-1"><span><div><div data-testid="chat-info-drawer">' +
            '<header><button aria-label="Close"></button><div data-testid="contact-info-header"><h2><span>Contact info</span></h2></div><button aria-label="Edit"></button></header>' +
            '<div><div><section><div><div><span><div><div><span dir="auto" data-testid="contact-info-subtitle selectable-text"></span></div></div></span>' +
            '<div data-testid="contact-info-secondary-title"><span dir="auto" data-testid="selectable-text"><span></span></span></div></div></div>' +
            '<div data-testid="contact_info_common_groups_separator"></div></section></div></div></div></div></span></div></span>';
          drawer.querySelector(
            '[data-testid~="contact-info-subtitle"]',
          )!.textContent = title.textContent;
          if (pencil && first) {
            const checkingOnly =
              verifyOnly && !sessionStorage.getItem('fixture-editor');
            // Two businesses share the same saved name. Only the editable
            // phone field distinguishes them. No contact may be modified.
            const forbidden = () => void bridge.recordPrematureEdit(phone);
            const record = (action: string) => {
              const key = 'fixture-editor';
              sessionStorage.setItem(
                key,
                (sessionStorage.getItem(key) ?? '') + action,
              );
            };
            drawer.querySelector(
              '[data-testid="contact-info-secondary-title"] span span',
            )!.textContent = 'Example Software';
            drawer
              .querySelector('section')!
              .insertAdjacentHTML(
                'afterend',
                '<div>Software company</div><section>Add notes about your customer.' +
                  '<button aria-label="Edit note"><span data-icon="pencil"></span></button></section>' +
                  '<section>This is a business account.</section>',
              );
            const notes = drawer.querySelector('[aria-label="Edit note"]')!;
            if (split) notes.setAttribute('aria-label', 'Edit');
            notes.addEventListener('click', forbidden);
            drawer
              .querySelector('[aria-label="Close"]')!
              .addEventListener('click', () => drawer.remove());
            const info = split
              ? drawer.querySelector<HTMLElement>(
                  '[data-testid="chat-info-drawer"]',
                )!
              : drawer;
            const edit = info.querySelector<HTMLButtonElement>(
              'header button[aria-label="Edit"]',
            )!;
            edit.type = 'button';
            if (split) {
              // The header pencil has only an Edit label, and the notes
              // pencil below it uses the same label.
              const wrapper = document.createElement('div');
              edit.replaceWith(wrapper);
              wrapper.append(edit);
              edit.setAttribute('aria-disabled', 'false');
              edit.innerHTML = '<div><span aria-hidden="true"></span></div>';
            } else {
              edit.setAttribute('aria-label', 'Edit contact');
              edit.innerHTML = '<span data-icon="pencil"></span>';
            }
            edit.addEventListener('click', () => {
              record('edit ');
              // In the observed layout the outer drawer persists, the phone
              // has its own form, and confirmation loads outside that form.
              const panel = document.createElement(split ? 'div' : 'aside');
              panel.dataset.testid = split
                ? 'save-contact-drawer'
                : 'drawer-right';
              const names =
                '<input aria-label="First name" value="Asha"><input aria-label="Last name" value="Office">';
              const fields = split
                ? '<form>' +
                  names +
                  '</form>' +
                  '<section><div>Country<button type="button" aria-label="Country">IN +91</button></div>' +
                  '<div>Phone<form><div aria-hidden="true"></div>' +
                  '<input dir="ltr" type="text" data-tab="3" aria-label="Phone number" data-testid="phone-number-input" aria-invalid="false">' +
                  '</form></div><div class="validation"></div></section>'
                : names +
                  '<div><button type="button" role="combobox" aria-label="Country">IN +91</button>' +
                  '<input aria-label="Phone" type="tel"><span class="validation"></span></div>';
              panel.innerHTML =
                '<header><button type="button" aria-label="Back"></button><h2>Edit contact</h2>' +
                '<button aria-label="Delete contact"></button></header>' +
                fields +
                '<button role="switch" aria-label="Sync contact to phone"></button>' +
                '<button aria-label="Save">Save</button>';
              const field = panel.querySelector<HTMLInputElement>(
                split
                  ? '[data-testid="phone-number-input"]'
                  : '[aria-label="Phone"]',
              )!;
              field.defaultValue = mismatch ? '90000 00002' : '90000 00001';
              panel.addEventListener('input', forbidden);
              panel.addEventListener('change', forbidden);
              panel.addEventListener('submit', (event) => {
                event.preventDefault();
                forbidden();
              });
              for (const button of panel.querySelectorAll(
                'button:not([aria-label="Back"])',
              ))
                button.addEventListener('click', forbidden);
              let confirmed = false;
              panel
                .querySelector('[aria-label="Back"]')!
                .addEventListener('click', () => {
                  record('back');
                  if (
                    [...panel.querySelectorAll('input')].some(
                      (input) => input.value !== input.defaultValue,
                    )
                  )
                    forbidden();
                  if (!confirmed) forbidden();
                  panel.replaceWith(info);
                  if (!mismatch && confirmed && !checkingOnly) {
                    void bridge.recordFixtureInfo(phone);
                    edits.disconnect();
                  }
                });
              info.replaceWith(panel);
              panel.querySelector('input')!.focus();
              setTimeout(() => {
                panel.querySelector('.validation')!.textContent =
                  'This phone number is on WhatsApp.';
                confirmed = true;
              }, 500);
            });
            document.body.append(drawer);
            return;
          }
          if (
            (scenario === 'missing-number' ||
              scenario === 'missing-number-remount') &&
            phone === '12025550101'
          ) {
            // WhatsApp Business can show company information instead of a
            // number, and the open panel can cover the empty message box.
            // The adapter must close only the Contact info panel it opened
            // before moving to the next reviewed phone link.
            drawer.setAttribute('role', 'dialog');
            drawer.setAttribute('aria-label', 'Contact info');
            drawer.querySelector(
              '[data-testid="contact-info-secondary-title"] span span',
            )!.textContent = 'Example Software';
            drawer
              .querySelector('button[aria-label="Close"]')!
              .addEventListener('click', () => {
                if (scenario === 'missing-number-remount') {
                  (
                    drawer.closest('[data-fixture-dialog-wrapper]') ?? drawer
                  ).remove();
                  composer.remove();
                } else {
                  drawer.remove();
                  composer.hidden = false;
                }
              });
            if (scenario === 'missing-number-remount') {
              // On a narrower Business layout, mounting Contact info can
              // replace parts of the chat while leaving its empty message
              // box visible. The new nodes never establish the recipient.
              const replacement = composer.cloneNode(true) as HTMLElement;
              composer.replaceWith(replacement);
              edits.observe(replacement, {
                childList: true,
                characterData: true,
                subtree: true,
              });
              bar.replaceWith(bar.cloneNode(true));
              messages.replaceWith(messages.cloneNode(true));
              // A second layout update can wrap the marked drawer in its
              // own nonmodal dialog and leave the previous empty editor
              // mounted but hidden alongside the replacement.
              setTimeout(() => {
                if (!drawer.isConnected || !replacement.isConnected) return;
                const wrapper = document.createElement('div');
                wrapper.dataset.fixtureDialogWrapper = '';
                wrapper.setAttribute('role', 'dialog');
                wrapper.setAttribute('aria-modal', 'false');
                const caption = drawer.querySelector('h2')!;
                caption.id = 'fixture-drawer-caption';
                wrapper.setAttribute('aria-labelledby', caption.id);
                drawer.removeAttribute('role');
                drawer.removeAttribute('aria-label');
                drawer.replaceWith(wrapper);
                wrapper.append(drawer);
                composer.id = 'stale-composer';
                composer.hidden = true;
                replacement.before(composer);
              }, 500);
            } else {
              composer.hidden = true;
            }
            send.addEventListener('click', () => {
              void bridge.recordPrematureEdit(phone);
            });
            document.body.append(drawer);
            return;
          }
          document.body.append(drawer);
          setTimeout(() => {
            drawer.querySelector(
              '[data-testid="contact-info-secondary-title"] span span',
            )!.textContent =
              phone === '12025550101' ? '+1 202 555 0101' : '+1 202 555 0102';
            void bridge.recordFixtureInfo(phone);
            // Watch a held chat until navigation, even if a draft is cleared again.
            if (scenario !== 'paused' || phone !== '12025550101')
              edits.disconnect();
          }, 450);
        });
      } else if (
        scenario === 'saved' ||
        scenario === 'details' ||
        scenario === 'themed'
      ) {
        title.title = title.textContent =
          phone === '12025550101' ? 'Asha Office' : 'Sam Home';
        const edits = watchComposer();
        const previous = document.createElement('div');
        previous.className = 'message-in';
        const body = document.createElement('span');
        body.dataset.testid = 'msg-text';
        body.textContent = 'Earlier conversation';
        previous.append(body);
        if (scenario === 'saved') {
          // The name and editor appear before the identifying history row.
          previous.dataset.id = 'false_' + phone + '@c.us_PREVIOUS';
          setTimeout(() => {
            messages.append(previous);
            edits.disconnect();
          }, 800);
        } else {
          // In this layout only the new Contact info drawer displays a phone.
          const themed = scenario === 'themed';
          if (themed) {
            messages.dataset.testid = 'conversation-panel-messages';
            messages.removeAttribute('role');
            main.style.setProperty('--incoming-background', '#202c33');
            main.style.setProperty('--outgoing-background', '#005c4b');
            for (let i = 1; i <= 4; i++)
              appendThemedMessage('Previous outgoing message ' + i);
          } else {
            previous.dataset.testid = 'conv-msg-1';
            messages.append(previous);
          }
          title.addEventListener(
            'click',
            () => {
              const plain = themed && phone === '12025550102';
              const drawer = document.createElement(plain ? 'div' : 'aside');
              const heading = document.createElement(plain ? 'div' : 'header');
              const info = document.createElement(themed ? 'div' : 'section');
              const name = document.createElement('h2');
              name.textContent = title.textContent;
              info.append(name);
              let phoneSlot = info;
              if (themed) {
                // A separate contact pane without a section or drawer marker.
                const caption = document.createElement(plain ? 'span' : 'h2');
                if (plain) {
                  const close = document.createElement('button');
                  close.setAttribute('aria-label', 'Close');
                  heading.append(close);
                  caption.dir = 'auto';
                }
                caption.textContent = plain
                  ? '\u200eContact\u00a0info\u200f'
                  : 'Contact info';
                heading.append(caption);
                const wrapper = document.createElement('div');
                phoneSlot = document.createElement('div');
                info.append(phoneSlot);
                wrapper.append(info);
                drawer.append(heading, wrapper);
              } else {
                drawer.dataset.testid = 'drawer-right';
                heading.textContent = 'Contact info';
                drawer.append(heading, info);
              }
              document.body.append(drawer);
              setTimeout(() => {
                const display = document.createElement('span');
                display.dataset.fixturePhone = '';
                display.dir = themed ? 'auto' : 'ltr';
                display.textContent =
                  phone === '12025550101'
                    ? '+1 202 555 0101'
                    : '+1 202 555 0102';
                phoneSlot.append(display);
                void bridge.recordFixtureInfo(phone);
                edits.disconnect();
              }, 700);
            },
            { once: true },
          );
        }
      } else if (scenario === 'slow' && phone === '12025550101') {
        const side = document.getElementById('pane-side')!;
        document.body.replaceChildren(document.createElement('progress'));
        setTimeout(() => document.body.replaceChildren(side), 800);

        const toolbar = document.createElement('button');
        toolbar.title = toolbar.textContent = 'Search';
        const wrapper = document.createElement('div');
        title.replaceWith(toolbar, wrapper);
        wrapper.append(title);
        title.removeAttribute('data-testid');
        title.dir = 'auto';
        title.textContent = 'Opening chat…';
        // Even with an empty editor, the destination isn't proved until its
        // full number appears. Catch edits even if later cleared before Send.
        const edits = watchComposer();
        // Exercise the previous 12-second staging timeout on just one row.
        setTimeout(() => {
          document.body.append(main);
          setTimeout(() => {
            title.title = title.textContent = '+1 202 555 0101';
            edits.disconnect();
          }, 800);
        }, 14000);
      } else {
        title.title = title.textContent = '+' + phone;
      }
      composer.addEventListener('paste', (event) => {
        event.preventDefault();
        composer.textContent = event.clipboardData?.getData('text/plain') ?? '';
        composer.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
      composer.addEventListener('input', () => {
        send.hidden = !composer.textContent;
      });
      send.addEventListener('click', async () => {
        const text = composer.innerText;
        await bridge.recordFixtureSend({ phone, text });
        if (scenario === 'themed') {
          appendThemedMessage(text);
        } else {
          const bubble = document.createElement('div');
          bubble.className = 'message-out';
          if (scenario === 'details') bubble.dataset.testid = 'conv-msg-2';
          else bubble.dataset.id = 'true_' + phone + '@c.us_FIXTURE';
          const body = document.createElement('span');
          body.dataset.testid = 'msg-text';
          body.textContent = text;
          bubble.append(body);
          messages.append(bubble);
        }
        composer.replaceChildren();
        composer.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
    });
  }, options);
  return prematureEdits;
}

test('one reviewed Web start waits for a slow chat and sends each unsaved recipient their exact row only once', () =>
  runCampaign('slow'));
test('saved names wait for the active chat phone ID before each exact spreadsheet message is sent once', () =>
  runCampaign('saved'));
test('saved contacts with opaque rows wait for each matching number in Contact info', () =>
  runCampaign('details'));
test('saved contacts with theme-only outgoing rows wait for a delayed number in an unmarked Contact info panel', () =>
  runCampaign('themed'));
test('Business sibling button opens the real identity layout before the first draft in each empty conversation', () =>
  runCampaign('business'));
test('Business pencil reads the confirmed country and phone, returns without editing, then sends the exact workbook rows', () =>
  runCampaign('business-pencil'));
test('Business pencil rejects a different number behind the same saved name without drafting and continues to the next row', () =>
  runCampaign('business-pencil-mismatch'));
test('Business drawer reads the separately confirmed phone and sends the exact reviewed rows once', () =>
  runCampaign('business-drawer'));
test('Business drawer skips a hidden wrong number without drafting and sends the next reviewed row', () =>
  runCampaign('business-drawer-mismatch'));
test('Business verification only reads the first contact, then a separate Start rechecks it before sending', () =>
  runCampaign('business-drawer-verify'));
test('a paused saved contact receives no draft and the next reviewed row sends once across a restart', () =>
  runCampaign('paused'));
test('a Business contact without a visible number is skipped before continuing with the next reviewed row', () =>
  runCampaign('missing-number'));
test('a Business contact whose chat remounts with an empty composer and no visible number is skipped without stopping the batch', () =>
  runCampaign('missing-number-remount'));
test('an operator interaction between rows prevents the next navigation', () =>
  runCampaign('interrupt'));

test('a previously verified visible peer can send again with no phone field, while other unverified contacts are skipped', async () => {
  const extensionPath = resolve('apps/extension/dist-fixture');
  const browserPath = resolve('.browser-cache/chrome-win64/chrome.exe');
  const executablePath =
    process.env.CHROMIUM_EXECUTABLE_PATH ??
    (process.platform === 'win32' && existsSync(browserPath)
      ? browserPath
      : undefined);
  const context = await chromium.launchPersistentContext('', {
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    headless: true,
    args: [
      '--disable-extensions-except=' + extensionPath,
      '--load-extension=' + extensionPath,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
  try {
    const opened: string[] = [];
    const unexpected: string[] = [];
    const panels: string[] = [];
    const prematureEdits: string[] = [];
    const sent: SentMessage[] = [];
    await context.route(/^https?:\/\//, (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        unexpected.push(url.origin);
        return route.abort();
      }
      if (!route.request().isNavigationRequest())
        return route.fulfill({ status: 204 });
      if (url.pathname !== '/') opened.push(url.pathname + url.search);
      return route.fulfill({ contentType: 'text/html', body: fixture });
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    const chat = await context.newPage();
    await chat.exposeBinding('recordIdentityPanel', (_, phone: string) => {
      panels.push(phone);
    });
    await chat.exposeBinding(
      'recordIdentityPrematureEdit',
      (_, phone: string) => {
        prematureEdits.push(phone);
      },
    );
    await chat.exposeBinding(
      'recordIdentitySend',
      async ({ frame }, message: SentMessage) => {
        expect(frame).toBe(chat.mainFrame());
        expect(new URL(frame.url()).origin).toBe(origin);
        expect(await frame.locator('#composer').innerText()).toBe(message.text);
        expect(await frame.locator('#messages .message-out').count()).toBe(0);
        sent.push(message);
      },
    );
    await chat.addInitScript(() => {
      window.addEventListener('DOMContentLoaded', () => {
        const phone = new URL(location.href).searchParams.get('phone');
        if (!phone) {
          document.querySelector('#main')?.remove();
          return;
        }
        history.replaceState(null, '', '/');
        const visitKey = 'fixture-visits:' + phone;
        const visit = Number(sessionStorage.getItem(visitKey) ?? '0');
        sessionStorage.setItem(visitKey, String(visit + 1));
        const known = phone === '12025550101';
        const direct = phone === '12025550103';
        const hasPhoneField = known && visit === 0;
        // Two different numbers can appear with the same saved name.
        // One rejected row even presents the already learned opaque ID.
        const peer = direct
          ? phone + '@c.us'
          : known || phone === '12025550104'
            ? '887766554433221@lid'
            : '998877665544332@lid';
        const main = document.getElementById('main')!;
        const title = main.querySelector<HTMLElement>('header span')!;
        const messages = document.getElementById('messages')!;
        const composer = document.getElementById('composer')!;
        const send = main.querySelector<HTMLButtonElement>('footer button')!;
        const bridge = window as Window &
          typeof globalThis & {
            recordIdentityPanel(phone: string): Promise<void>;
            recordIdentityPrematureEdit(phone: string): Promise<void>;
            recordIdentitySend(message: SentMessage): Promise<void>;
          };
        title.title = title.textContent = direct ? '+' + phone : 'Asha Office';
        main.dataset.chatId = peer;
        const previous = document.createElement('div');
        previous.className = 'message-in';
        previous.dataset.id = 'false_' + peer + '_PREVIOUS';
        const previousText = document.createElement('span');
        previousText.dataset.testid = 'msg-text';
        previousText.textContent = 'Earlier conversation';
        previous.append(previousText);
        messages.append(previous);

        let mayInsert = direct || (known && !hasPhoneField);
        new MutationObserver(() => {
          if (!mayInsert) void bridge.recordIdentityPrematureEdit(phone);
        }).observe(composer, {
          childList: true,
          characterData: true,
          subtree: true,
        });
        if (!direct) {
          title.addEventListener(
            'click',
            () => {
              const drawer = document.createElement('aside');
              drawer.dataset.testid = 'drawer-right';
              const heading = document.createElement('header');
              heading.textContent = 'Contact info';
              const info = document.createElement('section');
              const name = document.createElement('h2');
              name.textContent = title.textContent;
              info.append(name);
              drawer.append(heading, info);
              document.body.append(drawer);
              void bridge.recordIdentityPanel(phone);
              if (hasPhoneField) {
                setTimeout(() => {
                  const number = document.createElement('span');
                  number.dir = 'ltr';
                  number.textContent = '+1 202 555 0101';
                  info.append(number);
                  mayInsert = true;
                }, 450);
              }
            },
            { once: true },
          );
        }
        composer.addEventListener('paste', (event) => {
          event.preventDefault();
          composer.textContent =
            event.clipboardData?.getData('text/plain') ?? '';
          composer.dispatchEvent(new InputEvent('input', { bubbles: true }));
        });
        composer.addEventListener('input', () => {
          send.hidden = !composer.textContent;
        });
        send.addEventListener('click', async () => {
          const text = composer.innerText;
          await bridge.recordIdentitySend({ phone, text });
          const bubble = document.createElement('div');
          bubble.className = 'message-out';
          bubble.dataset.id = 'true_' + peer + '_FIXTURE';
          const body = document.createElement('span');
          body.dataset.testid = 'msg-text';
          body.textContent = text;
          bubble.append(body);
          messages.append(bubble);
          composer.replaceChildren();
          composer.dispatchEvent(new InputEvent('input', { bubbles: true }));
        });
      });
    });

    await chat.goto(origin);
    await expect(chat.locator('#pane-side')).toBeVisible();
    const page = await context.newPage();
    const url = 'chrome-extension://' + id + '/options.html?campaigns';
    const first = {
      phone: '12025550101',
      text: 'Your original pickup window is available.',
    };
    const followup = {
      phone: first.phone,
      text: 'Your updated pickup window is available.',
    };
    const other = { phone: '12025550103', text: 'Your parcel is on its way.' };
    const rows = [
      followup,
      { phone: '12025550102', text: 'Unverified peer must not receive this.' },
      {
        phone: '12025550104',
        text: 'Wrong-number peer must not receive this.',
      },
      other,
    ];
    const submit = async (data: SentMessage[]) => {
      await page.bringToFront();
      await page.goto(url);
      await page
        .getByRole('button', { name: 'WhatsApp Web', exact: true })
        .click();
      await page.getByLabel('Upload Excel or CSV').setInputFiles({
        name: 'Approved contact updates.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          [
            'Mobile Number,Consent,Message',
            ...data.map(({ phone, text }) => phone + ',Yes,' + text),
          ].join('\r\n'),
        ),
      });
      await expect(
        page.getByRole('combobox', { name: /^Message column/ }),
      ).toHaveValue('2');
      await page.getByRole('checkbox', { name: /^I reviewed/ }).check();
      const start = page.getByRole('button', { name: /^Start campaign/ });
      await expect(start).toBeEnabled();
      await start.click();
    };
    const completed = () =>
      expect(
        page.getByRole('heading', { name: 'Completed', exact: true }),
      ).toBeVisible({ timeout: 60000 });
    await submit([first]);
    await completed();
    expect(panels).toEqual([first.phone]);
    expect(sent).toEqual([first]);
    await submit(rows);
    await completed();
    const preview = page.getByRole('region', { name: 'Campaign preview' });
    await expect(
      preview.getByText('Sent in WhatsApp Web', { exact: true }),
    ).toHaveCount(2);
    await expect(
      preview.getByText(/^(?:Contact number unavailable|Unverified number)$/),
    ).toHaveCount(2);
    expect(panels).toEqual([first.phone, '12025550102', '12025550104']);
    expect(sent).toEqual([first, followup, other]);
    expect(prematureEdits).toEqual([]);
    expect(opened).toEqual(
      [first, ...rows].map(({ phone }) => '/send?phone=' + phone),
    );

    const options = await context.newPage();
    await options.goto('chrome-extension://' + id + '/options.html');
    await options
      .getByText('Copy structural diagnostic report', { exact: true })
      .click();
    const report = options.getByRole('textbox', {
      name: 'Structural diagnostic report',
      exact: true,
    });
    await expect
      .poll(async () => {
        const parsed = JSON.parse(await report.inputValue()) as {
          webCampaign?: { row: number; code: string; detail: string }[];
        };
        return parsed.webCampaign?.find(({ row }) => row === 2);
      })
      .toEqual({ row: 2, code: 'WEB_SENT', detail: 'KNOWN_PEER' });
    await options.close();

    // Different text was sent for the learned contact, but an exact
    // previously attempted update still cannot be replayed.
    await submit([followup, other]);
    await expect(
      preview.getByText('Prior attempt', { exact: true }),
    ).toHaveCount(2);
    await expect(
      page.getByRole('button', { name: /^Start campaign/ }),
    ).toHaveCount(0);
    expect(sent).toEqual([first, followup, other]);
    expect(opened).toHaveLength(5);
    const storage = await page.evaluate(async () =>
      JSON.stringify([
        await chrome.storage.local.get(null),
        await chrome.storage.session.get(null),
      ]),
    );
    expect(storage).not.toMatch(
      /1202555010|887766554433221|998877665544332|pickup window|parcel is on its way/,
    );
    expect(unexpected).toEqual([]);
  } finally {
    await context.close();
  }
});

async function runCampaign(scenario: Scenario) {
  const interrupt = scenario === 'interrupt';
  const paused = scenario === 'paused';
  const options = editorScenario(scenario);
  const { mismatch, pencil, verifyOnly } = options;
  const remount = scenario === 'missing-number-remount';
  const missing = scenario === 'missing-number' || remount;
  const skippedNumber =
    remount || mismatch
      ? /^(?:Contact number unavailable|Unverified number)$/
      : 'Contact number unavailable';
  const skippedFirst = paused || missing || mismatch;
  const saved =
    pencil ||
    skippedFirst ||
    scenario === 'saved' ||
    scenario === 'details' ||
    scenario === 'themed' ||
    scenario === 'business';
  const extensionPath = resolve(
    pencil
      ? 'apps/extension/dist-business-fixture'
      : 'apps/extension/dist-fixture',
  );
  const browserPath = resolve('.browser-cache/chrome-win64/chrome.exe');
  const executablePath =
    process.env.CHROMIUM_EXECUTABLE_PATH ??
    (process.platform === 'win32' && existsSync(browserPath)
      ? browserPath
      : undefined);
  const context = await chromium.launchPersistentContext('', {
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    headless: true,
    args: [
      '--disable-extensions-except=' + extensionPath,
      '--load-extension=' + extensionPath,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
  try {
    const opened: string[] = [];
    const unexpected: string[] = [];
    const sent: SentMessage[] = [];
    await context.route(/^https?:\/\//, (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        unexpected.push(url.origin);
        return route.abort();
      }
      if (!route.request().isNavigationRequest())
        return route.fulfill({ status: 204 });
      if (url.pathname !== '/') opened.push(url.pathname + url.search);
      return route.fulfill({ contentType: 'text/html', body: fixture });
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    const chat = await context.newPage();
    const prematureEdits = await installChat(chat, sent, options);
    await chat.goto(origin);
    await expect(chat.locator('#pane-side')).toBeVisible();

    const workspace = scenario === 'slow' ? await context.newPage() : null;
    if (workspace) {
      await workspace.goto('chrome-extension://' + id + '/sidepanel.html');
      await expect(
        workspace.getByRole('button', { name: 'Reconnect WhatsApp' }),
      ).toBeVisible();
    }
    const page = await context.newPage();
    if (paused) {
      await page.goto('chrome-extension://' + id + '/options.html');
      await page.getByRole('radio', { name: /^Auto-reply/ }).check();
      await page
        .getByRole('checkbox', {
          name: /^Allow automatic sending without review/,
        })
        .check();
      await page.getByRole('button', { name: 'Save changes' }).click();
      await expect(
        page.getByText('Settings saved', { exact: true }),
      ).toBeVisible();
      await page.goto('chrome-extension://' + id + '/sidepanel.html');
      await expect(
        page.getByRole('heading', { name: 'Asha Office' }),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Pause auto-reply for this chat' })
        .click();
      await expect(
        page.getByText('Auto-reply paused for this chat'),
      ).toBeVisible();
    }
    await page.goto('chrome-extension://' + id + '/options.html?campaigns');
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' });
    const preview = page.getByRole('region', { name: 'Campaign preview' });
    const reviewed = page.getByRole('checkbox', { name: /^I reviewed/ });
    const start = button(/^Start campaign/);
    const textA = 'Hi Asha, pickup is available.\nPlease use desk A.';
    const textB = 'Hi Sam, your order is on its way. 📦';
    const firstNumber = pencil ? '+91 90000 00001' : '+1 202 555 0101';
    const firstPhone = firstNumber.replace(/\D/gu, '');
    const rows = [
      ['Name', 'Mobile Number', 'Consent', 'Message'],
      ['Asha', firstNumber, 'Yes', textA],
      ['Sam', '12025550102', 'Yes', textB],
      ['Nia', '12025550103', 'No', 'Do not send this.'],
      ['Sam', '+12025550102', 'Yes', textB],
    ];
    // The saved-contact workbook contains only Mobile Number, Message and
    // Consent. There is no spreadsheet name for the adapter to match.
    const sheet = saved ? rows.map((row) => [row[1]!, row[3]!, row[2]!]) : rows;
    const excel = xlsx({
      'xl/workbook.xml': workbook,
      'xl/_rels/workbook.xml.rels': relationships,
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData>' +
        sheet
          .map(
            (row, i) =>
              `<row r="${i + 1}">` +
              row
                .map(
                  (cell, j) =>
                    `<c r="${'ABCD'[j]}${i + 1}" t="inlineStr"><is><t>${cell}</t></is></c>`,
                )
                .join('') +
              '</row>',
          )
          .join('') +
        '</sheetData></worksheet>',
    });
    const upload = async (format: 'xlsx' | 'csv') => {
      await button('WhatsApp Web').click();
      await page.getByLabel('Upload Excel or CSV').setInputFiles(
        format === 'xlsx'
          ? {
              name: excel.name,
              mimeType:
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              buffer: Buffer.from(await excel.arrayBuffer()),
            }
          : {
              name: 'First contact.csv',
              mimeType: 'text/csv',
              buffer: Buffer.from(
                [
                  'Name,Mobile Number,Consent,Message',
                  'Asha,' + firstNumber + ',Yes,"' + textA + '"',
                  'Sam,12025550102,Yes,"' + textB + '"',
                  'Nia,12025550103,No,Do not send this.',
                  'Sam,+12025550102,Yes,"' + textB + '"',
                ].join('\r\n'),
              ),
            },
      );
      await expect(
        page.getByRole('combobox', { name: /^Message column/ }),
      ).toHaveValue(format === 'xlsx' && saved ? '1' : '3');
      await expect(
        preview.getByText('No consent', { exact: true }),
      ).toBeVisible();
      await expect(
        preview.getByText('Duplicate', { exact: true }),
      ).toBeVisible();
      await expect(reviewed).not.toBeChecked();
      await expect(start).toBeDisabled();
      if (verifyOnly)
        await expect(button('Test contact verification')).toBeDisabled();
      if (interrupt)
        await page.getByLabel('Time between requests').selectOption('5');
      await reviewed.check();
      await expect(start).toBeEnabled();
    };
    await upload('xlsx');
    expect(opened).toEqual([]);
    expect(sent).toEqual([]);
    if (verifyOnly) {
      await button('Test contact verification').click();
      await expect(
        page.getByText(
          'Number verified via Edit contact. No message was sent.',
        ),
      ).toBeVisible({ timeout: 20000 });
      await expect(start).toBeEnabled();
      expect(opened).toEqual(['/send?phone=' + firstPhone]);
      expect(
        await chat.evaluate(() => sessionStorage.getItem('fixture-editor')),
      ).toBe('edit back');
      await expect(
        chat.locator('[data-testid="save-contact-drawer"]'),
      ).toHaveCount(0);
      await expect(chat.locator('#composer')).toHaveText('');
      await expect(chat.locator('#messages .message-out')).toHaveCount(0);
      expect(prematureEdits).toEqual([]);
      expect(sent).toEqual([]);
      expect(unexpected).toEqual([]);
      // Start from the same page, leaving the returned Contact info open.
      // The new review must verify the number again before the first draft.
      opened.length = 0;
      await page.bringToFront();
    }
    await start.click();
    if (workspace) {
      await expect(
        workspace.getByText('Campaign active', { exact: true }),
      ).toBeVisible();
      await expect(
        workspace.getByRole('button', { name: 'Reconnect WhatsApp' }),
      ).toHaveCount(0);
      expect(sent).toEqual([]);
    }
    if (interrupt) {
      await expect(
        preview.getByText('Sent in WhatsApp Web', { exact: true }),
      ).toHaveCount(1);
      await chat.locator('#composer').click();
      await expect(
        page.getByRole('heading', { name: 'Stopped', exact: true }),
      ).toBeVisible({ timeout: 15000 });
      await expect(
        preview.getByText('WhatsApp tab used', { exact: true }),
      ).toBeVisible();
      expect(sent).toEqual([{ phone: '12025550101', text: textA }]);
      expect(opened).toEqual(['/send?phone=12025550101']);
      expect(unexpected).toEqual([]);
      return;
    }
    if (missing) {
      await expect(
        chat.getByRole('dialog', { name: 'Contact info' }),
      ).toBeVisible();
      if (remount) {
        await expect(
          chat.locator('[data-fixture-dialog-wrapper]'),
        ).toBeVisible();
        await expect(chat.locator('#composer')).toBeVisible();
        await expect(chat.locator('#composer')).toHaveText('');
        await expect(chat.locator('#stale-composer')).toBeAttached();
        await expect(chat.locator('#stale-composer')).toBeHidden();
      }
      await expect(
        preview.getByText(skippedNumber, { exact: true }),
      ).toBeVisible({ timeout: 15000 });
    }
    // Stay in the chat tab until the campaign has finished.
    await expect(
      page.getByRole('heading', { name: 'Completed', exact: true }),
    ).toBeVisible({ timeout: 45000 });
    await expect(
      page.getByText(
        'All eligible rows have been processed. No recipients remain.',
        { exact: false },
      ),
    ).toBeVisible();
    if (workspace) {
      await expect(
        workspace.getByText('Chat ready', { exact: true }),
      ).toBeVisible();
      await expect(
        workspace.getByText('Campaign active', { exact: true }),
      ).toHaveCount(0);
    }
    expect(prematureEdits).toEqual([]);
    if (pencil) {
      expect(
        await chat.evaluate(() => sessionStorage.getItem('fixture-editor')),
      ).toBe(verifyOnly ? 'edit backedit back' : 'edit back');
      if (mismatch)
        await expect(
          preview.getByText(skippedNumber, { exact: true }),
        ).toBeVisible();
    }
    if (paused)
      await expect(
        preview.getByText('Chat paused', { exact: true }),
      ).toBeVisible();
    await expect(
      preview.getByText('Sent in WhatsApp Web', { exact: true }),
    ).toHaveCount(skippedFirst ? 1 : 2);
    expect(sent).toEqual([
      ...(skippedFirst ? [] : [{ phone: firstPhone, text: textA }]),
      { phone: '12025550102', text: textB },
    ]);
    expect(opened).toEqual([
      '/send?phone=' + firstPhone,
      '/send?phone=12025550102',
    ]);
    if (scenario === 'themed' || (pencil && !mismatch)) {
      const options = await context.newPage();
      await options.goto('chrome-extension://' + id + '/options.html');
      await options
        .getByText('Copy structural diagnostic report', { exact: true })
        .click();
      const report = options.getByRole('textbox', {
        name: 'Structural diagnostic report',
        exact: true,
      });
      await expect
        .poll(
          async () =>
            (JSON.parse(await report.inputValue()) as { webCampaign: unknown })
              .webCampaign,
        )
        .toEqual([
          {
            row: 2,
            code: 'WEB_SENT',
            detail: pencil ? 'EDITOR_CONFIRMED' : 'CONTACT_INFO',
          },
          { row: 3, code: 'WEB_SENT', detail: 'CONTACT_INFO' },
        ]);
      expect(await report.inputValue()).not.toMatch(
        /1202555010|91900000000|90000 0000|pickup is available|order is on its way|Asha|Sam Lee/,
      );
      await options.close();
    }

    // Re-opening the campaign page must not reset durable attempt protection.
    await page.bringToFront();
    await page.reload();
    await upload('csv');
    await start.click();
    await expect(
      preview.getByText('Prior attempt', { exact: true }),
    ).toHaveCount(skippedFirst ? 1 : 2);
    if (skippedFirst) {
      await expect(
        page.getByRole('heading', { name: 'Completed', exact: true }),
      ).toBeVisible({ timeout: missing || mismatch ? 20000 : 15000 });
      await expect(
        preview.getByText(paused ? 'Chat paused' : skippedNumber, {
          exact: true,
        }),
      ).toBeVisible();
      await expect(chat.locator('#composer')).toHaveText('');
      expect(prematureEdits).toEqual([]);
      expect(opened.at(-1)).toBe('/send?phone=' + firstPhone);
    }
    await expect(start).toHaveCount(0);
    expect(opened).toHaveLength(skippedFirst ? 3 : 2);
    expect(sent).toHaveLength(skippedFirst ? 1 : 2);
    expect(unexpected).toEqual([]);
    const storage = await page.evaluate(async () =>
      JSON.stringify([
        await chrome.storage.local.get(null),
        await chrome.storage.session.get(null),
      ]),
    );
    expect(storage).not.toMatch(
      /1202555010|91900000000|90000 0000|pickup is available|order is on its way/,
    );
  } finally {
    await context.close();
  }
}
