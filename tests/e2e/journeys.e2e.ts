import { createHmac, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'correct horse battery 9';
const shot = async (page: Page, name: string) => {
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `docs/screenshots/${name}.png` });
};

async function register(page: Page, name = 'Ada') {
  const email = `${randomUUID()}@example.com`;
  await page.goto('/register');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: `${name}’s workspace` })).toBeVisible();
  return { email, base: new URL(page.url()).pathname };
}
async function createFrom(page: Page, base: string, choice: string, name: string) {
  await page.goto(`${base}/workflows?new=1`);
  await page.getByRole('dialog').getByLabel('Name').fill(name);
  await page.getByRole('radio', { name: choice }).check();
  await page.getByRole('button', { name: 'Create workflow' }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}
async function runNow(page: Page) {
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByRole('button', { name: 'Run workflow' }).click();
  await page.waitForURL(/\/executions\//);
}

test('sign up, run a template, read the result, sign out and in', async ({ page }) => {
  const { email, base } = await register(page);
  await expect(page.getByText('Build your first workflow')).toBeVisible();
  await createFrom(page, base, 'Filter a list of orders', 'Unpaid orders');
  await expect(page.getByText('Ready to run')).toBeVisible();
  await runNow(page);
  await expect(page.getByRole('main').getByText('Succeeded').first()).toBeVisible({ timeout: 15_000 });
  await page.getByText('Write summary').click();
  await expect(page.getByText('2 unpaid orders, first one: SAMPLE-2').first()).toBeVisible();
  await page.goto(`${base}/notifications`);
  await expect(page.getByText('2 unpaid orders, first one: SAMPLE-2')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.goto(`${base}/workflows`);
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('wrong password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('The email or password is not correct.')).toBeVisible();
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Ada’s workspace' })).toBeVisible();
});

test('build a branching workflow on the canvas, save it and run it', async ({ page }) => {
  const { base } = await register(page);
  await createFrom(page, base, 'Empty canvas', 'Big orders');
  const palette = page.getByRole('navigation', { name: 'Add a step' });
  const settings = page.getByRole('complementary', { name: 'Step settings' });

  await palette.getByRole('button', { name: 'If / else' }).click();
  await settings.getByLabel('Value', { exact: true }).fill('{{trigger.body.total}}');
  await settings.getByLabel('Check').selectOption('greater_than');
  await settings.getByLabel('Compare with', { exact: true }).fill('100');
  await palette.getByRole('button', { name: 'Create or update task' }).click();
  await expect(settings.getByText('Enter a title.')).toBeVisible();
  await settings.getByLabel('Title', { exact: true }).fill('Check order ');
  await settings.getByLabel('Insert data into Title').selectOption('trigger.body');
  await expect(settings.getByLabel('Title', { exact: true })).toHaveValue('Check order {{trigger.body}}');
  await settings.getByLabel('Title', { exact: true }).fill('Check order {{trigger.body.id}}');

  // Add a notification to the "false" side by dragging between the handles.
  await page.locator('.react-flow__node', { hasText: 'If / else' }).click();
  await palette.getByRole('button', { name: 'Notify workspace' }).click();
  await settings.getByLabel('Title', { exact: true }).fill('Small order');
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await settings.getByLabel('Close settings').click();
  await page.locator('.react-flow__edge').nth(2).click({ force: true });
  await page.keyboard.press('Delete');
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /to fix/ })).toBeVisible();
  const from = page
    .locator('.react-flow__node', { hasText: 'If / else' })
    .locator('.react-flow__handle[data-handleid="false"]');
  const to = page
    .locator('.react-flow__node', { hasText: 'Notify workspace' })
    .locator('.react-flow__handle.target');
  await page.waitForTimeout(400); // let the canvas finish moving
  await from.dragTo(to);
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await expect(page.getByText('Ready to run')).toBeVisible();

  // Move a step; its position is stored too.
  const node = page.locator('.react-flow__node', { hasText: 'Notify workspace' });
  const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 110, { steps: 5 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Version 2 · All changes saved')).toBeVisible();
  await page.reload();
  await expect(page.locator('.react-flow__node')).toHaveCount(4);
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await expect(page.getByText('All changes saved')).toBeVisible();
  await expect(page.getByText('You left unsaved changes here')).toHaveCount(0);
  await page.locator('.react-flow__node', { hasText: 'If / else' }).click();
  await shot(page, 'editor');

  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByLabel('Input').fill('{"id": "A-1", "total": 250}');
  await page.getByRole('button', { name: 'Run workflow' }).click();
  await page.waitForURL(/\/executions\//);
  await expect(page.getByText('Skipped', { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.goto(`${base}/tasks`);
  await expect(page.getByText('Check order A-1')).toBeVisible();
});

test('unsaved work survives leaving, and conflicting saves are shown', async ({ page, context }) => {
  const { base } = await register(page);
  await createFrom(page, base, 'Filter a list of orders', 'Shared');
  const url = page.url();
  const rename = async (p: Page, name: string) => {
    await p.locator('.react-flow__node', { hasText: 'Share summary' }).click();
    await p.getByLabel('Step name').fill(name);
  };
  await rename(page, 'Share summary A');
  await page.waitForTimeout(600);
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('heading', { name: 'Ada’s workspace' })).toBeVisible();
  await page.goto(url);
  await page.getByRole('button', { name: 'Restore them' }).click();
  await expect(page.locator('.react-flow__node', { hasText: 'Share summary A' })).toBeVisible();

  const other = await context.newPage();
  await other.goto(url);
  await other.getByRole('button', { name: 'Discard' }).click();
  await rename(other, 'Share summary B');
  await other.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(other.getByText('Version 2 · All changes saved')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Someone else saved this workflow' })).toBeVisible();
  await page.getByRole('button', { name: 'Save mine on top' }).click();
  await expect(page.getByText('Version 3 · All changes saved')).toBeVisible();
  await page.getByText('More', { exact: true }).click();
  await page.getByRole('button', { name: 'Version history' }).click();
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Version 2' })
    .getByRole('button', { name: 'Restore' })
    .click();
  await expect(page.locator('.react-flow__node', { hasText: 'Share summary B' })).toBeVisible();
});

test('turn on a signed webhook and trigger it from outside', async ({ page, playwright }) => {
  const { base } = await register(page);
  await createFrom(page, base, 'Sort incoming leads', 'Leads');
  await page.locator('.react-flow__node', { hasText: 'New lead' }).click();
  const settings = page.getByRole('complementary', { name: 'Step settings' });
  const address = (await settings.getByText('/api/webhooks/').textContent())!;
  await settings.getByRole('button', { name: 'Create secret' }).click();
  const secret = (await settings.getByText(/^whsec_/).textContent())!;
  await page.getByRole('switch').click();
  await expect(page.getByText('Turned on.')).toBeVisible();

  const outside = await playwright.request.newContext();
  const body = JSON.stringify({ company: 'Acme', employees: 120, email: 'jo@example.com' });
  const time = Math.floor(Date.now() / 1000);
  const signature = `t=${time},v1=${createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')}`;
  const send = (header: string) =>
    outside.post(address, {
      data: body,
      headers: { 'content-type': 'application/json', 'x-workflowpilot-signature': header },
    });
  expect((await send('t=1,v1=00')).status()).toBe(401);
  expect((await send(signature)).status()).toBe(202);
  await page.goto(`${base}/tasks`);
  await expect(page.getByText('Call Acme')).toBeVisible({ timeout: 20_000 });
});

test('failed runs say why, and the assistant explains what it needs', async ({ page }) => {
  const { base } = await register(page);
  await createFrom(page, base, 'Empty canvas', 'Internal call');
  await page
    .getByRole('navigation', { name: 'Add a step' })
    .getByRole('button', { name: 'HTTP request' })
    .click();
  await page.getByLabel('Address', { exact: true }).fill('http://169.254.169.254/latest/meta-data/');
  await runNow(page);
  await expect(page.getByRole('alert').getByText('private, local or reserved')).toBeVisible({
    timeout: 15_000,
  });
  await page.goto(`${base}/assistant`);
  await expect(page.getByText('No AI provider is set up')).toBeVisible();
  await page.goto(`${base}/integrations`);
  await page.getByRole('button', { name: 'Add HTTP credential' }).click();
  await page.getByLabel('Token, password or key').fill('example-token-value');
  await page.getByLabel('Allowed hosts').fill('api.example.com');
  await page.getByRole('dialog').getByRole('button', { name: 'Add HTTP credential' }).click();
  await expect(page.getByText('HTTP credential · api.example.com')).toBeVisible();
  expect(await page.content()).not.toContain('example-token-value');
});

test('every page is accessible, fits a phone and loads without errors', async ({ page }) => {
  test.setTimeout(90_000);
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(`${page.url()}: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`${page.url()}: ${e.message}`));
  const { base } = await register(page);
  await createFrom(page, base, 'Filter a list of orders', 'Unpaid orders');
  const editor = new URL(page.url()).pathname;
  await runNow(page);
  await expect(page.getByRole('main').getByText('Succeeded').first()).toBeVisible({ timeout: 15_000 });
  const run = new URL(page.url()).pathname;
  const pages = [
    base,
    ...[
      'workflows',
      'executions',
      'analytics',
      'assistant',
      'integrations',
      'tasks',
      'notifications',
      'settings',
    ].map((p) => `${base}/${p}`),
    editor,
    run,
    '/account',
  ];
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const path of pages) {
      await page.goto(path);
      await expect(page.locator('h1')).toBeVisible();
      await expect(page.getByText('Loading…')).toHaveCount(0);
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze();
      for (const v of violations)
        problems.push(
          `${scheme} ${path}: ${v.id} ${v.nodes
            .map((n) => `${n.target} ${n.failureSummary}`)
            .slice(0, 2)
            .join(' | ')}`,
        );
      if (scheme === 'light')
        await shot(
          page,
          path === base
            ? 'overview'
            : path === run
              ? 'run'
              : path === editor
                ? 'editor-template'
                : path.split('/').pop()!,
        );
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 375, height: 800 });
  for (const path of [...pages, '/']) {
    await page.goto(path);
    await expect(page.locator('h1')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 0) problems.push(`phone ${path}: ${overflow}px too wide`);
    if (path === editor) await expect(page.locator('.react-flow__node').first()).toBeInViewport();
    if (process.env.SCREENSHOTS_PHONE)
      await page.screenshot({ path: `test-results/phone-${path.replaceAll('/', '_')}.png` });
  }
  expect(problems).toEqual([]);
});
