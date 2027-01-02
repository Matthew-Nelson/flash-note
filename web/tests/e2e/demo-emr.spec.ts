import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { get, type IncomingMessage } from 'node:http';
import path from 'node:path';
import { test as base, expect, type Locator, type Page } from '@playwright/test';

/**
 * The demo EMR reports what each form would really submit. The extension's insert tests
 * rely on that, so these prove it, above all where the data differs from the screen.
 */

const test = base.extend<object, { demoUrl: string }>({
  demoUrl: [async ({}, use) => {
    const script = path.join(__dirname, '../../../extension/demo-emr/server.mjs');
    const server = spawn(process.execPath, [script, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const [line] = await Promise.race([
      once(server.stdout, 'data') as Promise<[Buffer]>,
      once(server, 'exit').then(([code]) => { throw new Error(`The demo EMR server exited with code ${code}`); }),
    ]);
    await use(line.toString().trim());
    server.kill();
  }, { scope: 'worker' }],
  baseURL: async ({ demoUrl }, use) => use(demoUrl),
});

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

const formNamed = (page: Page, name: string) => page.getByRole('form', { name });

const submitted = (form: Locator) =>
  form.evaluate((element: HTMLFormElement) => Object.fromEntries(new FormData(element)));

/** Checks the form's data, then that the page shows the same thing. */
async function expectSubmitted(form: Locator, data: Record<string, string>) {
  expect(await submitted(form)).toEqual(data);
  await expect.poll(async () => JSON.parse(await form.getByRole('status').innerText()) as unknown).toEqual(data);
}

/** A real paste, through the clipboard and the keyboard. */
async function paste(field: Locator, text: string) {
  const page = field.page();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await field.press('ControlOrMeta+v');
}

test('separate fields and the one note box report what is typed', async ({ page }) => {
  const soap = formNamed(page, 'Separate fields');
  await expectSubmitted(soap, { subjective: '', objective: '', assessment: '', plan: '' });
  await soap.getByLabel('Subjective').pressSequentially('Shoulder pain 4/10.\nWorse reaching.');
  await soap.getByLabel('Objective').pressSequentially('Flexion 120');
  await soap.getByLabel('Assessment').pressSequentially('Improving');
  await soap.getByLabel('Plan').pressSequentially('2x/week');
  await expectSubmitted(soap, {
    subjective: 'Shoulder pain 4/10.\nWorse reaching.',
    objective: 'Flexion 120',
    assessment: 'Improving',
    plan: '2x/week',
  });

  const whole = formNamed(page, 'One note box');
  await whole.getByLabel('Full note').pressSequentially('S: pain 4/10\n\nP: 2x/week');
  await expectSubmitted(whole, { note: 'S: pain 4/10\n\nP: 2x/week' });
});

test('the pre-filled, limited, one-line and change-only fields report what they keep', async ({ page }) => {
  const form = formNamed(page, 'Fields with special behavior');
  const prefilled = 'Fictional: pain 3/10 at last visit.';
  await expectSubmitted(form, { prefilled, limited: '', oneLine: '', changeOnly: '' });

  await form.getByLabel('Up to 40 characters').pressSequentially('x'.repeat(41));
  await expectSubmitted(form, { prefilled, limited: 'x'.repeat(40), oneLine: '', changeOnly: '' });

  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  const address = page.url();
  await form.getByLabel('One line').pressSequentially('Right shoulder');
  await form.getByLabel('One line').press('Enter');
  await expectSubmitted(form, { prefilled, limited: 'x'.repeat(40), oneLine: 'Right shoulder', changeOnly: '' });
  expect(requests).toEqual([]);
  expect(page.url()).toBe(address);

  const changeOnly = form.getByLabel('Kept only after you leave the field');
  await changeOnly.pressSequentially('Improving');
  await expect(changeOnly).toHaveValue('Improving');
  await expectSubmitted(form, { prefilled, limited: 'x'.repeat(40), oneLine: 'Right shoulder', changeOnly: '' });
  await changeOnly.blur();
  await expectSubmitted(form, { prefilled, limited: 'x'.repeat(40), oneLine: 'Right shoulder', changeOnly: 'Improving' });
});

test('rich text keeps the line breaks of typed and pasted text', async ({ page }) => {
  const form = formNamed(page, 'Rich text editors');
  const editor = form.getByRole('textbox', { name: 'Keeps typed and pasted text' });
  await editor.pressSequentially('Typed one\nTyped two\n\nTyped four ');
  await expectSubmitted(form, { richText: 'Typed one\nTyped two\n\nTyped four ', pasteOnly: '' });
  await paste(editor, 'pasted\nPasted two\n\nPasted four');
  await expectSubmitted(form, {
    richText: 'Typed one\nTyped two\n\nTyped four pasted\nPasted two\n\nPasted four',
    pasteOnly: '',
  });
});

test('rich text reports no blank line that is not on screen', async ({ page }) => {
  const form = formNamed(page, 'Rich text editors');
  const editor = form.getByRole('textbox', { name: 'Keeps typed and pasted text' });
  await paste(editor, 'Pasted\n');
  await editor.pressSequentially('typed');
  await expectSubmitted(form, { richText: 'Pasted\ntyped', pasteOnly: '' });
  await editor.press('Shift+Enter');
  await expectSubmitted(form, { richText: 'Pasted\ntyped\n', pasteOnly: '' });
  await editor.pressSequentially('last');
  await expectSubmitted(form, { richText: 'Pasted\ntyped\nlast', pasteOnly: '' });
});

test('rich text keeps a line break at the end of bold text', async ({ page }) => {
  const form = formNamed(page, 'Rich text editors');
  const editor = form.getByRole('textbox', { name: 'Keeps typed and pasted text' });
  await editor.pressSequentially('one ');
  await editor.press('ControlOrMeta+b');
  await editor.pressSequentially('two');
  await editor.press('Shift+Enter');
  await editor.press('ControlOrMeta+b');
  await editor.pressSequentially('three');
  await expectSubmitted(form, { richText: 'one two\nthree', pasteOnly: '' });
});

test('rich text keeps a blank last line inside an inline element', async ({ page }) => {
  const form = formNamed(page, 'Rich text editors');
  const editor = form.getByRole('textbox', { name: 'Keeps typed and pasted text' });
  // Chrome wraps the joined line in a <span>
  for (const key of ['x', 'Enter', 'd', 'Enter', 'd', 'ArrowLeft', 'Backspace', 'ArrowRight', 'Shift+Enter']) {
    await editor.press(key);
  }
  await expect(editor.locator('span')).toHaveCount(1);
  await expectSubmitted(form, { richText: 'x\ndd\n', pasteOnly: '' });
});

test('the reports do not interrupt a screen reader while someone types', async ({ page }) => {
  const reports = page.getByRole('status');
  await expect(reports).toHaveCount(4);
  for (const report of await reports.all()) await expect(report).toHaveAttribute('aria-live', 'off');
  await expect(page.getByTitle('Note field from another site').contentFrame().getByRole('status'))
    .toHaveAttribute('aria-live', 'off');
});

test('the Slate imitation shows typed text but keeps only pasted text', async ({ page }) => {
  const form = formNamed(page, 'Rich text editors');
  const editor = form.getByRole('textbox', { name: 'Keeps pasted text only' });
  await editor.pressSequentially('Typed. ');
  expect(await page.evaluate(() => document.execCommand('insertText', false, 'Inserted. '))).toBe(true);
  await expect(editor).toHaveText('Typed. Inserted. ', { useInnerText: true });
  await expectSubmitted(form, { richText: '', pasteOnly: '' });

  await paste(editor, 'Pasted one\n\nPasted three');
  expect(await editor.innerText()).toBe('Typed. Inserted. Pasted one\n\nPasted three');
  await expectSubmitted(form, { richText: '', pasteOnly: 'Pasted one\n\nPasted three' });

  // The extension can only dispatch a paste event, and learns from its cancellation that the editor took it
  const taken = await editor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '\nDispatched');
    return !element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  expect(taken).toBe(true);
  await expectSubmitted(form, { richText: '', pasteOnly: 'Pasted one\n\nPasted three\nDispatched' });
});

for (const [host, frameHost] of [['127.0.0.1', 'localhost'], ['localhost', '127.0.0.1']] as const) {
  test(`opened at ${host}, the frame comes from another site and reports its own form`, async ({ page, demoUrl }) => {
    const { port } = new URL(demoUrl);
    const frameRequest = page.waitForRequest(`http://${frameHost}:${port}/frame.html`);
    await page.goto(`http://${host}:${port}/`);
    // Chrome's own answer to whether this is another site, not only another origin
    expect(await (await frameRequest).headerValue('sec-fetch-site')).toBe('cross-site');
    const iframe = page.getByTitle('Note field from another site');
    expect(await iframe.evaluate((element: HTMLIFrameElement) => element.contentDocument)).toBeNull();

    const form = iframe.contentFrame().getByRole('form', { name: 'Frame from another site' });
    await form.getByLabel('Framed note').pressSequentially('Typed in the frame');
    await expectSubmitted(form, { framedNote: 'Typed in the frame' });
  });
}

test('Chrome refuses form submits and fetches, even from a script', async ({ page }) => {
  const sent: string[] = [];
  page.on('response', (response) => sent.push(response.url()));
  const address = page.url();
  // Waits for Chrome's own refusal: a submit that did go through would navigate only later
  const blocked = await page.evaluate(() => new Promise<string>((resolve) => {
    document.addEventListener('securitypolicyviolation', (event) => resolve(event.effectiveDirective), { once: true });
    document.forms[0]?.submit(); // Fires no submit event, so the page's own handler can't stop it
  }));
  expect(blocked).toBe('form-action');
  const fetched = await page.evaluate(() => fetch('/').then(() => 'sent', () => 'refused'));
  expect(fetched).toBe('refused');
  expect(sent).toEqual([]);
  expect(page.url()).toBe(address);
});

test('the server answers for nothing but the demo’s own files', async ({ demoUrl }) => {
  const { port } = new URL(demoUrl);
  // Not Playwright's client, which resolves `..` before sending
  const status = async (rawPath: string) => {
    const [response] = await once(get({ host: '127.0.0.1', port, path: rawPath }), 'response') as [IncomingMessage];
    response.resume();
    return response.statusCode;
  };
  expect(await status('/')).toBe(200);
  for (const rawPath of ['/server.mjs', '/../build.mjs', '/%2e%2e/build.mjs', '/..%2fbuild.mjs', '/?note=x']) {
    expect(await status(rawPath), rawPath).toBe(404);
  }
});
