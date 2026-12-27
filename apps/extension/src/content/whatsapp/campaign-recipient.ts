import type { SelectorPack } from '@assistant/contracts';
import { OpaquePeerSchema } from '../../messaging/web-identity.js';
import { messageNodes } from './reader.js';

export function rendered(node: HTMLElement): boolean {
  if (
    !node.isConnected ||
    node.closest('[hidden],[aria-hidden="true"],[inert]')
  )
    return false;
  if (node.checkVisibility)
    return node.checkVisibility({
      checkOpacity: true,
      checkVisibilityCSS: true,
    });
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (
      !style ||
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0'
    )
      return false;
  }
  return true;
}

export function numberInTitle(title: string) {
  // Allow formatting marks around international phone runs. Never infer a
  // country code or extract a number from a contact name or status line.
  const number = title.replace(
    /[\s()\u061c\u200e\u200f\u2010-\u2015\u2066-\u2069-]/gu,
    '',
  );
  return /^\+[1-9]\d{7,14}$/u.test(number) ? number.slice(1) : null;
}

export type RecipientPane = {
  bar: HTMLElement;
  header: HTMLElement;
  list: HTMLElement;
};

// Public IDs can disprove a destination even when a label matches. Only
// the active chat container, title and top-level message wrappers can
// positively identify it. Never use a quoted reply, preview or status.
function directPeer(
  { bar, header, list }: RecipientPane,
  phone: string,
  pack: SelectorPack,
) {
  if (bar.querySelector('[data-icon*="group"],[data-testid*="group"]'))
    return null;
  const main = bar.closest('#main');
  if (!main) return null;
  let peer = '';
  const accept = (value: string | null) => {
    if (
      !value ||
      (peer && peer !== value) ||
      (value !== phone + '@c.us' &&
        value !== phone + '@s.whatsapp.net' &&
        !OpaquePeerSchema.safeParse(value).success)
    )
      return false;
    peer = value;
    return true;
  };
  for (const el of [
    main,
    bar,
    ...bar.querySelectorAll('[data-chat-id]'),
    list,
  ]) {
    if (!el.hasAttribute('data-chat-id')) continue;
    if (
      !(el instanceof HTMLElement) ||
      !rendered(el) ||
      (bar.contains(el) && !el.contains(header) && el !== header) ||
      !accept(el.getAttribute('data-chat-id'))
    )
      return null;
  }
  const top = new Set(messageNodes(list, pack));
  for (const el of list.querySelectorAll<HTMLElement>(
    '[data-id^="true_"],[data-id^="false_"]',
  )) {
    if (
      !top.has(el) ||
      el.closest(
        'blockquote,[data-testid*="quoted"],[role="status"],[aria-hidden="true"],[hidden],[inert]',
      )
    )
      continue;
    const value = el.dataset.id?.match(/^(?:true|false)_([^_]+)_.+$/u)?.[1];
    if (!value) return null;
    if (!rendered(el)) continue;
    if (!accept(value)) return null;
  }
  return peer;
}

export function recipient(
  pane: RecipientPane,
  phone: string,
  pack: SelectorPack,
) {
  const { bar, header } = pane;
  const text = header.textContent?.trim() ?? '';
  const title = header.title.trim() || text;
  if (!text || title.length > 200) return null;
  const visible = numberInTitle(text);
  const tooltip = numberInTitle(title);
  if (visible || tooltip) {
    if (visible !== phone || tooltip !== phone) return null;
  } else if (
    text !== title ||
    !/\p{L}/u.test(text) ||
    /(?:\d[\s().-]*){7}/u.test(text)
  )
    return null;
  for (const other of bar.querySelectorAll(
    '[title], [data-testid="conversation-info-header-chat-title"],span[dir="auto"]',
  )) {
    if (other === header) continue;
    const otherTitle = numberInTitle(other.getAttribute('title') ?? '');
    if (header.contains(other) || other.contains(header)) {
      if (otherTitle && otherTitle !== phone) return null;
      continue;
    }
    if (
      other.matches('[data-testid="conversation-info-header-chat-title"]') ||
      otherTitle ||
      numberInTitle(other.textContent ?? '')
    )
      return null;
  }
  const peer = directPeer(pane, phone, pack);
  // A saved name shaped like a peer ID must never be learned or reused
  // as proof. Only IDs from the active conversation's rendered metadata
  // can participate in the verification memory.
  if (peer === null || (!peer && OpaquePeerSchema.safeParse(title).success))
    return null;
  return {
    title,
    id: peer || title,
    peer: peer || null,
    verified:
      visible === phone ||
      peer === phone + '@c.us' ||
      peer === phone + '@s.whatsapp.net',
  };
}
