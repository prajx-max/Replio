// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusinessContactCheck } from '../src/content/whatsapp/business-contact.js';
import {
  ContactCheck,
  type Snapshot,
} from '../src/content/whatsapp/campaign-contact.js';

const phone = '12025550101';
let check: BusinessContactCheck;

// Use unmarked title bars and icon-only controls, independently of the
// browser fixtures that use labelled buttons and separate drawer nodes.
function fixture(
  verifier: ContactCheck = check,
  layout: 'legacy' | 'nested' | 'standalone' = 'legacy',
) {
  document.body.innerHTML =
    '<main id="main"><header><span dir="auto">Sam Lee</span></header>' +
    '<div id="list"></div><footer><div contenteditable="true"></div></footer></main>';
  const chat: Snapshot = {
    bar: document.querySelector('header')!,
    header: document.querySelector('header span')!,
    list: document.querySelector('#list')!,
    editor: document.querySelector('footer div')!,
    title: 'Sam Lee',
    id: 'Sam Lee',
  };
  const info = document.createElement(layout === 'legacy' ? 'aside' : 'div');
  info.innerHTML =
    '<div><button aria-label="Close"></button><span>Contact info</span>' +
    '<button id="pencil"><span data-icon="pencil"></span></button></div>' +
    '<section><h2>Sam Lee</h2><span id="line">Example shop</span></section>' +
    '<p>This is a business account.</p><button id="notes"><span data-icon="pencil"></span></button>';
  const form = document.createElement(layout === 'legacy' ? 'aside' : 'div');
  form.setAttribute('role', 'dialog');
  form.innerHTML =
    '<div><button id="back"><span data-icon="arrow-back"></span></button>' +
    '<span>Edit contact</span><button aria-label="Delete contact"></button></div>' +
    '<input aria-label="First name" value="Sam Lee">' +
    '<input aria-label="Phone number" type="tel" readonly value="+1 202 555 0101">';
  if (layout !== 'legacy') {
    info.dataset.testid = 'chat-info-drawer';
    info.firstElementChild!.outerHTML =
      '<header><button aria-label="Close"></button>' +
      '<div data-testid="contact-info-header">Contact info</div>' +
      '<div><button id="pencil" type="button" aria-label="Edit" aria-disabled="false">' +
      '<div><span aria-hidden="true"></span></div></button></div></header>';
    info.querySelector('#notes')!.outerHTML =
      '<button id="notes" type="button" aria-label="Edit"><span aria-hidden="true"></span></button>';
    form.dataset.testid = 'save-contact-drawer';
    form.removeAttribute('role');
    form.firstElementChild!.outerHTML =
      '<header><button id="back" type="button" aria-label="Back"></button>' +
      '<div>Edit contact</div><button aria-label="Delete contact"></button></header>';
  }
  const edit = vi.fn(() => info.replaceWith(form));
  const back = vi.fn(() => form.replaceWith(info));
  const notes = vi.fn();
  const wrapper = document.createElement('div');
  wrapper.dataset.testid = 'drawer-right';
  chat.header.addEventListener('click', () => {
    if (layout === 'nested') document.body.append(wrapper);
    (layout === 'nested' ? wrapper : document.body).append(info);
  });
  info.querySelector('#pencil')!.addEventListener('click', edit);
  info.querySelector('#notes')!.addEventListener('click', notes);
  form.querySelector('#back')!.addEventListener('click', back);
  function read(allow = true) {
    vi.advanceTimersByTime(1000);
    return verifier.check(chat, phone, allow, false);
  }
  read();
  read();
  expect(info.isConnected).toBe(true);
  return { chat, info, form, edit, back, notes, read };
}

beforeEach(() => {
  vi.useFakeTimers();
  check = new BusinessContactCheck();
});

afterEach(() => {
  check.dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('isolated Business verification', () => {
  it.each(['nested', 'standalone'] as const)(
    'uses the %s Contact info header Edit once, then waits for Back',
    (layout) => {
      const { read, chat, edit, back, notes } = fixture(check, layout);
      read();
      read();
      expect(edit).toHaveBeenCalledOnce();
      expect(read()).toBeNull();
      expect(back).not.toHaveBeenCalled();
      expect(read()).toBeNull();
      expect(back).toHaveBeenCalledOnce();
      expect(read()).toBe(chat.header);
      expect(read(false)).toBe(chat.header);
      expect(check.detail).toBe('CONTACT_INFO');
      expect(check.verificationStep).toBe('EDITOR_CONFIRMED');
      expect(check.editorPending).toBe(false);
      expect(notes).not.toHaveBeenCalled();
    },
  );

  it.each(['duplicate', 'disabled', 'menu', 'submit', 'notes', 'conflict'])(
    'does not click an unsafe Contact info header Edit (%s)',
    (problem) => {
      const { read, info, edit, notes } = fixture(check, 'nested');
      const button = info.querySelector<HTMLButtonElement>('#pencil')!;
      if (problem === 'duplicate') button.after(button.cloneNode(true));
      if (problem === 'disabled') button.setAttribute('aria-disabled', 'true');
      if (problem === 'menu') button.setAttribute('aria-haspopup', 'menu');
      if (problem === 'submit') button.type = 'submit';
      if (problem === 'notes') button.dataset.testid = 'edit-notes';
      if (problem === 'conflict') button.title = 'Delete contact';
      for (let i = 0; i < 4; i++) expect(read()).toBeNull();
      expect(edit).not.toHaveBeenCalled();
      expect(notes).not.toHaveBeenCalled();
      expect(check.verificationStep).toBe('EDIT_UNAVAILABLE');
    },
  );

  it('reports a no-op Edit without clicking again or trying notes', () => {
    const { read, edit, notes } = fixture(check, 'nested');
    edit.mockImplementation(() => {});
    for (let i = 0; i < 6; i++) expect(read()).toBeNull();
    expect(edit).toHaveBeenCalledOnce();
    expect(notes).not.toHaveBeenCalled();
    expect(check.verificationStep).toBe('EDITOR_NOT_OPENED');
    expect(check.editorPending).toBe(false);
  });

  it('waits through the transition without counting an overlapping reading', () => {
    const { read, info, form, back } = fixture(check, 'nested');
    read();
    read();
    form.after(info);
    expect(read()).toBeNull();
    info.remove();
    expect(read()).toBeNull();
    expect(back).not.toHaveBeenCalled();
    expect(read()).toBeNull();
    expect(back).toHaveBeenCalledOnce();
    expect(read()).not.toBeNull();
  });

  it('rejects another drawer inside the shared wrapper', () => {
    const { read, info, form, back } = fixture(check, 'nested');
    read();
    read();
    form.after(info.cloneNode(true));
    expect(read()).toBeNull();
    expect(check.detail).toBe('CHAT_CHANGED');
    expect(check.verificationStep).toBeUndefined();
    expect(back).not.toHaveBeenCalled();
  });

  it('invalidates the proof if only the inner Contact info view is replaced', () => {
    const { read, info, chat } = fixture(check, 'nested');
    for (let i = 0; i < 4; i++) expect(read()).toBeNull();
    expect(read()).toBe(chat.header);
    info.replaceWith(info.cloneNode(true));
    expect(read(false)).toBeNull();
    expect(check.detail).toBe('CHAT_CHANGED');
    expect(check.verificationStep).toBeUndefined();
  });

  it('reports incomplete phone controls after returning from the editor', () => {
    const { read, form, back } = fixture(check, 'nested');
    form.querySelector('input[type="tel"]')!.remove();
    for (let i = 0; i < 8; i++) expect(read()).toBeNull();
    expect(back).toHaveBeenCalledOnce();
    expect(check.detail).toBe('PHONE_NOT_FOUND');
    expect(check.verificationStep).toBe('EDITOR_FIELDS_UNVERIFIED');
    expect(check.editorPending).toBe(false);
  });

  it('preserves an explicit mismatch in the editor as a hard failure', () => {
    const { read, form, back } = fixture(check, 'nested');
    form
      .querySelector('input[type="tel"]')!
      .setAttribute('value', '+1 202 555 0102');
    for (let i = 0; i < 5; i++) expect(read()).toBeNull();
    expect(back).toHaveBeenCalledOnce();
    expect(check.detail).toBe('NUMBER_MISMATCH');
    expect(check.verificationStep).toBeUndefined();
    expect(check.failed).toBe(true);
  });

  it('leaves the v0.11.0 verifier untouched when the same pencil is available', () => {
    const { read, edit } = fixture(new ContactCheck());
    for (let i = 0; i < 5; i++) expect(read()).toBeNull();
    expect(edit).not.toHaveBeenCalled();
  });

  it.each([
    'ordinary',
    'duplicate',
    'disabled',
    'different name',
    'mismatch',
    'visible number',
    'missing authorization',
  ])('does not use the editor for %s', (scenario) => {
    const { read, info, edit, notes } = fixture();
    const icon = info.querySelector<HTMLButtonElement>('#pencil')!;
    if (scenario === 'ordinary') info.querySelector('p')!.remove();
    if (scenario === 'duplicate') icon.after(icon.cloneNode(true));
    if (scenario === 'disabled') icon.disabled = true;
    if (scenario === 'different name')
      info.querySelector('h2')!.textContent = 'Other';
    if (scenario === 'mismatch')
      info.querySelector('#line')!.textContent = '+1 202 555 0102';
    if (scenario === 'visible number')
      info.querySelector('#line')!.textContent = '+1 202 555 0101';
    for (let i = 0; i < 3; i++) {
      const target = read(scenario !== 'missing authorization');
      if (scenario === 'visible number')
        expect(target).toBe(info.querySelector('#line'));
      else expect(target).toBeNull();
    }
    expect(edit).not.toHaveBeenCalled();
    expect(notes).not.toHaveBeenCalled();
    if (scenario !== 'duplicate' && scenario !== 'disabled')
      expect(check.verificationStep).toBeUndefined();
  });

  it('requires a stable reading and a matching return, then rejects a temporary chat switch', async () => {
    const { read, chat, edit, back, notes, form } = fixture();
    read();
    read();
    expect(edit).toHaveBeenCalledOnce();
    expect(check.ownsEditorDialog(form)).toBe(true);
    expect(read()).toBeNull();
    expect(back).not.toHaveBeenCalled();
    expect(read()).toBeNull();
    expect(back).toHaveBeenCalledOnce();
    expect(read()).toBe(chat.header);
    expect(notes).not.toHaveBeenCalled();
    chat.bar.dataset.chatId = 'different';
    delete chat.bar.dataset.chatId;
    await Promise.resolve();
    expect(read(false)).toBeNull();
    expect(check.detail).toBe('CHAT_CHANGED');
  });

  it.each([
    'input',
    'replaced field',
    'changed chat',
    'unsafe back',
    'stalled editor',
  ])('cannot authorize an interrupted verification with %s', (problem) => {
    const { read, chat, back, form } = fixture();
    read();
    read();
    expect(read()).toBeNull();
    const field = form.querySelector<HTMLInputElement>('input[type=tel]')!;
    if (problem === 'input')
      field.dispatchEvent(new Event('input', { bubbles: true }));
    if (problem === 'replaced field') field.replaceWith(field.cloneNode(true));
    if (problem === 'changed chat') chat.id = 'another';
    if (problem === 'unsafe back')
      form.querySelector('#back')!.setAttribute('aria-label', 'Save');
    if (problem === 'stalled editor') back.mockImplementation(() => {});
    for (let i = 0; i < 5; i++) expect(read()).toBeNull();
    expect(check.editorPending).toBe(true);
    if (problem === 'unsafe back' || problem === 'stalled editor')
      expect(check.verificationStep).toBe('EDITOR_RETURN_FAILED');
    expect(back).toHaveBeenCalledTimes(problem === 'stalled editor' ? 1 : 0);
  });
});
