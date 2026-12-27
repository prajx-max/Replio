import type { AdapterStatus } from '@assistant/contracts';
import { composerText } from './composer.js';

type SendControl = {
  state: NonNullable<AdapterStatus['sendControl']>;
  button: HTMLElement | null;
  index: number;
};

function unavailable(
  state: Exclude<SendControl['state'], 'READY'>,
): SendControl {
  return { state, button: null, index: -1 };
}

function usable(button: HTMLElement): boolean {
  if (
    !button.isConnected ||
    button.matches(':disabled') ||
    button.closest(
      '[disabled], [hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]',
    )
  )
    return false;
  if (
    button.matches(
      '[aria-label="Voice message" i], [aria-label="Record voice message" i], [aria-label="Microphone" i]',
    ) ||
    [
      ...button.querySelectorAll(
        '[data-icon="mic"], [data-icon="wds-ic-mic-filled"], [data-icon="ptt"]',
      ),
    ].some((icon) => !hiddenMarker(icon, button))
  )
    return false;
  // Chromium supplies checkVisibility. Document visibility is a separate
  // opt-in decision and a minimized tab can still have a rendered control.
  const view = button.ownerDocument.defaultView;
  if (!view) return false;
  if (button.checkVisibility)
    return (
      button.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
      }) && view.getComputedStyle(button).pointerEvents !== 'none'
    );
  for (let node: HTMLElement | null = button; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      style.opacity === '0' ||
      (node === button && style.pointerEvents === 'none')
    )
      return false;
  }
  return true;
}

function hiddenMarker(marker: Element, button: HTMLElement) {
  // During an icon swap the outgoing glyph can still be in the DOM.
  // aria-hidden on a decorative span alone says nothing about visibility.
  for (
    let node: Element | null = marker;
    node && node !== button;
    node = node.parentElement
  ) {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (
      node.hasAttribute('hidden') ||
      style?.display === 'none' ||
      style?.visibility === 'hidden' ||
      style?.opacity === '0'
    )
      return true;
  }
  return false;
}

/** Resolve the actual clickable ancestor, not the decorative (often
 * aria-hidden) SVG. Never promote a plain icon or guess by button position. */
export function resolveSendControl(
  composer: HTMLElement | null,
  selectors: string[],
): SendControl {
  const footer = composer?.closest('footer');
  const main = footer?.closest('#main');
  if (
    !composer?.isConnected ||
    !main ||
    !footer ||
    composer.getAttribute('contenteditable') !== 'true'
  )
    return unavailable('NO_COMPOSER');
  const draft = composerText(composer);
  if (draft === null) return unavailable('UNREADABLE');
  if (draft === '') return unavailable('EMPTY');

  const seen = new Set<HTMLElement>();
  let ready: SendControl | undefined;
  for (const [index, selector] of selectors.entries()) {
    let markers: NodeListOf<Element>;
    try {
      markers = main.querySelectorAll(selector);
    } catch {
      continue; // An invalid custom selector must not disable later fallbacks.
    }
    for (const marker of markers) {
      if (!footer.contains(marker)) continue;
      const button = marker.closest('button, [role="button"]');
      if (
        !(button instanceof HTMLElement) ||
        seen.has(button) ||
        button.closest('footer') !== footer ||
        button.closest(
          'dialog, [role="dialog"], [role="menu"], [role="listbox"], [contenteditable="true"]',
        ) ||
        button.contains(composer) ||
        composer.contains(marker) ||
        hiddenMarker(marker, button)
      )
        continue;
      seen.add(button);
      if (!usable(button)) continue;
      if (ready) return unavailable('AMBIGUOUS');
      ready = { state: 'READY', button, index };
    }
  }
  return ready ?? unavailable(seen.size ? 'DISABLED' : 'MISSING');
}
