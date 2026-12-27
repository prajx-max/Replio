import {
  ContactCheck,
  drawerCaption,
  drawers,
  labels,
  phoneField,
  type Snapshot,
} from './campaign-contact.js';
import { rendered } from './campaign-recipient.js';
import { savedContactPhone } from './business-fields.js';

const clean = (text: string | null) =>
  (text ?? '').replace(/[\u061c\u200e\u200f\u2066-\u2069]/gu, '').trim();
const outside = '#main,#pane-side,#side,nav,footer,[role="menu"],[role="list"]';
const titleControl = 'button,[role="button"]';
const chatDrawer = '[data-testid="chat-info-drawer"]';
const savedEditor = '[data-testid="save-contact-drawer"]';
const rightDrawer = '[data-testid="drawer-right"]';
const pencil =
  '[data-icon="edit"],[data-icon="pencil"],[data-icon="edit-refreshed"],[data-icon="pencil-refreshed"]';
const arrow =
  '[data-icon="back"],[data-icon="back-refreshed"],[data-icon="arrow-back"]';

// Only inspect the drawer title bar. A separate notes pencil and the editor's
// Delete / Save actions are never candidates, regardless of their positions.
function control(
  panel: HTMLElement,
  caption: HTMLElement,
  action: 'edit' | 'back',
) {
  let bar: HTMLElement | null =
    caption.closest('header') ?? caption.parentElement;
  while (bar && bar !== panel && panel.contains(bar)) {
    if (
      bar.querySelector(
        'section,form,input,[contenteditable],textarea,[role="list"]',
      )
    )
      return null;
    if (
      bar.tagName === 'HEADER' ||
      bar.querySelector(
        '[aria-label="Close" i],[title="Close" i],[aria-label="Back" i],[title="Back" i],[data-icon="x"],[data-icon^="x-"],' +
          arrow,
      )
    )
      break;
    bar = bar.parentElement;
  }
  if (!bar || bar === panel || !panel.contains(bar) || !rendered(bar))
    return null;
  const candidates = [
    ...bar.querySelectorAll<HTMLElement>(titleControl),
  ].filter((button) => {
    const names = [
      button.title,
      button.getAttribute('aria-label'),
      button.innerText ?? button.textContent,
    ]
      .map(clean)
      .filter(Boolean);
    const icon = button.querySelector(action === 'edit' ? pencil : arrow);
    // The Business header pencil can be a plain, labelled native button
    // around an aria-hidden graphic. Do not extend "Edit" to other rows.
    const headerEdit =
      action === 'edit' &&
      bar.tagName === 'HEADER' &&
      panel.matches(chatDrawer) &&
      button.closest('header') === bar &&
      button.matches('button[type="button"][aria-label="Edit" i]') &&
      !button.querySelector('[data-icon]');
    return (
      (names.length || icon) &&
      names.every((name) =>
        action === 'edit'
          ? /^Edit contact$/iu.test(name) ||
            ((icon || headerEdit) && /^Edit$/iu.test(name))
          : /^Back$/iu.test(name),
      )
    );
  });
  const [button] = candidates;
  if (
    candidates.length !== 1 ||
    !button ||
    !rendered(button) ||
    button.closest(
      'a,[disabled],[aria-disabled="true" i],[role="menu"],[aria-haspopup]:not([aria-haspopup="false"]),[data-testid*="note"]',
    ) ||
    button.querySelector(
      '[data-icon*="delete"],[data-icon*="trash"],[data-icon*="save"],[data-icon*="check"]',
    ) ||
    (button instanceof HTMLButtonElement &&
      button.form &&
      button.type !== 'button')
  )
    return null;
  return button;
}

function business(panel: HTMLElement, chat: Snapshot) {
  if (
    panel.matches(
      '[data-testid="business-info-drawer"],[aria-label="Business info" i]',
    )
  )
    return true;
  for (const root of [panel, chat.bar]) {
    for (const text of labels(root)) {
      const el = text.parentElement;
      if (
        el &&
        !chat.header.contains(el) &&
        rendered(el) &&
        !el.closest('[data-testid*="note"],[data-testid*="description"]') &&
        (root === panel
          ? /^This is a business account\.?$/iu
          : /^Business account$/iu
        ).test(clean(text.nodeValue))
      )
        return true;
    }
  }
  return false;
}

// The editor can replace drawer-right or reuse it, and may have plain div
// wrappers. Reject pre-existing editors, competing captions and nested forms
// outside the one panel found from the Edit contact heading.
function editors(document: Document) {
  const found: { panel: HTMLElement; caption: HTMLElement }[] = [];
  for (const text of labels(document.body)) {
    if (!/^Edit contact$/iu.test(clean(text.nodeValue))) continue;
    const caption = text.parentElement;
    if (!caption || caption.closest(outside)) continue;
    for (
      let node = caption.parentElement;
      node && node !== document.body;
      node = node.parentElement
    ) {
      if (node.querySelector('#main,#pane-side,#side')) break;
      if (
        node.matches(
          `${rightDrawer},${savedEditor},[data-testid="edit-contact-drawer"],aside,[role="dialog"]`,
        ) ||
        node.querySelector('input,[role="textbox"],[contenteditable="true"]')
      ) {
        if (labels(node).next().value === text)
          found.push({ panel: node, caption });
        break;
      }
    }
  }
  return found;
}

// WhatsApp can keep drawer-right mounted while replacing its content. A
// nested editor must be the sole view inside that wrapper, never a sibling
// of another contact, an unrelated dialog or a different form.
function soleDrawerView(
  wrapper: HTMLElement,
  view: HTMLElement,
  leaving?: HTMLElement,
) {
  if (view === wrapper) return true;
  if (!wrapper.matches(rightDrawer) || !wrapper.contains(view)) return false;
  const inside = (node: Node) => view.contains(node) || leaving?.contains(node);
  for (const label of labels(wrapper)) {
    if (!inside(label) && label.parentElement && rendered(label.parentElement))
      return false;
  }
  return ![
    ...wrapper.querySelectorAll<HTMLElement>(
      `${chatDrawer},${savedEditor},${rightDrawer},header,form,input,textarea,select,button,[role="button"],[role="dialog"],[contenteditable="true"]`,
    ),
  ].some((node) => !inside(node) && rendered(node));
}

function infoView(panel: HTMLElement) {
  const view = panel.querySelector<HTMLElement>(chatDrawer) ?? panel;
  return soleDrawerView(panel, view) ? view : null;
}

type NumberReading = Exclude<ReturnType<typeof savedContactPhone>, string>;
type Visit = {
  chat: Snapshot;
  info: HTMLElement;
  phone: string;
  openedAt: number;
  panel?: HTMLElement;
  backMissing?: boolean;
  reading?: NumberReading;
  result?:
    | 'CONTACT_INFO'
    | 'NUMBER_MISMATCH'
    | 'PHONE_NOT_FOUND'
    | 'AMBIGUOUS_PHONE'
    | 'NAME_NOT_FOUND';
  returned?: HTMLElement;
};

/** One read-only fallback for the campaign's own matched Business drawer.
 * The normal verifier owns all other recipients, including visible numbers. */
export class BusinessContactCheck extends ContactCheck {
  private waitingSince?: number;
  private editUnavailable = false;
  private visit?: Visit;
  private guard?: MutationObserver;
  private changed = false;
  private readonly invalidate = () => {
    this.changed = true;
  };

  get verificationStep() {
    if (this.changed || this.failed) return undefined;
    const visit = this.visit;
    if (!visit) return this.editUnavailable ? 'EDIT_UNAVAILABLE' : undefined;
    if (!visit.panel) return 'EDITOR_NOT_OPENED';
    if (visit.backMissing || (visit.result && !visit.returned))
      return 'EDITOR_RETURN_FAILED';
    return visit.returned && visit.result === 'CONTACT_INFO'
      ? 'EDITOR_CONFIRMED'
      : 'EDITOR_FIELDS_UNVERIFIED';
  }

  get editorPending() {
    const visit = this.visit;
    if (!visit || visit.returned) return false;
    // A non-responsive pencil may leave the original, unchanged info panel
    // open. That is safe to skip only if no editor ever appeared.
    const doc = visit.chat.header.ownerDocument;
    const [panel] = drawers(doc);
    return (
      !!visit.panel ||
      this.changed ||
      !panel ||
      panel !== this.observedDrawer ||
      infoView(panel) !== visit.info ||
      !rendered(panel) ||
      editors(doc).length > 0 ||
      phoneField(panel, visit.chat.title) !== 'PHONE_NOT_FOUND'
    );
  }

  hasOpenEditor(document: Document) {
    return !!document.body && editors(document).length > 0;
  }

  ownsEditorDialog(dialog: HTMLElement) {
    if (
      !this.editorPending ||
      !dialog.matches('[role="dialog"]:not([aria-modal="true"]):not(dialog)')
    )
      return false;
    const panels = editors(dialog.ownerDocument);
    const [form] = panels;
    return (
      panels.length === 1 &&
      !!form &&
      (form.panel === dialog ||
        (form.panel.matches(savedEditor) && soleDrawerView(dialog, form.panel)))
    );
  }

  private monitor(chat: Snapshot) {
    const main = chat.bar.closest('#main')!;
    const pinned = [chat.header, chat.bar, chat.list, chat.editor];
    // Catch temporary switches even if WhatsApp restores the same name and
    // nodes between polls. Ignore unrelated animations in the contact pane.
    this.guard = new MutationObserver((records) => {
      for (const record of records) {
        if (
          (record.type === 'attributes' && record.attributeName !== 'title') ||
          chat.header.contains(record.target) ||
          [...record.removedNodes].some((node) =>
            pinned.some((el) => node.contains(el)),
          )
        )
          this.changed = true;
      }
    });
    this.guard.observe(main, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-chat-id', 'data-id', 'title'],
    });
    const doc = chat.header.ownerDocument;
    doc.addEventListener('input', this.invalidate, true);
    doc.addEventListener('change', this.invalidate, true);
  }

  private stopListeningForEdits() {
    const doc = this.visit?.chat.header.ownerDocument;
    doc?.removeEventListener('input', this.invalidate, true);
    doc?.removeEventListener('change', this.invalidate, true);
  }

  dispose() {
    this.guard?.disconnect();
    this.stopListeningForEdits();
  }

  override check(
    chat: Snapshot,
    phone: string,
    allowOpen: boolean,
    afterClick: boolean,
  ): HTMLElement | null {
    if (this.visit)
      return this.verify(this.visit, chat, phone, allowOpen, afterClick);
    this.editUnavailable = false;
    const field = super.check(chat, phone, allowOpen, afterClick);
    const panel = this.observedDrawer;
    if (
      field ||
      !allowOpen ||
      !panel ||
      this.detail !== 'PHONE_NOT_FOUND' ||
      !rendered(panel) ||
      !business(panel, chat)
    )
      return field;
    // Give the ordinary number line time to load. Never use the pencil to
    // override a contradictory, malformed or ambiguous phone field.
    this.waitingSince ??= Date.now();
    if (
      Date.now() - this.waitingSince < 600 ||
      panel.querySelector(
        '[data-testid*="info-phone"],[aria-label="Phone number" i],[aria-label="WhatsApp number" i],a[href^="tel:"]',
      ) ||
      phoneField(panel, chat.title) !== 'PHONE_NOT_FOUND'
    )
      return null;
    const doc = chat.header.ownerDocument;
    this.editUnavailable = true;
    const view = infoView(panel);
    if (
      !view ||
      (view !== panel &&
        (phoneField(view, chat.title) !== 'PHONE_NOT_FOUND' ||
          !business(view, chat)))
    )
      return null;
    const caption = drawerCaption(view);
    const edit = caption && control(view, caption, 'edit');
    if (!edit || editors(doc).length || drawers(doc)[0] !== panel) return null;
    this.visit = { chat: { ...chat }, info: view, phone, openedAt: Date.now() };
    this.monitor(this.visit.chat);
    edit.click();
    return null;
  }

  private rejectVisit() {
    this.changed = true;
    this.detail = 'CHAT_CHANGED';
    return null;
  }

  private verify(
    visit: Visit,
    chat: Snapshot,
    phone: string,
    allowOpen: boolean,
    afterClick: boolean,
  ) {
    const prior = visit.chat;
    if (
      this.changed ||
      visit.phone !== phone ||
      prior.title !== chat.title ||
      prior.header !== chat.header ||
      prior.bar !== chat.bar ||
      prior.list !== chat.list ||
      prior.editor !== chat.editor ||
      (prior.id !== chat.id &&
        !(afterClick && prior.id === prior.title && visit.returned))
    )
      return this.rejectVisit();

    const doc = chat.header.ownerDocument;
    const editing = editors(doc);
    const panels = drawers(doc).filter(rendered);
    const [form] = editing;
    if (editing.length > 1 || panels.length > 1) return this.rejectVisit();
    if (visit.result) {
      // Back must finish before authorization. Recheck the same returned
      // contact drawer at every stage, including immediately before Send.
      if (form) return visit.returned ? this.rejectVisit() : null;
      const [panel] = panels;
      if (!panel) return visit.returned ? this.rejectVisit() : null;
      const view = infoView(panel);
      if (
        !view ||
        (visit.returned &&
          (visit.returned !== view || this.observedDrawer !== panel))
      )
        return this.rejectVisit();
      const proof = phoneField(view, chat.title);
      if (
        proof === 'PANEL_NOT_FOUND' ||
        proof === 'NAME_NOT_FOUND' ||
        !business(view, chat)
      )
        return visit.returned ? this.rejectVisit() : null;
      if (
        proof === 'AMBIGUOUS_PHONE' ||
        (typeof proof !== 'string' && proof.phone !== phone)
      )
        return this.rejectVisit();
      if (!visit.returned) {
        // The composer can now emit input. Keep guarding the chat itself
        // until the final native click, even across the worker's async checks.
        this.stopListeningForEdits();
        visit.returned = view;
        this.observedDrawer = panel;
      }
      this.detail = visit.result;
      return visit.result === 'CONTACT_INFO' ? chat.header : null;
    }
    if (!allowOpen || !form || !rendered(form.caption) || !rendered(form.panel))
      return null;
    if (visit.panel && form.panel !== visit.panel) return this.rejectVisit();
    const [wrapper] = panels;
    if (wrapper && wrapper !== form.panel) {
      if (!form.panel.matches(savedEditor)) return this.rejectVisit();
      if (!soleDrawerView(wrapper, form.panel)) {
        // During the slide animation the original info view may briefly
        // coexist with the editor. Don't read or act until it has left.
        if (
          !visit.panel &&
          wrapper === this.observedDrawer &&
          visit.info.matches(chatDrawer) &&
          wrapper.contains(visit.info) &&
          !visit.info.contains(form.panel) &&
          soleDrawerView(wrapper, form.panel, visit.info)
        )
          return null;
        return this.rejectVisit();
      }
    }
    visit.panel = form.panel;
    const back = control(form.panel, form.caption, 'back');
    visit.backMissing = !back;
    if (!back) return null;
    const reading = savedContactPhone(form.panel, chat.title);
    if (typeof reading === 'string') {
      if (visit.reading) return this.rejectVisit();
      if (reading !== 'AMBIGUOUS_PHONE' && Date.now() - visit.openedAt < 4000)
        return null;
      visit.result = reading;
    } else {
      const first = visit.reading;
      if (!first) {
        visit.reading = reading;
        return null;
      }
      if (
        first.phone !== reading.phone ||
        first.confirmation !== reading.confirmation ||
        first.controls.length !== reading.controls.length ||
        first.controls.some(
          (node, i) =>
            node !== reading.controls[i] ||
            first.values[i] !== reading.values[i],
        )
      )
        return this.rejectVisit();
      visit.result =
        reading.phone === phone ? 'CONTACT_INFO' : 'NUMBER_MISMATCH';
    }
    delete visit.reading;
    back.click();
    return null;
  }
}
