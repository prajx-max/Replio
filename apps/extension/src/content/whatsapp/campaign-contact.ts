import type { AdapterStatus } from '@assistant/contracts';
import {
  numberInTitle,
  rendered,
  type RecipientPane,
} from './campaign-recipient.js';
import type { WebStageDetail } from '../../messaging/web-row.js';

const dedicated =
  '[data-testid="contact-info-drawer"],[data-testid="business-info-drawer"]';
const panelSelector = [
  dedicated,
  '[data-testid="drawer-right"]',
  ':is(aside,[role="region"],[role="complementary"],[role="dialog"]):is([aria-label="Contact info" i],[aria-label="Business info" i])',
].join(',');
const profileSelector =
  '[data-testid="contact-info-header"],[data-testid="business-info-header"],section';
const nameSelector =
  '[data-testid="contact-info-name"],[data-testid="business-info-name"],h2,h3,[role="heading"],span[dir="auto"],span[title]';
const phoneSelector =
  '[data-testid="contact-info-phone"],[data-testid="business-info-phone"],[data-testid="contact-info-phone-number"]';
const unrelated =
  '[role="status"],[aria-live]:not([aria-live="off"]),[data-testid*="about"],[data-testid*="status"],[data-testid*="group"],[data-testid*="shared"],[role="list"],[role="listitem"],[data-id],blockquote';
const exclude = 'header,' + unrelated;
const outside = '#main,#pane-side,#side';
const info = /^(?:Contact|Business)\s+info$/iu;
const titleBar =
  'header,[data-testid="drawer-title"],[role="heading"],h1,h2,h3';
const dismiss = [
  '[aria-label="Close" i],[aria-label="Back" i],[title="Close" i],[title="Back" i]',
  '[data-icon="x"],[data-icon="x-alt"],[data-icon="x-refreshed"]',
  '[data-icon="back"],[data-icon="arrow-back"],[data-icon="back-refreshed"]',
].join(',');
const skipLabels = [
  outside,
  unrelated,
  'nav,footer,button,svg,script,style,template,a,[contenteditable]',
  '[role="navigation"],[role="button"],[role="menu"],[role="grid"],[role="log"]',
].join(',');
const clean = (value: string | null) =>
  (value ?? '')
    .replace(/[\u061c\u200e\u200f\u2066-\u2069]/gu, '')
    .trim()
    .normalize('NFC');

// Some WhatsApp layouts render a plain div title bar. Walk only the
// surrounding UI, pruning chat history, the sidebar and controls before
// inspecting any labels. In particular an SVG title such as "Back" isn't
// part of the caption. No UI text leaves this document.
export function* labels(root: HTMLElement, skipMarked = false) {
  const ignored = skipMarked ? skipLabels + ',' + panelSelector : skipLabels;
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) => {
      if (node instanceof Element)
        return node.matches(ignored)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_SKIP;
      return clean(node.nodeValue)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP;
    },
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    yield node;
  }
}

export function drawerCaption(panel: HTMLElement) {
  const text = labels(panel).next().value;
  const first = text?.parentElement;
  if (!first || !info.test(clean(text.nodeValue))) return null;
  const bar = first.closest<HTMLElement>(titleBar);
  return bar && panel.contains(bar) && bar !== panel ? bar : first;
}

function hasTitleBar(panel: HTMLElement, heading: HTMLElement) {
  if (
    heading.matches(titleBar) ||
    panel.matches('aside,[role="complementary"]')
  )
    return true;
  // A plain span containing "Contact info" isn't sufficient by itself. The
  // panel needs a Close/Back control in or before the title row.
  return [...panel.querySelectorAll(dismiss)].some(
    (control) =>
      heading.parentElement === control.parentElement ||
      !!(
        control.compareDocumentPosition(heading) &
        Node.DOCUMENT_POSITION_FOLLOWING
      ),
  );
}

function drawerHeader(panel: HTMLElement, caption = drawerCaption(panel)) {
  if (caption) return rendered(caption);
  if (panel.querySelector('header,[data-testid="drawer-title"]')) return false;
  return (
    panel.matches(dedicated) ||
    info.test(clean(panel.getAttribute('aria-label')))
  );
}

export function drawers(document: Document) {
  // Include populated hidden panels in the pre-click check. A reused
  // previous contact must not supply proof for a newly opened chat.
  const panels = new Set(
    [...document.querySelectorAll<HTMLElement>(panelSelector)].filter(
      (node) =>
        !node.closest(outside) &&
        !node.querySelector(outside) &&
        !node.parentElement?.closest(panelSelector) &&
        !!node.textContent?.trim(),
    ),
  );
  // An unmarked drawer must start with its own caption and have a distinct
  // identity section after it. A label in a later subsection is not a title.
  if (!document.body) return [...panels];
  for (const text of labels(document.body, true)) {
    if (!info.test(clean(text.nodeValue))) continue;
    const label = text.parentElement;
    if (!label || label === document.body) continue;
    const heading = label.closest<HTMLElement>(titleBar) ?? label;
    let parent = heading.parentElement;
    for (
      let depth = 0;
      parent && depth < 12;
      depth++, parent = parent.parentElement
    ) {
      if (
        parent === document.body ||
        parent.querySelector(outside) ||
        drawerCaption(parent) !== heading
      )
        break;
      if (
        parent.matches('aside,[role="dialog"],[role="complementary"]') ||
        [...parent.querySelectorAll(nameSelector)].some(
          (el) =>
            !heading.contains(el) &&
            !el.contains(heading) &&
            !el.closest(exclude) &&
            !el.closest('button,[role="button"]'),
        )
      ) {
        if (hasTitleBar(parent, heading)) panels.add(parent);
        break;
      }
    }
  }
  return [...panels];
}

// Cached identity proof cannot override an existing contact or group
// information panel. Also exclude a visible marked panel still loading.
export function hasContactDrawer(document: Document) {
  return (
    drawers(document).length > 0 ||
    [
      ...document.querySelectorAll<HTMLElement>(
        panelSelector + ',[data-testid="group-info-drawer"]',
      ),
    ].some(rendered)
  );
}

// WhatsApp can expose its side panel as a nonmodal dialog. Other dialogs,
// including nested confirmation prompts, must still block the operation.
export function contactDialog(dialog: HTMLElement, leaving = false) {
  if (!dialog.matches('[role="dialog"]:not([aria-modal="true"]):not(dialog)'))
    return false;
  const panels = drawers(dialog.ownerDocument).filter(
    (panel) => panel === dialog || (leaving && dialog.contains(panel)),
  );
  const [panel] = panels;
  if (panels.length !== 1 || !panel || !drawerHeader(panel)) return false;
  if (dialog === panel) return true;
  // A layout may put a separate nonmodal wrapper around Contact info.
  // Accept it only when leaving an untouched chat. Never use the wrapper
  // as proof that the selected recipient matches the spreadsheet.
  const label = clean(dialog.getAttribute('aria-label'));
  const caption = drawerCaption(panel);
  if (
    dialog.closest(outside) ||
    dialog.querySelector(outside) ||
    (label && !info.test(label)) ||
    !caption ||
    drawerCaption(dialog) !== caption
  )
    return false;
  for (const text of labels(dialog)) if (!panel.contains(text)) return false;
  return ![
    ...dialog.querySelectorAll<HTMLElement>(
      'button,[role="button"],a[href],input,textarea,select,[contenteditable="true"],[role="alertdialog"],[aria-modal="true"]',
    ),
  ].some((node) => !panel.contains(node) && rendered(node));
}

function usable(node: HTMLElement) {
  return !node.closest(exclude) && rendered(node);
}
function phoneLine(node: HTMLElement) {
  if (
    !usable(node) ||
    node.matches('section,[role="heading"],h1,h2,h3') ||
    node.querySelector(
      exclude +
        ',section,[hidden],[aria-hidden="true"]:not(svg):not([data-icon])',
    )
  )
    return null;
  const digits = numberInTitle(node.textContent ?? '');
  if (!digits) return null;
  // A hidden span must not complete the digits visible to the operator.
  if (
    typeof node.innerText === 'string' &&
    numberInTitle(node.innerText) !== digits
  )
    return null;
  const link = node.closest('a') ?? node.querySelector('a');
  if (link) {
    const href = link.getAttribute('href') ?? '';
    if (!href.startsWith('tel:') || numberInTitle(href.slice(4)) !== digits)
      return null;
  }
  return digits;
}

// Traverse only wrappers around the matching name, then inspect the
// immediately following identity line. Do not skip an intervening field.
function followingLabel(name: HTMLElement, profile: HTMLElement) {
  let slot: HTMLElement | null = name;
  while (slot && slot !== profile) {
    let next = slot.nextElementSibling;
    while (
      next &&
      !next.textContent?.trim() &&
      next.matches(
        'button,[role="button"],[data-icon],svg,[aria-hidden="true"]',
      )
    )
      next = next.nextElementSibling;
    if (next instanceof HTMLElement) return next;
    const parent: HTMLElement | null = slot.parentElement;
    if (!parent || clean(parent.textContent) !== clean(name.textContent)) break;
    slot = parent;
  }
  return null;
}

type Proof =
  | { field: HTMLElement; phone: string }
  | 'PANEL_NOT_FOUND'
  | 'NAME_NOT_FOUND'
  | 'PHONE_NOT_FOUND'
  | 'AMBIGUOUS_PHONE';
export function phoneField(panel: HTMLElement, title: string): Proof {
  const caption = drawerCaption(panel);
  if (
    !rendered(panel) ||
    !drawerHeader(panel, caption) ||
    panel.querySelector(
      '[data-testid="group-info-drawer"],header [data-testid*="group"]',
    )
  )
    return 'PANEL_NOT_FOUND';
  // The first visible identity label must match the selected chat. Later
  // sections (including About and shared groups) are never identity proof.
  const name = [...panel.querySelectorAll<HTMLElement>(nameSelector)].find(
    (node) =>
      (!caption || (!caption.contains(node) && !node.contains(caption))) &&
      !node.closest('button,[role="button"]') &&
      usable(node) &&
      !!clean(node.textContent) &&
      !node.closest('[data-testid="drawer-title"]'),
  );
  if (!name || clean(name.textContent) !== clean(title))
    return 'NAME_NOT_FOUND';
  const profile = name.closest<HTMLElement>(profileSelector) ?? panel;
  if (!panel.contains(profile)) return 'NAME_NOT_FOUND';
  const adjacent = followingLabel(name, profile);
  // Generic phone markers and tel: links can occur in About. They count
  // only as part of the identity line directly beside the verified name.
  const candidates = [
    ...profile.querySelectorAll<HTMLElement>(phoneSelector),
  ].filter(
    (node) =>
      usable(node) &&
      !node.querySelector(phoneSelector) &&
      !name.contains(node) &&
      !node.contains(name) &&
      node.closest(profileSelector) === name.closest(profileSelector),
  );
  if (adjacent && phoneLine(adjacent)) {
    if (
      adjacent.nextElementSibling instanceof HTMLElement &&
      phoneLine(adjacent.nextElementSibling)
    )
      return 'AMBIGUOUS_PHONE';
    if (
      !candidates.some(
        (node) => node.contains(adjacent) || adjacent.contains(node),
      )
    )
      candidates.push(adjacent);
  }
  if (candidates.length > 1) return 'AMBIGUOUS_PHONE';
  const [field] = candidates;
  if (!field) return 'PHONE_NOT_FOUND';
  const phone = phoneLine(field);
  return phone ? { field, phone } : 'PHONE_NOT_FOUND';
}

// A manual inspection only describes the already open panel. It never
// opens one, supplies recipient proof, or reads the campaign spreadsheet.
export function inspectContactInfo(
  document: Document,
  title: string,
): NonNullable<AdapterStatus['contactInfo']> {
  const visible = drawers(document).filter(rendered);
  if (visible.length > 1) return 'MULTIPLE_PANELS';
  const [panel] = visible;
  if (!panel) return 'PANEL_NOT_FOUND';
  const result = phoneField(panel, title);
  return typeof result === 'string' ? result : 'NUMBER_VISIBLE';
}

export type Snapshot = RecipientPane & {
  editor: HTMLElement;
  title: string;
  id: string;
};

// Business renders a transparent button over a sibling title. Calling
// click() on that title does not perform the browser's pointer hit test.
// Only use the contact control belonging to this exact title and header.
function contactOpener({ bar, header }: RecipientPane): HTMLElement | null {
  const controls = bar.querySelectorAll(
    '[data-testid="conversation-info-header-button"]',
  );
  const group = header.closest('[data-testid="conversation-info-header"]');
  if (!controls.length && !group) return header;
  const control = controls[0];
  const content = header.closest(
    '[data-testid="conversation-info-header-content"]',
  );
  if (
    !group ||
    !bar.contains(group) ||
    content?.parentElement !== group ||
    controls.length !== 1 ||
    !(control instanceof HTMLButtonElement) ||
    control.parentElement !== group ||
    control.type !== 'button' ||
    control.matches(':disabled') ||
    !rendered(control) ||
    control.closest(
      'a,[role="toolbar"],[role="menuitem"],[aria-disabled="true"],[aria-haspopup]:not([aria-haspopup="false"])',
    )
  )
    return null;
  const names = [control.title, control.getAttribute('aria-label')]
    .map(clean)
    .filter(Boolean);
  return names.length && names.every((value) => info.test(value))
    ? control
    : null;
}

// A private/opaque chat ID is useful for detecting switches, never for
// deriving a phone. Only open the active contact once, after it has settled.
export class ContactCheck {
  private candidate?: Snapshot;
  private since = 0;
  private opened = false;
  protected observedDrawer?: HTMLElement;
  private drawer?: HTMLElement;
  private field?: HTMLElement;
  detail: WebStageDetail = 'CONTACT_NOT_OPENED';
  get failed() {
    return (
      this.detail === 'NUMBER_MISMATCH' ||
      this.detail === 'AMBIGUOUS_PHONE' ||
      this.detail === 'CHAT_CHANGED'
    );
  }
  get pending() {
    return this.opened;
  }
  private reject(code: WebStageDetail) {
    this.detail = code;
    return null;
  }

  // A rejected recipient may leave its newly opened info drawer covering
  // the editor. Close only that drawer, while still in the original chat.
  dismissUnverified(chat: Snapshot): HTMLElement | null {
    const prior = this.candidate;
    if (
      !this.opened ||
      !prior ||
      this.detail === 'CHAT_CHANGED' ||
      prior.header !== chat.header ||
      prior.bar !== chat.bar ||
      prior.title !== chat.title ||
      prior.id !== chat.id ||
      prior.list !== chat.list ||
      prior.editor !== chat.editor
    )
      return null;
    const panels = drawers(chat.header.ownerDocument);
    const [panel] = panels;
    if (
      panels.length !== 1 ||
      !panel ||
      (this.observedDrawer && this.observedDrawer !== panel) ||
      !rendered(panel)
    )
      return null;
    const caption = drawerCaption(panel);
    const proof = phoneField(panel, chat.title);
    if (!caption || proof === 'NAME_NOT_FOUND' || proof === 'PANEL_NOT_FOUND')
      return null;
    const bar = caption.closest('header') ?? caption.parentElement;
    if (!bar || bar === panel || !panel.contains(bar)) return null;
    const buttons = new Set<HTMLElement>();
    for (const marker of bar.querySelectorAll(dismiss)) {
      const button = marker.closest<HTMLElement>('button,[role="button"]');
      if (
        button &&
        bar.contains(button) &&
        rendered(button) &&
        !button.closest('a,[disabled],[aria-disabled="true"],[role="menu"]')
      )
        buttons.add(button);
    }
    if (buttons.size !== 1) return null;
    const close = [...buttons][0]!;
    close.click();
    return panel;
  }
  check(
    chat: Snapshot,
    phone: string,
    allowOpen: boolean,
    afterClick: boolean,
  ) {
    const { header, bar, editor, list, id, title } = chat;
    if (this.failed) return null;
    const prior = this.candidate;
    const same =
      prior &&
      prior.header === header &&
      prior.bar === bar &&
      prior.title === title &&
      (prior.id === id || (afterClick && !!this.field && prior.id === title));
    // Only after the click can a title-only chat gain its first peer from
    // recipient(). Pin it across polls, still requiring the same phone field.
    if (same && prior.id !== id) prior.id = id;
    if (!same || prior.editor !== editor || prior.list !== list) {
      // The panel may resize the chat and remount its empty footer. Before
      // proof, allow only a detached editor to be replaced in that same chat.
      if (
        this.opened &&
        (!same ||
          !allowOpen ||
          this.field ||
          prior.list !== list ||
          prior.editor.isConnected)
      )
        return this.reject('CHAT_CHANGED');
      this.candidate = chat;
      this.since = Date.now();
      return null;
    }
    const panels = drawers(header.ownerDocument);
    if (!this.opened) {
      if (
        !allowOpen ||
        Date.now() - this.since < 1000 ||
        panels.length ||
        !header.matches(
          '[data-testid="conversation-info-header-chat-title"],span[dir="auto"],span[title]',
        ) ||
        header.closest(
          'a,button,[role="link"],[role="menuitem"],[aria-haspopup]:not([aria-haspopup="false"]),[role="toolbar"]',
        ) ||
        header.querySelector('a,button,[role="button"]')
      )
        return null;
      const opener = contactOpener(chat);
      if (!opener) {
        this.detail = 'CONTACT_CONTROL_UNAVAILABLE';
        return null;
      }
      this.opened = true;
      this.detail = 'PANEL_NOT_FOUND';
      opener.click();
      return null;
    }
    const [panel] = panels;
    if (panels.length > 1 || (this.drawer && this.drawer !== panel))
      return this.reject('CHAT_CHANGED');
    if (!panel) return null;
    this.observedDrawer ??= panel;
    const proof = phoneField(panel, title);
    if (typeof proof === 'string')
      return this.reject(this.field ? 'CHAT_CHANGED' : proof);
    if (proof.phone !== phone) return this.reject('NUMBER_MISMATCH');
    if (this.field && this.field !== proof.field)
      return this.reject('CHAT_CHANGED');
    this.drawer = panel;
    this.field = proof.field;
    this.detail = 'CONTACT_INFO';
    return proof.field;
  }
}
