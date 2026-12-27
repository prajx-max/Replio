// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { savedContactPhone } from '../src/content/whatsapp/business-fields.js';

const title = 'Jamie North';

function editor() {
  const panel = document.createElement('aside');
  panel.innerHTML = `
    <header><h2>Edit contact</h2><button>Delete</button></header>
    <form>
      <input aria-label="First name" value="Jamie">
      <input aria-label="Last name" value="North">
      <button role="combobox" aria-label="Country" type="button">IN +91</button>
      <input type="tel" aria-label="Phone" value="90000 00001">
      <span role="status">This phone number is on WhatsApp.</span>
      <button>Save</button>
    </form>`;
  document.body.append(panel);
  const phone = panel.querySelector<HTMLInputElement>('input[type="tel"]')!;
  const country = panel.querySelector<HTMLButtonElement>('[role="combobox"]')!;
  const status = panel.querySelector<HTMLElement>('[role="status"]')!;
  const check = () => savedContactPhone(panel, title);
  return { panel, phone, country, status, check };
}

function separatePhoneForm() {
  const panel = document.createElement('div');
  panel.dataset.testid = 'drawer-right';
  panel.innerHTML = `
    <div data-testid="save-contact-drawer">
      <header><button>Back</button><h2>Edit contact</h2><button>Delete</button></header>
      <form>
        <div><span>First name</span><input value="Jamie"></div>
        <input aria-label="Last name" value="North">
      </form>
      <section>
        <div><span>Country</span><div role="button">IN +91</div></div>
        <div><span>Phone</span>
          <form>
            <div aria-hidden="true">90000 00002</div>
            <input type="text" data-testid="phone-number-input" aria-label="Phone number"
              aria-invalid="false" value="90000 00001">
          </form>
        </div>
        <span role="status">This phone number is on WhatsApp.</span>
      </section>
      <button>Save</button>
    </div>`;
  document.body.append(panel);
  const drawer = panel.querySelector<HTMLElement>(
    '[data-testid="save-contact-drawer"]',
  )!;
  const phone = drawer.querySelector<HTMLInputElement>(
    '[data-testid="phone-number-input"]',
  )!;
  const country = drawer.querySelector<HTMLElement>('[role="button"]')!;
  const status = drawer.querySelector<HTMLElement>('[role="status"]')!;
  const check = () => savedContactPhone(panel, title);
  return { panel, drawer, phone, country, status, check };
}

describe('Business contact phone fields', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('waits for the explicit WhatsApp confirmation and only reads the editor', () => {
    const { panel, phone, status, country, check } = editor();
    const interaction = vi.fn();
    for (const type of ['click', 'input', 'change', 'submit', 'focusin'])
      panel.addEventListener(type, interaction);
    const setters = [...panel.querySelectorAll('input')].map((input) =>
      vi.spyOn(input, 'value', 'set'),
    );
    status.remove();
    expect(check()).toBe('PHONE_NOT_FOUND');
    phone.after(status);
    const proof = check();
    if (typeof proof === 'string') throw Error(proof);
    expect(proof.phone).toBe('919000000001');
    expect(proof.field).toBe(phone);
    expect(proof.confirmation).toBe(status);
    expect(proof.controls.slice(-2)).toEqual([country, phone]);
    expect(proof.values).toEqual(['Jamie', 'North', 'IN +91', '90000 00001']);
    for (const setter of setters) expect(setter).not.toHaveBeenCalled();
    expect(interaction).not.toHaveBeenCalled();
  });

  it('reads the selected country and floating labels without altering either', () => {
    const { country, phone, check } = editor();
    country.outerHTML =
      '<label for="country">Country</label><select id="country"><option>IN +91</option><option selected>US +1</option></select>';
    phone.removeAttribute('aria-label');
    phone.defaultValue = '202 555 0101';
    phone.insertAdjacentHTML('beforebegin', '<span>Phone</span>');
    expect(check()).toMatchObject({ phone: '12025550101' });
    expect(document.querySelector('select')!.selectedIndex).toBe(1);
  });

  it('accepts an explicitly read-only international phone field without inferring any digits', () => {
    const { country, phone, status, check } = editor();
    country.remove();
    status.remove();
    phone.readOnly = true;
    expect(check()).toBe('PHONE_NOT_FOUND');
    phone.defaultValue = '+1 202 555 0101';
    expect(check()).toMatchObject({ phone: '12025550101', confirmation: null });
    phone.readOnly = false;
    expect(check()).toBe('PHONE_NOT_FOUND');
  });

  it('reads wrapping labels without combining multiple country options', () => {
    const { country, phone, check } = editor();
    country.outerHTML =
      '<label>Country<select><option>IN +91</option><option>US +1</option></select></label>';
    phone.removeAttribute('aria-label');
    const label = document.createElement('label');
    phone.before(label);
    label.append('Phone', phone);
    expect(check()).toMatchObject({ phone: '919000000001' });
  });

  it('binds the saved contact phone to the visible country and delayed drawer confirmation', () => {
    const { drawer, phone, country, status, check } = separatePhoneForm();
    const interaction = vi.fn();
    for (const type of ['click', 'input', 'change', 'submit', 'focusin'])
      drawer.addEventListener(type, interaction);
    status.remove();
    expect(check()).toBe('PHONE_NOT_FOUND');
    phone.form!.after(status);
    const before = drawer.outerHTML;
    const proof = check();
    if (typeof proof === 'string') throw Error(proof);
    expect(proof.phone).toBe('919000000001');
    expect(proof.controls.slice(-2)).toEqual([country, phone]);
    expect(proof.values).toEqual(['Jamie', 'North', 'IN +91', '90000 00001']);
    expect(proof.confirmation).toBe(status);
    expect(savedContactPhone(drawer, title)).toEqual(proof);
    expect(drawer.outerHTML).toBe(before);
    expect(interaction).not.toHaveBeenCalled();
  });

  it.each([
    '<button aria-label="Country">IN +91</button>',
    '<div role="combobox">IN +91</div>',
    '<div tabindex="0"><span>IN</span><span>+91</span></div>',
    '<div data-testid="country-selector">IN +91</div>',
    '<button aria-label="Select country"><span>Country</span><span>IN +91</span></button>',
    '<button aria-label="IN +91">IN +91</button>',
    '<input readonly aria-label="Country" value="+91">',
    '<span>Country</span><div role="button">+91</div>',
  ])('reads the visible saved country choice in %s', (markup) => {
    const { country, check } = separatePhoneForm();
    country.parentElement!.outerHTML = markup;
    expect(check()).toMatchObject({ phone: '919000000001' });
  });

  it('reads individual name forms with floating labels after the controls', () => {
    const { drawer, check } = separatePhoneForm();
    drawer.querySelector('form')!.outerHTML = `
      <div><form><div aria-hidden="true"></div><input value="Jamie"></form><span>First name</span></div>
      <div><form><div aria-hidden="true"></div><input value="North"></form><span>Last name</span></div>`;
    expect(check()).toMatchObject({ phone: '919000000001' });
  });

  it.each([
    'generic editor',
    'two editors',
    'wrong name',
    'foreign name form',
    'missing phone marker',
    'wrong phone label',
    'second phone',
    'extra input in phone form',
    'changed phone',
    'missing country',
    'hidden country',
    'ambiguous country',
    'unlabelled prefix only',
    'country in notes',
    'country outside editor',
    'confirmation outside editor',
    'confirmation in notes',
    'confirmation in another form',
    'confirmation before phone',
    'negative confirmation',
    'duplicate confirmation',
  ])('rejects a split phone form with %s', (scenario) => {
    const { panel, drawer, phone, country, status, check } =
      separatePhoneForm();
    const first = drawer.querySelector('input')!;
    if (scenario === 'generic editor') delete drawer.dataset.testid;
    if (scenario === 'two editors') panel.append(drawer.cloneNode(true));
    if (scenario === 'wrong name') first.defaultValue = 'Dana';
    if (scenario === 'foreign name form') {
      const form = document.createElement('form');
      form.id = 'foreign';
      panel.append(form);
      first.setAttribute('form', form.id);
    }
    if (scenario === 'missing phone marker') delete phone.dataset.testid;
    if (scenario === 'wrong phone label')
      phone.setAttribute('aria-label', 'Notes');
    if (scenario === 'second phone') drawer.append(phone.cloneNode(true));
    if (scenario === 'extra input in phone form')
      phone.after(document.createElement('input'));
    if (scenario === 'changed phone') phone.value = '90000 00002';
    if (scenario === 'missing country') country.remove();
    if (scenario === 'hidden country') country.hidden = true;
    if (scenario === 'ambiguous country')
      country.after(country.cloneNode(true));
    if (scenario === 'unlabelled prefix only')
      country.parentElement!.outerHTML = '<button>+91</button>';
    if (scenario === 'country in notes')
      country.dataset.testid = 'contact-notes';
    if (scenario === 'country outside editor') panel.append(country);
    if (scenario === 'confirmation outside editor') panel.append(status);
    if (scenario === 'confirmation in notes')
      status.dataset.testid = 'contact-notes';
    if (scenario === 'confirmation in another form') first.after(status);
    if (scenario === 'confirmation before phone') country.before(status);
    if (scenario === 'negative confirmation')
      status.textContent = 'This phone number is not on WhatsApp.';
    if (scenario === 'duplicate confirmation')
      phone.after(status.cloneNode(true));
    expect(typeof check()).toBe('string');
  });

  it.each([
    'wrong name',
    'hidden name',
    'duplicate name',
    'hidden country',
    'duplicate country',
    'missing country',
    'malformed prefix',
    'open dropdown',
    'hidden phone',
    'duplicate phone',
    'dirty phone',
    'invalid phone',
    'native invalid phone',
    'wrong phone label',
    'international plus local prefix',
    'hidden confirmation',
    'negative confirmation',
    'duplicate confirmation',
    'confirmation in notes',
    'confirmation in a different form',
    'confirmation outside drawer',
    'phone outside form',
  ])('rejects %s', (scenario) => {
    const { panel, country, phone, status, check } = editor();
    const name = panel.querySelector('input')!;
    if (scenario === 'wrong name') name.defaultValue = 'Dana';
    if (scenario === 'hidden name') name.hidden = true;
    if (scenario === 'duplicate name') name.after(name.cloneNode(true));
    if (scenario === 'hidden country') country.hidden = true;
    if (scenario === 'duplicate country')
      country.after(country.cloneNode(true));
    if (scenario === 'missing country') country.remove();
    if (scenario === 'malformed prefix') country.textContent = 'IN 91';
    if (scenario === 'open dropdown')
      country.setAttribute('aria-expanded', 'true');
    if (scenario === 'hidden phone') phone.hidden = true;
    if (scenario === 'duplicate phone') phone.after(phone.cloneNode(true));
    if (scenario === 'dirty phone') phone.value = '90000 00002';
    if (scenario === 'invalid phone')
      phone.setAttribute('aria-invalid', 'true');
    if (scenario === 'native invalid phone')
      phone.setCustomValidity('Bad number');
    if (scenario === 'wrong phone label')
      phone.setAttribute('aria-label', 'Alternate number');
    if (scenario === 'international plus local prefix')
      phone.defaultValue = '+91 90000 00001';
    if (scenario === 'hidden confirmation') status.hidden = true;
    if (scenario === 'negative confirmation')
      status.textContent = 'This phone number is not on WhatsApp.';
    if (scenario === 'duplicate confirmation')
      status.after(status.cloneNode(true));
    if (scenario === 'confirmation in notes')
      status.dataset.testid = 'contact-notes';
    if (scenario === 'confirmation in a different form') {
      const form = document.createElement('form');
      panel.append(form);
      form.append(status);
    }
    if (scenario === 'confirmation outside drawer')
      document.body.append(status);
    if (scenario === 'phone outside form') panel.append(phone);
    expect(typeof check()).toBe('string');
  });
});
