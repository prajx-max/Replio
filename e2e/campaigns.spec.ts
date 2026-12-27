import { chromium, expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createBackend } from '../apps/api/dist/index.js';
import type { WhatsAppTransport } from '../apps/api/dist/providers/whatsapp.js';

test('reviewed spreadsheet campaigns pair a sender and dispatch only the approved rows', async () => {
  // Never use a real account or transport in this workflow.
  const accessToken = randomBytes(24).toString('base64url');
  const template = {
    name: 'order_ready',
    language: 'en',
    body: 'Hello {{1}}, your order {{2}} is ready for pickup.',
  };
  const sends: {
    phone: string;
    content: Parameters<WhatsAppTransport['send']>[2];
  }[] = [];
  let releaseFirst!: () => void;
  const firstSend = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const whatsapp: WhatsAppTransport = {
    async catalog(config) {
      if (
        config.profileId !== 'sweet-crumbs-demo' ||
        config.accessToken !== accessToken ||
        config.phoneNumberId !== '12345678' ||
        config.wabaId !== '87654321'
      )
        throw new Error('Unexpected sender');
      return { sender: '+1 202 555 0118', templates: [template] };
    },
    async send(_config, phone, content) {
      sends.push({ phone, content });
      // Hold the first request so the pause check cannot race a fast machine.
      if (sends.length === 1) await firstSend;
      return 'ACCEPTED';
    },
  };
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
    acceptDownloads: true,
    args: [
      '--disable-extensions-except=' + extensionPath,
      '--load-extension=' + extensionPath,
    ],
  });
  const backend = createBackend({ port: 4175, whatsapp });
  try {
    const origin = await backend.listen();
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    const options = await context.newPage();
    await options.goto('chrome-extension://' + id + '/options.html');
    const [page] = await Promise.all([
      context.waitForEvent('page'),
      options.getByRole('link', { name: /Campaigns/ }).click(),
    ]);
    const desktop = { width: 1360, height: 940 };
    await page.setViewportSize(desktop);
    await expect(page).toHaveURL(
      'chrome-extension://' + id + '/options.html?campaigns',
    );
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' });
    const shot = (name: string) =>
      page.screenshot({
        path: 'artifacts/campaigns/' + name + '.png',
        fullPage: true,
      });
    const review = button('Review campaign');
    const start = button(/^Start campaign/);
    const consent = page.getByRole('checkbox', { name: /^I reviewed/ });
    const windowConfirmation = page.getByRole('checkbox', {
      name: /last 24 hours/,
    });
    const completed = page.getByRole('heading', {
      name: 'Completed',
      exact: true,
    });
    const preview = page.getByRole('region', { name: 'Campaign preview' });
    const choosePickupTemplate = async () => {
      await page
        .getByRole('combobox', { name: /^Approved template/ })
        .selectOption('0');
      await expect(review).toBeDisabled();
      await page
        .getByRole('combobox', { name: 'Column for {{1}}' })
        .selectOption({ label: 'Name' });
      await page
        .getByRole('combobox', { name: 'Column for {{2}}' })
        .selectOption({ label: 'Order' });
    };
    await expect(
      page.getByRole('heading', { name: 'Campaigns', exact: true }),
    ).toBeVisible();
    await mkdir('artifacts/campaigns', { recursive: true });
    await shot('initial');

    // Verify the link before navigating to this isolated loopback service.
    const url = origin + '/setup/campaigns?profileId=sweet-crumbs-demo';
    await expect(
      page.getByRole('link', { name: /Set up a sender/ }),
    ).toHaveAttribute('href', url);
    const setup = await context.newPage();
    await setup.goto(url);
    await expect(setup.getByLabel('Business profile ID')).toHaveValue(
      'sweet-crumbs-demo',
    );
    await setup.getByLabel('Phone number ID', { exact: true }).fill('12345678');
    await setup.getByLabel('WhatsApp Business Account ID').fill('87654321');
    await setup.getByLabel('Meta access token').fill(accessToken);
    await setup
      .getByRole('button', { name: 'Save WhatsApp connection' })
      .click();
    const code = setup.getByLabel('Campaign pairing code');
    await expect(code).toBeVisible();
    await expect(setup.getByLabel('Meta access token')).toHaveValue('');
    const pairing = await code.inputValue();
    await setup.close();
    await page.bringToFront();
    await page.getByLabel('Campaign pairing code').fill(pairing);
    await button('Connect sender').click();
    await expect(
      page.getByText('+1 202 555 0118', { exact: true }),
    ).toBeVisible();
    const manage = page.getByText('Manage opt-outs', { exact: true });
    await manage.click();
    await page.getByLabel('Phone with country code').fill('+1 202 555 0103');
    await button('Add opt-out').click();
    await expect(page.getByText(/0103 added to opt-outs/)).toBeVisible();
    await manage.click();

    const textA = 'Hi Asha, pickup is available.\nThank you!';
    const textB = 'Hi Sam, your order is on its way.';
    await page.getByLabel('Upload Excel or CSV').setInputFiles({
      name: 'Pickup updates.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'Name,Mobile Number,Consent,Order,Message',
          'Asha,+1 202 555 0101,Yes,R-108,"' + textA + '"',
          'Sam,12025550102,Yes,R-109,"' + textB + '"',
          'Jules,12025550103,Yes,R-110,This contact opted out.',
          'Nia,12025550104,No,R-111,Missing consent.',
          'Sam,+12025550102,Yes,R-109,"' + textB + '"',
        ].join('\r\n'),
      ),
    });
    await expect(
      page.getByRole('combobox', { name: /^Mobile number/ }),
    ).toHaveValue('1');
    await expect(
      page.getByRole('combobox', { name: /^Consent column/ }),
    ).toHaveValue('2');
    await expect(
      preview.getByText('No consent', { exact: true }),
    ).toBeVisible();
    await expect(preview.getByText('Duplicate', { exact: true })).toBeVisible();
    await button('First message').click();
    await choosePickupTemplate();
    await expect(
      preview.getByText('Hello Asha, your order R-108 is ready for pickup.'),
    ).toBeVisible();
    await review.click();
    await expect(preview.getByText('Opted out', { exact: true })).toBeVisible();
    await expect(start).toContainText('2');
    await expect(start).toBeDisabled();
    await expect(windowConfirmation).toHaveCount(0);
    await shot('review');
    await page.setViewportSize({ width: 360, height: 820 });
    await shot('narrow');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
    await page.setViewportSize(desktop);
    expect(sends).toHaveLength(0);
    await consent.check();
    await start.click();
    await expect.poll(() => sends.length).toBe(1);
    await expect(button(/Download report/)).toBeDisabled();
    await button('Pause').click();
    releaseFirst();
    await expect(preview.getByText('1 of 2 processed')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
    expect(sends).toHaveLength(1);
    await button('Resume').click();
    await expect(completed).toBeVisible();
    await expect(
      preview.getByText('Accepted by Meta', { exact: true }),
    ).toHaveCount(2);
    expect(sends).toEqual([
      {
        phone: '12025550101',
        content: { type: 'template', template, parameters: ['Asha', 'R-108'] },
      },
      {
        phone: '12025550102',
        content: { type: 'template', template, parameters: ['Sam', 'R-109'] },
      },
    ]);
    await shot('report');
    const downloaded = page.waitForEvent('download');
    await button(/Download report/).click();
    const report = await readFile(await (await downloaded).path(), 'utf8');
    expect(report).toContain('2,****0101,Accepted by Meta');
    expect(report).toContain('4,****0103,Opted out');
    expect(report).toContain('5,****0104,No consent');
    expect(report).toContain('6,****0102,Duplicate');
    expect(report).not.toMatch(/1202555|Asha|R-108/);

    await button('Back to setup').click();
    await review.click();
    await expect(
      preview.getByText('Prior attempt', { exact: true }),
    ).toHaveCount(2);
    await expect(preview.getByText('Opted out', { exact: true })).toBeVisible();
    await expect(start).toHaveCount(0);
    await button('Edit list').click();
    await button('Message column').click();
    await review.click();
    await expect(consent).not.toBeChecked();
    await consent.check();
    await expect(start).toBeDisabled();
    await windowConfirmation.check();
    await start.click();
    await expect(completed).toBeVisible();
    expect(sends.slice(2)).toEqual([
      { phone: '12025550101', content: { type: 'text', text: textA } },
      { phone: '12025550102', content: { type: 'text', text: textB } },
    ]);
    const storage = await page.evaluate(async () =>
      JSON.stringify([
        await chrome.storage.local.get(null),
        await chrome.storage.session.get(null),
      ]),
    );
    expect(storage).not.toContain(accessToken);
    expect(storage).not.toMatch(/1202555010|Asha|R-108|pickup is available/);
    await button('Back to setup').click();
    await button('Clear file').click();
    await expect(page.getByLabel('Campaign name')).toHaveCount(0);
    await page.reload();
    await button('Use saved connection').click();
    await expect(
      page.getByText('+1 202 555 0118', { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel('Campaign name')).toHaveCount(0);
    expect(sends).toHaveLength(4);

    // New contacts have no chat history. Only the approved template should
    // reach the test sender, even when the sheet contains free-form messages.
    await manage.click();
    await page.getByLabel('Phone with country code').fill('+91 87654 32109');
    await button('Add opt-out').click();
    await expect(page.getByText(/2109 added to opt-outs/)).toBeVisible();
    await manage.click();
    await page.getByLabel('Upload Excel or CSV').setInputFiles({
      name: 'First contact.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'Name,Mobile Number,Message,Consent,Order',
          'Riya,9876543210,Sample text,Yes,R-301',
          'Anil,9123456789,Sample text,Yes,R-302',
          'Maya,8765432109,Sample text,Yes,R-303',
          'Jay,7654321098,Sample text,No,R-304',
          'Riya,9876543210,Sample text,Yes,R-301',
        ].join('\r\n'),
      ),
    });
    const missingCountry = preview.getByText('Needs country code', {
      exact: true,
    });
    await expect(missingCountry).toHaveCount(5);
    await expect(review).toBeDisabled();
    await shot('local');
    await button('Use India (+91)').click();
    await expect(missingCountry).toHaveCount(0);
    await expect(
      preview.getByText('+919876543210', { exact: true }),
    ).toHaveCount(2);
    await expect(
      preview.getByText('+919123456789', { exact: true }),
    ).toBeVisible();
    await button('First message').click();
    await expect(review).toBeDisabled();
    await choosePickupTemplate();
    await expect(preview.getByText('Sample text', { exact: true })).toHaveCount(
      0,
    );
    await review.click();
    for (const reason of ['Duplicate', 'No consent', 'Opted out'])
      await expect(preview.getByText(reason, { exact: true })).toBeVisible();
    await expect(windowConfirmation).toHaveCount(0);
    await expect(consent).not.toBeChecked();
    await expect(start).toBeDisabled();
    await shot('first-message');
    expect(sends).toHaveLength(4);
    await consent.check();
    await start.click();
    await expect(completed).toBeVisible();
    expect(sends.slice(4)).toEqual([
      {
        phone: '919876543210',
        content: { type: 'template', template, parameters: ['Riya', 'R-301'] },
      },
      {
        phone: '919123456789',
        content: { type: 'template', template, parameters: ['Anil', 'R-302'] },
      },
    ]);
  } finally {
    releaseFirst();
    await context.close();
    await backend.close();
  }
});
