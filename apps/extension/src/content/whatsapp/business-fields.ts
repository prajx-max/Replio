import { numberInTitle, rendered } from './campaign-recipient.js';

const controlsSelector =
  'input,select,[role="textbox"],[contenteditable="true"],[role="combobox"],button,[role="button"],[aria-haspopup="listbox"]';
const drawerSelector = '[data-testid="save-contact-drawer"]';
const phoneSelector = 'input[data-testid="phone-number-input"]';
const countrySelector =
  'select,button,[role="button"],[role="combobox"],[aria-haspopup="listbox"]';
const drawerCountrySelector =
  '[data-testid="country-selector"],[data-testid="country-code-selector"],div[tabindex="0"],span[tabindex="0"]';
const countryValue = /^(?:[A-Z]{2}\s*)?(\+[1-9]\d{0,2})$/u;
const unrelated =
  'header,footer,nav,a,[data-testid*="note"],[data-testid*="about"],[data-testid*="description"],[aria-label="Notes" i],[aria-label="About" i]';
const clean = (text: string | null) =>
  (text ?? '')
    .normalize('NFC')
    .replace(/[\u061c\u200e\u200f\u2066-\u2069]/gu, '')
    .trim()
    .replace(/\s+/gu, ' ');

function label(node: HTMLElement, panel: HTMLElement) {
  if (node.hasAttribute('aria-label'))
    return clean(node.getAttribute('aria-label'));
  const id = node.getAttribute('aria-labelledby');
  if (id) {
    const el = panel.ownerDocument.getElementById(id);
    return el && panel.contains(el) && rendered(el)
      ? clean(el.textContent)
      : '';
  }
  if (node instanceof HTMLInputElement || node instanceof HTMLSelectElement) {
    const linked = node.labels?.[0];
    if (linked && panel.contains(linked) && rendered(linked)) {
      if (!linked.contains(node)) return clean(linked.textContent);
      // A wrapping label can include the text of every nested country option.
      const caption = [...linked.childNodes]
        .filter((child) => !child.contains(node))
        .map((child) => child.textContent)
        .join(' ');
      return clean(caption);
    }
  }
  // Resolve a floating label only within this control's own wrapper.
  for (
    let slot: HTMLElement | null = node;
    slot && slot !== panel;
    slot = slot.parentElement
  ) {
    const single =
      slot.parentElement?.querySelectorAll(controlsSelector).length === 1;
    let prev = slot.previousElementSibling;
    while (prev?.matches('[aria-hidden="true"],[hidden]'))
      prev = prev.previousElementSibling;
    for (const sibling of [prev, single && slot.nextElementSibling]) {
      if (
        !(sibling instanceof HTMLElement) ||
        sibling.matches(controlsSelector) ||
        sibling.querySelector(controlsSelector) ||
        !rendered(sibling)
      )
        continue;
      const text = clean(sibling.textContent);
      if (
        /^(first name|last name|country( code| selector)?|phone( number)?)$/iu.test(
          text,
        )
      )
        return text;
    }
    if (!single) break;
  }
  return clean(node.getAttribute('placeholder'));
}

function value(node: HTMLElement) {
  if (node instanceof HTMLInputElement) return clean(node.value);
  if (node instanceof HTMLSelectElement)
    return node.selectedOptions.length === 1
      ? clean(node.selectedOptions[0]!.textContent)
      : '';
  return clean(node.innerText ?? node.textContent);
}

function owner(node: HTMLElement) {
  return node instanceof HTMLInputElement ||
    node instanceof HTMLSelectElement ||
    node instanceof HTMLButtonElement
    ? node.form
    : node.closest('form');
}

function pickerValue(node: HTMLElement) {
  // A picker can include the floating Country caption in the same button.
  return value(node).replace(/^Country(?: code| selector)?\s*/u, '');
}

function confirmationAfter(
  panel: HTMLElement,
  phone: HTMLElement,
  dedicatedForm: boolean,
) {
  const form = owner(phone);
  const walker = panel.ownerDocument.createTreeWalker(
    dedicatedForm ? panel : (form ?? panel),
    NodeFilter.SHOW_TEXT,
  );
  let found: HTMLElement | null = null;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const message = clean(text.nodeValue);
    if (!/^This phone number\b/iu.test(message)) continue;
    const element = text.parentElement;
    const statusForm = element?.closest('form');
    if (
      !element ||
      !(
        phone.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING
      ) ||
      element.closest(
        unrelated +
          ',[contenteditable],button,select,[role="button"],[role="textbox"]',
      ) ||
      (statusForm !== form && !(dedicatedForm && !statusForm)) ||
      !rendered(element)
    )
      continue;
    if (found || !/^This phone number is on WhatsApp\.?$/iu.test(message))
      return null;
    found = element;
  }
  return found;
}

type PhoneProof = {
  phone: string;
  field: HTMLElement;
  controls: HTMLElement[];
  values: string[];
  confirmation: HTMLElement | null;
};

// Called only with the active contact's newly opened editor. The caller must
// compare all digits to the reviewed row and recheck these nodes and values.
export function savedContactPhone(
  panel: HTMLElement,
  title: string,
): PhoneProof | 'NAME_NOT_FOUND' | 'AMBIGUOUS_PHONE' | 'PHONE_NOT_FOUND' {
  if (!rendered(panel)) return 'PHONE_NOT_FOUND';
  const drawers = [
    ...(panel.matches(drawerSelector) ? [panel] : []),
    ...panel.querySelectorAll<HTMLElement>(drawerSelector),
  ];
  if (drawers.length > 1) return 'AMBIGUOUS_PHONE';
  const [drawer] = drawers;
  const scope = drawer ?? panel;
  const selector = drawer
    ? controlsSelector + ',' + drawerCountrySelector
    : controlsSelector;
  const picker = drawer
    ? countrySelector + ',' + drawerCountrySelector
    : countrySelector;
  const inputs = [...scope.querySelectorAll<HTMLElement>(selector)]
    .filter((node) => !node.closest(unrelated) && !node.querySelector(selector))
    .map((node) => ({ node, name: label(node, scope) }));
  const fields = (pattern: RegExp, selector: string) =>
    inputs
      .filter(({ name, node }) => pattern.test(name) || node.matches(selector))
      .map(({ node }) => node);
  const first = fields(/^First name$/iu, 'input[autocomplete="given-name"]');
  const last = fields(/^Last name$/iu, 'input[autocomplete="family-name"]');
  const names = [...first, ...last];
  if (
    !first[0] ||
    first.length !== 1 ||
    last.length > 1 ||
    names.some(
      (node) =>
        !node.matches(
          'input[type="text"],input:not([type]),[role="textbox"],[contenteditable="true"]',
        ) || !rendered(node),
    ) ||
    !clean(title) ||
    clean(names.map(value).join(' ')) !== clean(title)
  )
    return 'NAME_NOT_FOUND';

  const codes = inputs
    .filter(
      ({ name, node }) =>
        /^Country( code| selector)?$/iu.test(name) ||
        node.matches('input[autocomplete="tel-country-code"]') ||
        // Some country pickers expose only the selected ISO and dial code.
        (drawer &&
          node.matches(picker) &&
          (!name ||
            name === pickerValue(node) ||
            /^Select country$/iu.test(name)) &&
          /^[A-Z]{2}\s*\+[1-9]\d{0,2}$/u.test(pickerValue(node))),
    )
    .map(({ node }) => node);
  const numbers = fields(
    /^Phone( number)?$/iu,
    'input[type="tel"],input[autocomplete="tel"],input[autocomplete="tel-national"],' +
      phoneSelector,
  ).filter((node) => !codes.includes(node));
  if (numbers.length > 1 || codes.length > 1) return 'AMBIGUOUS_PHONE';
  const [field] = numbers;
  const [code] = codes;
  const controls = [...names, ...codes, ...numbers];
  const form = owner(first[0]);
  // The saved-contact drawer wraps each field separately. Only its exact
  // phone input in a dedicated form can use sibling fields and a status
  // outside that form. Do not join unrelated forms in generic editors.
  const phoneForm = field?.closest('form');
  const dedicatedForm = !!(
    drawer &&
    field &&
    code &&
    phoneForm &&
    field.matches(
      phoneSelector + '[type="text"][aria-label="Phone number" i]',
    ) &&
    phoneForm.querySelectorAll(
      'input,select,textarea,[contenteditable="true"],[role="textbox"]',
    ).length === 1
  );
  if (
    !field ||
    !field.matches(
      'input[type="tel"],input[type="text"],input:not([type]),[role="textbox"],[contenteditable="true"]',
    ) ||
    new Set(controls).size !== controls.length ||
    controls.some((node) => {
      const fieldForm = owner(node);
      return (
        (!dedicatedForm && fieldForm !== form) ||
        node.closest('form') !== fieldForm ||
        (fieldForm && !scope.contains(fieldForm)) ||
        !rendered(node) ||
        node.matches(':invalid') ||
        node.closest('[aria-invalid="true"],[role="status"]') ||
        (node instanceof HTMLInputElement &&
          node.hasAttribute('value') &&
          node.defaultValue !== node.value)
      );
    })
  )
    return 'PHONE_NOT_FOUND';

  // Never infer a prefix from the spreadsheet, locale or digit count.
  const local = value(field);
  const explicitPhone = /^Phone( number)?$/iu.test(label(field, scope));
  if (
    !explicitPhone &&
    !field.matches(
      'input[autocomplete="tel"],input[autocomplete="tel-national"]',
    )
  )
    return 'PHONE_NOT_FOUND';
  let confirmation: HTMLElement | null = null;
  let prefix = '';
  if (code) {
    if (!/^[\d\s()-]+$/u.test(local)) return 'PHONE_NOT_FOUND';
    if (code.matches(picker)) {
      if (code.getAttribute('aria-expanded') === 'true')
        return 'PHONE_NOT_FOUND';
      prefix = pickerValue(code).match(countryValue)?.[1] ?? '';
    } else if (
      code instanceof HTMLInputElement &&
      (code.readOnly || code.disabled)
    ) {
      prefix = value(code);
    }
    if (!/^\+[1-9]\d{0,2}$/u.test(prefix)) return 'PHONE_NOT_FOUND';
    if (dedicatedForm || code.matches(picker)) {
      confirmation = confirmationAfter(scope, field, dedicatedForm);
      if (!confirmation || !explicitPhone) return 'PHONE_NOT_FOUND';
    }
  }
  if (
    !confirmation &&
    !(field instanceof HTMLInputElement && (field.readOnly || field.disabled))
  )
    return 'PHONE_NOT_FOUND';
  const phone = numberInTitle(prefix + local);
  return phone
    ? { phone, field, controls, values: controls.map(value), confirmation }
    : 'PHONE_NOT_FOUND';
}
