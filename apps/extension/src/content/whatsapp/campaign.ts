import {
  defaultUnreadSelectors,
  type AdapterConfig,
  type WebCampaignFailure,
} from '@assistant/contracts';
import { numberInTitle, recipient, rendered } from './campaign-recipient.js';
import {
  ContactCheck,
  contactDialog,
  hasContactDrawer,
} from './campaign-contact.js';
import type { WebStageDetail } from '../../messaging/web-row.js';
import {
  OpaquePeerSchema,
  opaquePeerHash,
  type WebIdentityHint,
} from '../../messaging/web-identity.js';
import { ComposerInsertion, composerText } from './composer.js';
import { messageDirection } from './direction.js';
import { messageDomId, messageNodes } from './reader.js';
import { matches, select } from './selector-registry.js';
import { resolveSendControl } from './send-control.js';
import { BusinessContactCheck } from './business-contact.js';
import { businessPreview } from '../../messaging/build.js';

type Target = {
  phone: string;
  title: string;
  id: string;
  peer: string | null;
  proof: 'PHONE_TITLE' | 'PHONE_ID' | 'CONTACT_INFO' | 'KNOWN_PEER';
  header: HTMLElement;
  list: HTMLElement;
  editor: HTMLElement;
  field: HTMLElement | null;
};
type Draft = { target: Target; insertion: ComposerInsertion; text: string };
const poll = () => new Promise<void>((resolve) => setTimeout(resolve, 100));

// A selector can match a toolbar tooltip or a container around the entire
// conversation. Continue through the configured matches in the active pane.
function scoped(
  root: HTMLElement,
  selectors: string[],
  usable: (element: HTMLElement) => boolean,
) {
  // Selector packs include the #main ancestor. Resolve from that pane,
  // then restrict each candidate to the header or body being inspected.
  const pane = root.closest('#main');
  if (!pane) return null;
  for (const selector of selectors) {
    let elements: NodeListOf<HTMLElement>;
    try {
      elements = pane.querySelectorAll<HTMLElement>(selector);
    } catch {
      continue;
    }
    for (const element of elements) {
      if (
        element instanceof HTMLElement &&
        root.contains(element) &&
        usable(element) &&
        rendered(element)
      )
        return element;
    }
  }
  return null;
}

function titleElement(bar: HTMLElement, selectors: string[]) {
  const marker = '[data-testid="conversation-info-header-chat-title"]';
  const primary = bar.querySelector<HTMLElement>(marker);
  const label = scoped(bar, selectors, (candidate) => {
    if (primary && candidate !== primary && !primary.contains(candidate))
      return false;
    if (
      candidate.closest(
        'button,[role="toolbar"],[role="status"],[aria-live],a[href]',
      )
    )
      return false;
    if (!candidate.textContent?.trim()) return false;
    // A generic tooltip around a label can also contain a subtitle.
    if (
      !candidate.matches(marker) &&
      !numberInTitle(candidate.title) &&
      candidate.querySelector('span[dir="auto"],span[title]')
    )
      return false;
    return true;
  });
  if (!label) return null;
  // A phone in a second line must never override a named primary label.
  if (!primary) {
    const first = bar.querySelector<HTMLElement>('span[dir="auto"]');
    if (
      first &&
      first !== label &&
      !first.contains(label) &&
      !label.contains(first) &&
      !first.closest('button,[role="toolbar"],a[href]') &&
      first.textContent?.trim() &&
      rendered(first) &&
      first.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING
    )
      return null;
  }
  return label;
}

/** One freshly navigated document, one staged draft and at most one click.
 * Only the worker authorizes these actions. Never infer a target from the URL. */
export class CampaignComposer {
  private used = false;
  private stopped = false;
  private verified: Target | undefined;
  private staged: Draft | undefined;
  private observer?: MutationObserver;
  private readonly contact = businessPreview
    ? new BusinessContactCheck()
    : new ContactCheck();
  private knownPeer: string | undefined;
  private lastCheckedPeer?: string;
  private confirmedOpaquePeer?: string;
  get confirmedPeer() {
    return this.confirmedOpaquePeer;
  }
  detail: WebStageDetail = 'HEADER_UNVERIFIED';
  private missingPhone = false;
  get unverifiedReason() {
    return this.missingPhone && !this.contact.failed
      ? 'WEB_NO_NUMBER'
      : 'WEB_UNVERIFIED';
  }
  private failure: WebCampaignFailure = 'WEB_CHANGED';
  get blockedReason() {
    return this.failure;
  }
  private block(reason: WebCampaignFailure) {
    this.failure = reason;
    if (reason === 'WEB_INSERT') this.detail = 'DRAFT_NOT_VERIFIED';
    if (reason === 'WEB_CONTROL') this.detail = 'SEND_NOT_FOUND';
    if (reason === 'WEB_CHANGED') {
      const step =
        businessPreview && this.contact instanceof BusinessContactCheck
          ? this.contact.verificationStep
          : undefined;
      this.detail = step === 'EDITOR_RETURN_FAILED' ? step : 'CHAT_CHANGED';
    }
    return 'BLOCKED' as const;
  }
  private readonly cancel = () => this.dispose();
  private readonly visibility = () => {
    if (this.document.visibilityState !== 'visible') this.dispose();
  };
  private readonly intervene = (event: Event) => {
    if (event.isTrusted) this.dispose();
  };
  constructor(
    private readonly document: Document,
    private readonly config: AdapterConfig,
    private readonly readyWaitMs = 12000,
  ) {}

  private dialog(leaving = false) {
    return [
      ...this.document.querySelectorAll<HTMLElement>(
        'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
      ),
    ].some(
      (node) =>
        rendered(node) &&
        !(
          this.config.campaignOnly &&
          (leaving || this.contact.pending) &&
          (contactDialog(node, leaving) ||
            (businessPreview &&
              this.contact instanceof BusinessContactCheck &&
              this.contact.ownsEditorDialog(node)))
        ),
    );
  }
  private editor(allowHidden = false) {
    const editor = select(
      this.document,
      this.config.selectors.composer,
    ).element;
    if (
      !editor?.matches('#main footer [contenteditable="true"]') ||
      (!allowHidden && !rendered(editor)) ||
      this.document.querySelectorAll('#main footer [contenteditable="true"]')
        .length !== 1
    )
      return null;
    return editor;
  }
  private empty(editor: HTMLElement) {
    return (
      composerText(editor) === '' &&
      !editor.textContent &&
      !editor.querySelector('img')
    );
  }
  private conversation(editor: HTMLElement) {
    const main = editor.closest<HTMLElement>('#main');
    if (
      !main ||
      this.document.querySelectorAll('#main').length !== 1 ||
      main.querySelectorAll('header').length !== 1
    )
      return null;
    const bar = main.querySelector<HTMLElement>('header');
    if (!bar || !rendered(bar)) return null;
    const list = scoped(
      main,
      this.config.selectors.messageList,
      (node) =>
        !node.contains(editor) &&
        !node.contains(bar) &&
        !node.closest('footer, header'),
    );
    if (!list) return null;
    const header = titleElement(bar, this.config.selectors.chatHeader);
    return header ? { bar, header, list } : null;
  }
  preflight(destination = false): 'OK' | 'DRAFT' | 'WAIT' {
    if (this.stopped) return 'WAIT';
    if (
      businessPreview &&
      this.contact instanceof BusinessContactCheck &&
      this.contact.hasOpenEditor(this.document)
    )
      return 'WAIT';
    if (!destination && this.config.campaignOnly) {
      // Safe departure is weaker than recipient verification. WhatsApp
      // may retain a hidden editor while resizing the contact drawer.
      // Every mounted editor must be empty and exactly one known editor
      // must be visible. This does not authorize inserting or sending text.
      const editors = [
        ...this.document.querySelectorAll<HTMLElement>(
          '#main footer [contenteditable="true"]',
        ),
      ];
      if (editors.some((editor) => !this.empty(editor))) return 'DRAFT';
      if (this.dialog(true)) return 'WAIT';
      const mainCount = this.document.querySelectorAll('#main').length;
      if (mainCount > 1) return 'WAIT';
      if (mainCount === 1) {
        const visible = editors.filter(rendered);
        return visible.length === 1 &&
          matches(visible[0]!, this.config.selectors.composer)
          ? 'OK'
          : 'WAIT';
      }
    }
    if (this.dialog(!destination)) return 'WAIT';
    if (destination && this.document.visibilityState !== 'visible')
      return 'WAIT';
    if (!this.document.querySelector('#main')) {
      if (destination) return 'WAIT';
      const side = select(
        this.document,
        (this.config.selectors.unread ?? defaultUnreadSelectors).pane,
      ).element;
      return side && rendered(side) ? 'OK' : 'WAIT';
    }
    const editor = this.editor();
    if (!editor) return 'WAIT';
    if (!this.empty(editor)) return 'DRAFT';
    if (destination && !this.conversation(editor)) return 'WAIT';
    return 'OK';
  }

  private target(
    phone: string,
    phase: 'stage' | 'verify' | 'confirm' = 'verify',
  ): Target | null {
    if (this.stopped || this.document.visibilityState !== 'visible')
      return null;
    if (this.dialog()) {
      this.detail = 'DIALOG_BLOCKED';
      return null;
    }
    const editor = this.editor(phase === 'stage' && this.contact.pending);
    if (!editor) {
      this.detail = 'COMPOSER_MISSING';
      return null;
    }
    this.detail = 'HEADER_UNVERIFIED';
    const pane = this.conversation(editor);
    if (!pane) return null;
    const match = recipient(pane, phone, this.config.selectors);
    this.missingPhone = !!match && !match.verified;
    if (!match) return null;
    let field: HTMLElement | null = null;
    const known =
      !match.verified &&
      !!match.peer &&
      match.peer === this.knownPeer &&
      !this.contact.pending &&
      !hasContactDrawer(this.document);
    let proof: Target['proof'];
    if (known) proof = 'KNOWN_PEER';
    else if (!match.verified || this.contact.pending) {
      field = this.contact.check(
        { ...pane, editor, title: match.title, id: match.id },
        phone,
        phase === 'stage' && !!this.config.campaignOnly && this.empty(editor),
        phase === 'confirm',
      );
      if (!field) {
        this.detail =
          businessPreview && this.contact instanceof BusinessContactCheck
            ? (this.contact.verificationStep ?? this.contact.detail)
            : this.contact.detail;
        return null;
      }
      proof = 'CONTACT_INFO';
    } else
      proof = numberInTitle(match.title) === phone ? 'PHONE_TITLE' : 'PHONE_ID';
    this.detail =
      businessPreview &&
      proof === 'CONTACT_INFO' &&
      this.contact instanceof BusinessContactCheck
        ? (this.contact.verificationStep ?? proof)
        : proof;
    // A drawer can hide the composer on narrower layouts. We can keep
    // reading recipient details while it is hidden, but cannot stage text.
    if (!rendered(editor)) {
      this.missingPhone = false;
      this.detail = 'COMPOSER_MISSING';
      return null;
    }
    return {
      phone,
      title: match.title,
      id: match.id,
      peer: match.peer,
      proof,
      header: pane.header,
      list: pane.list,
      editor,
      field,
    };
  }
  private mountedTarget(target: Target, afterClick = false) {
    const current = this.target(
      target.phone,
      afterClick ? 'confirm' : 'verify',
    );
    // A previously empty conversation can gain its first public chat ID on send.
    return current?.header === target.header &&
      current.editor === target.editor &&
      current.list === target.list &&
      current.field === target.field &&
      current.title === target.title &&
      // Cached proof must remain the same throughout this attempt. Never
      // adopt a name, a different peer or a newly opened contact drawer.
      ((target.proof !== 'KNOWN_PEER' && current.proof !== 'KNOWN_PEER') ||
        target.proof === current.proof) &&
      (current.peer === target.peer ||
        (afterClick && !target.peer && current.proof !== 'KNOWN_PEER'))
      ? current
      : null;
  }
  private mounted(target: Target) {
    return !!this.mountedTarget(target);
  }
  private control({ target, insertion, text }: Draft) {
    if (this.observer?.takeRecords().length) this.dispose();
    if (
      !this.mounted(target) ||
      insertion.interrupted ||
      !insertion.matches() ||
      composerText(target.editor) !== text
    )
      return null;
    return resolveSendControl(target.editor, this.config.selectors.sendButton)
      .button;
  }
  identity(): { title: string; id: string } | null {
    const target = this.verified;
    if (target && this.mounted(target) && this.empty(target.editor))
      return { title: target.title, id: target.id };
    const draft = this.staged;
    if (!draft || !this.control(draft)) return null;
    const { title, id } = draft.target;
    return { title, id };
  }

  private async finishUnverified(
    phone: string,
  ): Promise<'UNVERIFIED' | 'BLOCKED'> {
    if (
      businessPreview &&
      this.contact instanceof BusinessContactCheck &&
      this.contact.editorPending
    )
      return this.block('WEB_CHANGED');
    // No spreadsheet text or send claim exists at this point. A Contact
    // info layout remount can invalidate proof of this recipient without
    // preventing departure to the next independently verified phone link.
    const departure = this.preflight();
    if (departure === 'DRAFT') return this.block('WEB_DRAFT');
    if (departure === 'OK') return 'UNVERIFIED';
    if (this.contact.detail === 'CHAT_CHANGED')
      return this.block('WEB_CHANGED');
    const editor = this.editor(true);
    if (editor && !this.empty(editor)) return this.block('WEB_DRAFT');
    // When the message box is still usable, the next phone-link navigation
    // will discard the info drawer without any additional interaction.
    if (!this.contact.pending) return 'UNVERIFIED';
    if (!editor || this.dialog(true)) return this.block('WEB_CHANGED');
    const pane = this.conversation(editor);
    const match = pane && recipient(pane, phone, this.config.selectors);
    if (!pane || !match) return this.block('WEB_CHANGED');
    const panel = this.contact.dismissUnverified({ ...pane, ...match, editor });
    if (!panel) return this.block('WEB_CHANGED');
    const end = Date.now() + 1500;
    for (;;) {
      if (this.document.visibilityState !== 'visible')
        return this.block('WEB_TAB');
      if (this.stopped) return this.block('WEB_STOPPED');
      const current = this.editor(true);
      if (current && !this.empty(current)) return this.block('WEB_DRAFT');
      if (!rendered(panel) && this.preflight() === 'OK') {
        const active = current && this.conversation(current);
        const identity =
          active && recipient(active, phone, this.config.selectors);
        if (
          !identity ||
          identity.title !== match.title ||
          identity.id !== match.id
        )
          return this.block('WEB_CHANGED');
        return 'UNVERIFIED';
      }
      if (Date.now() >= end) return this.block('WEB_CHANGED');
      await poll();
    }
  }

  private async checkKnownPeer(phone: string, hint: WebIdentityHint) {
    if (
      !this.config.campaignOnly ||
      this.stopped ||
      this.document.visibilityState !== 'visible' ||
      this.contact.pending ||
      this.dialog()
    )
      return;
    const editor = this.editor();
    const pane = editor && this.empty(editor) && this.conversation(editor);
    const match = pane && recipient(pane, phone, this.config.selectors);
    if (
      !match ||
      match.verified ||
      !match.peer ||
      hasContactDrawer(this.document)
    )
      return;
    const peer = OpaquePeerSchema.safeParse(match.peer);
    if (!peer.success || this.lastCheckedPeer === peer.data) return;
    this.knownPeer = undefined;
    this.lastCheckedPeer = peer.data;
    // The worker's fingerprint comes from a prior direct verification.
    // Hash only a currently rendered, consistent peer in this chat.
    // The next target() call rechecks the live DOM after the async digest.
    try {
      if ((await opaquePeerHash(hint.salt, peer.data)) === hint.peerHash)
        this.knownPeer = peer.data;
    } catch {
      // A failed digest is no proof. Fresh direct checks remain available.
    }
  }

  async identify(
    phone: string,
    hint?: WebIdentityHint,
  ): Promise<'READY' | 'UNVERIFIED' | 'BLOCKED'> {
    if (this.used || this.stopped) return this.block('WEB_STOPPED');
    this.used = true;
    this.document.addEventListener('visibilitychange', this.visibility, true);
    this.document.addEventListener('freeze', this.cancel, true);
    this.document.defaultView?.addEventListener('pagehide', this.cancel, true);
    for (const event of ['pointerdown', 'keydown', 'drop', 'paste'])
      this.document.addEventListener(event, this.intervene, true);
    try {
      const end = Date.now() + this.readyWaitMs;
      let target: Target | null = null;
      for (;;) {
        if (this.document.visibilityState !== 'visible')
          return this.block('WEB_TAB');
        if (this.stopped) return this.block('WEB_STOPPED');
        const editor = this.editor(this.contact.pending);
        if (editor && !this.empty(editor)) return this.block('WEB_DRAFT');
        if (target && this.mounted(target)) break;
        if (Date.now() >= end) return await this.finishUnverified(phone);
        if (hint) {
          await this.checkKnownPeer(phone, hint);
          if (this.stopped) return this.block('WEB_STOPPED');
          if (Date.now() >= end) return await this.finishUnverified(phone);
        }
        target = this.target(phone, 'stage');
        await poll();
      }
      // Pin the verified destination across the worker's takeover check.
      // No focus, insertion or send control lookup is needed for a held chat.
      this.watch(target);
      this.verified = target;
      return 'READY';
    } catch {
      return this.block('WEB_CHANGED');
    } finally {
      if (!this.verified) this.dispose();
    }
  }

  async stage(phone: string, text: string): Promise<'READY' | 'BLOCKED'> {
    const target = this.verified;
    this.verified = undefined;
    if (!target || this.stopped) return this.block('WEB_STOPPED');
    let insertion: ComposerInsertion | undefined;
    try {
      if (
        this.observer?.takeRecords().length ||
        target.phone !== phone ||
        !this.mounted(target)
      )
        return this.block('WEB_CHANGED');
      this.observer?.disconnect();
      if (!this.empty(target.editor)) return this.block('WEB_DRAFT');
      if (text.trim() !== text || !text) return this.block('WEB_INSERT');
      // Focus can synchronously remount the editor or switch the active chat.
      target.editor.focus();
      if (!this.mounted(target)) return this.block('WEB_CHANGED');
      if (!this.empty(target.editor)) return this.block('WEB_DRAFT');
      insertion = new ComposerInsertion(this.document, this.config, text);
      if (!insertion.insert()) return this.block('WEB_INSERT');
      const draft = { target, insertion, text };
      const deadline =
        Date.now() + (this.config.selectors.sendButtonWaitMs ?? 3000);
      while (!this.control(draft)) {
        if (this.stopped || insertion.interrupted)
          return this.block('WEB_STOPPED');
        if (!this.mounted(target)) return this.block('WEB_CHANGED');
        if (Date.now() >= deadline)
          return this.block(
            composerText(target.editor) === text ? 'WEB_CONTROL' : 'WEB_INSERT',
          );
        await poll();
      }
      // Detect even a temporary switch/edit during the worker's final checks.
      this.watch(target);
      this.staged = draft;
      return 'READY';
    } catch {
      return this.block('WEB_CHANGED');
    } finally {
      if (!this.staged) {
        insertion?.dispose();
        this.dispose();
      }
    }
  }

  private watch(target: Target) {
    this.observer = new MutationObserver(this.cancel);
    for (const node of [target.header, target.editor, target.field]) {
      if (!node) continue;
      this.observer.observe(node, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          'title',
          'data-chat-id',
          'contenteditable',
          'href',
          'hidden',
          'aria-hidden',
        ],
      });
    }
    if (target.proof === 'KNOWN_PEER') {
      // Detect even temporary changes to the public IDs while the worker
      // checks the pause or authorizes the click. Rechecks remain required.
      const main = target.editor.closest('#main');
      if (main)
        this.observer.observe(main, {
          subtree: true,
          attributes: true,
          attributeFilter: [
            'data-chat-id',
            'data-id',
            'hidden',
            'aria-hidden',
            'inert',
          ],
        });
      this.observer.observe(target.list, { subtree: true, childList: true });
    }
  }

  async commit(): Promise<'SENT' | 'UNKNOWN' | 'BLOCKED'> {
    const draft = this.staged;
    if (!draft) return 'BLOCKED';
    this.staged = undefined;
    const { target, insertion, text } = draft;
    const { selectors } = this.config;
    let clicked = false;
    try {
      const before = messageNodes(target.list, selectors);
      const ids = new Set(
        before.map((node) => messageDomId(node, target.list)),
      );
      const button = this.control(draft);
      if (!button) return 'BLOCKED';
      this.observer?.disconnect();
      if (businessPreview && this.contact instanceof BusinessContactCheck)
        this.contact.dispose();
      clicked = true;
      button.click();
      const deadline = Date.now() + (selectors.sendButtonWaitMs ?? 3000);
      for (;;) {
        // The native click can generate a trusted input event to clear the
        // editor. User gestures still cancel through the document listeners.
        const current = this.mountedTarget(target, true);
        if (!current || !insertion.attached) return 'UNKNOWN';
        if (insertion.cleared()) {
          const rows = messageNodes(target.list, selectors);
          const last = rows.at(-1);
          if (
            last &&
            !before.includes(last) &&
            messageDirection(last, selectors) === 'outgoing'
          ) {
            const id = messageDomId(last, target.list);
            const fresh = id
              ? !ids.has(id)
              : rows.length === before.length + 1 &&
                before.every((node, i) => rows[i] === node);
            const body = select(last, selectors.messageText).element;
            if (
              fresh &&
              body &&
              rendered(body) &&
              composerText(body) === text
            ) {
              // Only confirmed outgoing text following direct verification
              // can reveal the first visible opaque peer of an empty chat.
              if (
                target.proof !== 'KNOWN_PEER' &&
                current.proof !== 'KNOWN_PEER' &&
                current.peer &&
                OpaquePeerSchema.safeParse(current.peer).success
              )
                this.confirmedOpaquePeer = current.peer;
              return 'SENT';
            }
          }
        }
        if (Date.now() >= deadline) return 'UNKNOWN';
        await poll();
      }
    } catch {
      return clicked ? 'UNKNOWN' : 'BLOCKED';
    } finally {
      insertion.dispose();
      this.dispose();
    }
  }

  dispose(): void {
    this.stopped = true;
    if (businessPreview && this.contact instanceof BusinessContactCheck)
      this.contact.dispose();
    this.verified = undefined;
    this.observer?.disconnect();
    this.staged?.insertion.dispose();
    this.staged = undefined;
    this.document.removeEventListener(
      'visibilitychange',
      this.visibility,
      true,
    );
    this.document.removeEventListener('freeze', this.cancel, true);
    this.document.defaultView?.removeEventListener(
      'pagehide',
      this.cancel,
      true,
    );
    for (const event of ['pointerdown', 'keydown', 'drop', 'paste'])
      this.document.removeEventListener(event, this.intervene, true);
  }
}
