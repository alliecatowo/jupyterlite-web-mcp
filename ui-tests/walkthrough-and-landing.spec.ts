import { expect, Page, test } from '@playwright/test';
import {
  awaitBackgroundCall,
  callTool,
  callToolInBackground,
  getCellSource,
  openLab,
  setCellSourceAsHuman,
  waitForActiveNotebook,
  waitForSavedWorkspaceNotebook,
  waitForTools, isPhoneViewport, tabKey, unexpectedPageErrors } from './utils';
import { installWebMCPShim } from './webmcp-shim';

async function waitForAppReady(page: Page): Promise<void> {
  await page.waitForFunction(() => !!(window as any).jupyterapp, null, {
    timeout: 120_000
  });
  await page.waitForSelector('#jp-main-dock-panel', { timeout: 120_000 });
  await page.evaluate(() => (window as any).jupyterapp.restored);
}

test.describe('landing page and browser-only walkthrough', () => {
  test('landing page feature-detects missing WebMCP honestly, supports keyboard tabs & theme toggle, and has zero overflow', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const pageErrors: Error[] = [];
    const failedRequests: string[] = [];
    page.on('pageerror', err => pageErrors.push(err));
    page.on('response', res => {
      if (res.status() >= 400) {
        failedRequests.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto('/');

    // Feature detection without document.modelContext
    await expect(page.locator('#capability-pill')).toHaveAttribute('data-state', 'unavailable');
    await expect(page.locator('#capability-pill-text')).toContainText('No browser WebMCP API');
    await expect(page.locator('#capability-card')).toContainText('document.modelContext');
    expect(await page.evaluate(() => typeof (document as any).modelContext)).toBe('undefined');

    // Keyboard tab navigation on the interactive preview stage
    const diffTab = page.locator('#stage-tab-diff');
    const acceptedTab = page.locator('#stage-tab-accepted');
    const deniedTab = page.locator('#stage-tab-denied');
    await diffTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(acceptedTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#stage-panel-accepted')).toBeVisible();
    await expect(page.locator('#stage-panel-accepted')).toContainText('2.9%');

    await page.keyboard.press('ArrowRight');
    await expect(deniedTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#stage-panel-denied')).toContainText('PROPOSAL_DENIED');

    await page.keyboard.press('Home');
    await expect(diffTab).toHaveAttribute('aria-selected', 'true');

    await page.locator('[data-preview="accepted"]').click();
    await expect(acceptedTab).toBeFocused();
    await diffTab.click();
    await page.locator('[data-preview="denied"]').click();
    await expect(deniedTab).toBeFocused();

    // Theme toggle works and updates aria-pressed
    const themeToggle = page.locator('#theme-toggle');
    const beforePressed = await themeToggle.getAttribute('aria-pressed');
    await themeToggle.click();
    const afterPressed = await themeToggle.getAttribute('aria-pressed');
    expect(afterPressed).not.toBe(beforePressed);

    // Zero horizontal overflow
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
    expect(unexpectedPageErrors(page, pageErrors)).toEqual([]);
    expect(failedRequests).toEqual([]);
  });

  test('landing page reports WebMCP available when browser exposes document.modelContext', async ({
    page
  }) => {
    await page.addInitScript(installWebMCPShim);
    await page.goto('/');
    await expect(page.locator('#capability-pill')).toHaveAttribute('data-state', 'available');
    await expect(page.locator('#capability-pill-text')).toContainText('WebMCP API detected');
    await expect(page.locator('#capability-card')).toContainText('22');
  });

  test('landing page degrades cleanly when JavaScript is disabled', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    try {
      await page.goto('/');
      await expect(page.locator('h1')).toContainText('Your notebook is already in the browser');
      await expect(page.locator('.noscript-fallback')).toBeVisible();
      await expect(page.locator('.noscript-fallback')).toContainText('JavaScript is disabled');
      await expect(page.locator('#hero-launch-walkthrough')).toHaveAttribute(
        'href',
        './lab/index.html?path=customer-analysis.ipynb&webmcp_walkthrough=1'
      );
    } finally {
      await context.close();
    }
  });

  for (const path of [
    'customer-analysis.ipynb',
    'needs-review.ipynb',
    'reviewed-analysis.ipynb',
    'scratch.ipynb'
  ]) {
    test('unguided mobile entry leaves room for ' + path, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 480 });
      await page.goto('/');
      const entry = path === 'customer-analysis.ipynb'
        ? page.getByRole('link', { name: 'Skip the guide', exact: true })
        : page.locator('.notebook-link[href*="' + path + '"]');
      await entry.press('Enter');
      await waitForAppReady(page);
      await expect(page.locator('.jp-Notebook:visible')).toBeVisible();
      await waitForActiveNotebook(page, path);
      await expect(page.locator('.jp-webmcp-WalkthroughRibbon')).toHaveCount(0);
      await expect.poll(() => page.locator('.jp-Notebook').evaluate(el => el.clientWidth)).toBeGreaterThan(220);
      for (const selector of ['#jp-main-statusbar', '#jp-menu-panel']) {
        await expect.poll(() => page.locator(selector).evaluate(el =>
          el.getBoundingClientRect().right
        )).toBeLessThanOrEqual(320);
      }
      await page.getByRole('tab', { name: /File Browser/ }).click();
      await expect(page.getByRole('region', { name: 'File Browser Section' })).toBeVisible();
    });
  }

  test('renaming a notebook during review clears the abandoned guide action', async ({ page }) => {
    await page.goto('/');
    await page.locator('#hero-launch-walkthrough').click();
    await waitForAppReady(page);
    const primary = page.locator('.jp-webmcp-ribbon-actions .jp-webmcp-btn-primary');
    await primary.click();
    await expect(page.locator('.jp-webmcp-proposal-example')).toBeVisible();
    const rename = (name: string) => page.evaluate(
      path => (window as any).jupyterapp.shell.currentWidget.context.rename(path), name
    );
    await rename('temporary-review.ipynb');
    await expect(page.locator('.jp-webmcp-proposal-example')).toHaveCount(0);
    await expect(primary).toHaveText('Open sample');
    await rename('customer-analysis.ipynb');
    await expect(primary).toHaveText('Try proposal');
    expect(await getCellSource(page, 'conversion-rate')).toContain('converted / visitors');
  });

  test('a failed Python download offers a safe keyboard recovery without reporting success', async ({
    page, context
  }) => {
    // Playwright's WebKit cannot intercept requests made from inside workers, so
    // the download cannot be blocked there and the failure never happens.
    test.skip(page.context().browser()?.browserType().name() === 'webkit', 'Cannot block worker requests in WebKit');
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 320, height: 480 });
    const moduleURL = '**/pyodide.mjs';
    let interrupted = false;
    await context.route(moduleURL, route => {
      interrupted = true;
      return route.abort('internetdisconnected');
    });
    await page.goto('/');
    await page.locator('#hero-launch-walkthrough').press('Enter');
    await waitForAppReady(page);
    const guide = page.locator('.jp-webmcp-ribbon-inner');
    const primary = guide.locator('.jp-webmcp-btn-primary');
    await primary.press('Enter');
    await page.locator('.jp-webmcp-proposal-example').getByRole('button', {
      name: 'Accept', exact: true
    }).press('Enter');
    await expect(primary).toHaveText('Run sample');
    await primary.press('Enter');
    await expect(guide).toContainText('Still waiting for Python');
    expect(interrupted).toBe(true);
    await expect(guide).toContainText('save all work and reload');
    await expect(guide.locator('.jp-webmcp-ribbon-text')).toBeInViewport({ ratio: 1 });
    await expect(primary).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(primary).toBeDisabled();
    await expect(guide).toHaveAttribute('data-phase', 'running');
    await expect(guide.locator('.jp-webmcp-ribbon-output')).toHaveCount(0);

    // Renaming keeps the panel alive but removes the sample run action.
    const rename = (name: string) => page.evaluate(
      path => (window as any).jupyterapp.shell.currentWidget.context.rename(path), name
    );
    await rename('temporary-download.ipynb');
    await expect(primary).toHaveText('Open sample');
    await expect(guide).not.toContainText('Still waiting for Python');
    await rename('customer-analysis.ipynb');
    await expect(guide).toContainText('Still waiting for Python');
    await expect(primary).toBeDisabled();

    await context.unroute(moduleURL);
    await page.evaluate(() => (window as any).jupyterapp.commands.execute('docmanager:save'));
    const accepted = await getCellSource(page, 'conversion-rate');
    expect(accepted).toContain('converted / eligible_sessions');
    await waitForSavedWorkspaceNotebook(page, 'customer-analysis.ipynb');
    await page.reload();
    await waitForAppReady(page);
    await waitForActiveNotebook(page, 'customer-analysis.ipynb');
    expect(
      await page.evaluate(() =>
        (window as any).jupyterapp.commands.isEnabled('docmanager:save')
      )
    ).toBe(true);
    await expect(primary).toHaveText('Run sample');
    expect(await getCellSource(page, 'conversion-rate')).toBe(accepted);
    await page.evaluate(async () => {
      const panel = (window as any).jupyterapp.shell.currentWidget;
      await panel.sessionContext.ready;
      const executed: string[] = [];
      const hooked = new Set<unknown>();
      const attach = (kernel: any) => {
        if (!kernel || hooked.has(kernel)) {
          return;
        }
        hooked.add(kernel);
        kernel.anyMessage.connect((_: unknown, args: any) => {
          if (
            args.direction === 'send' &&
            args.msg?.header?.msg_type === 'execute_request' &&
            !args.msg?.content?.silent
          ) {
            executed.push(String(args.msg?.content?.code ?? ''));
          }
        });
      };
      attach(panel.sessionContext.session?.kernel);
      panel.sessionContext.kernelChanged.connect((_: unknown, args: any) => {
        attach(args.newValue);
      });
      if (hooked.size === 0) {
        throw new Error('Expected active notebook kernel before running');
      }
      (window as any).__testExecuteRequests = executed;
    });
    await primary.press('Enter');
    await expect(guide.locator('.jp-webmcp-ribbon-output')).toContainText('2.9%', {
      timeout: 240_000
    });
    await expect(guide).not.toContainText('Still waiting');
    await expect(primary).toBeFocused();
    await expect(primary).toHaveText('Run again');
    expect(
      await page.evaluate(() => (window as any).__testExecuteRequests as string[])
    ).toHaveLength(4);
  });

  test('keyboard users can reopen the guide, run and recover saved results', async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 320, height: 480 });
    await page.goto('/');
    await page.locator('#hero-launch-walkthrough').press('Enter');
    await waitForAppReady(page);
    const guide = page.locator('.jp-webmcp-ribbon-inner');
    const primary = guide.locator('.jp-webmcp-btn-primary');
    const banner = page.locator('.jp-webmcp-proposal-example');
    await expect(guide).toContainText('No browser agent API');
    await guide.getByRole('button', { name: 'Hide walkthrough bar' }).press('Enter');
    const show = guide.getByRole('button', { name: 'Show notebook bar' });
    await expect(show).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(primary).toBeFocused();
    await page.keyboard.press('Enter');
    const accept = banner.getByRole('button', { name: 'Accept' });
    await expect(accept).toBeInViewport({ ratio: 1 });
    await expect(banner).toBeFocused();
    await page.keyboard.press(tabKey(page));
    await expect(accept).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(primary).toHaveText('Run sample');
    await expect(primary).toBeFocused();

    // Sample focus when React commits, even if the kernel finishes quickly.
    await guide.evaluate(node => {
      const observer = new MutationObserver(() => {
        if (node.getAttribute('data-phase') === 'running') {
          const action = node.querySelector('.jp-webmcp-btn-primary');
          node.setAttribute('data-test-running-focus', String(document.activeElement === action));
          observer.disconnect();
        }
      });
      observer.observe(node, { attributes: true, attributeFilter: ['data-phase'] });
    });
    await page.keyboard.press('Enter');
    await expect(guide).toHaveAttribute('data-test-running-focus', 'true');
    await expect(guide.locator('.jp-webmcp-ribbon-output')).toContainText('2.9%', {
      timeout: 240_000
    });
    await expect(primary).toHaveText('Run again');
    await expect(primary).toBeFocused();

    const result = () => page.evaluate(async () => {
      const panel = (window as any).jupyterapp.shell.currentWidget;
      await panel.context.ready;
      return panel.context.model.toJSON().cells.find((cell: any) => cell.id === 'conversion-rate');
    });
    const saved = await result();
    expect(saved.execution_count).toBeGreaterThan(0);
    expect(JSON.stringify(saved.outputs)).toContain('converted: 36');
    await page.evaluate(() => (window as any).jupyterapp.commands.execute('docmanager:save'));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await waitForAppReady(page);
    await expect(page.locator('.jp-Notebook:visible')).toBeVisible();
    await waitForActiveNotebook(page, 'customer-analysis.ipynb');
    expect(await result()).toEqual(saved);
    await expect(primary).toHaveText('Run sample');
    await expect(page.locator('.jp-webmcp-walkthrough-primary')).toHaveText('Run setup and conversion');
    await expect(guide.locator('.jp-webmcp-ribbon-output')).toHaveCount(0);

    await expect(guide).not.toContainText('2.9%');

    // A persisted result must never stand in for successful live execution.
    await page.evaluate(() => (window as any).jupyterapp.commands.execute('notebook:shutdown-kernel'));
    await primary.press('Enter');
    await expect(guide).toHaveAttribute('data-phase', 'error');
    await expect(guide).toContainText('Select the sample Python kernel');
    await expect(guide).not.toContainText('2.9%');
    expect(await result()).toEqual(saved);
    await expect(primary).toBeFocused();
  });

  test('restored sample and renamed notebook both activate at 320x480 without hijacking', async ({
    page
  }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 320, height: 480 });
    await page.goto('/');
    await page.locator('#hero-launch-walkthrough').press('Enter');
    await waitForAppReady(page);
    await waitForActiveNotebook(page, 'customer-analysis.ipynb');

    const guide = page.locator('.jp-webmcp-ribbon-inner');
    const primary = guide.locator('.jp-webmcp-btn-primary');
    await primary.press('Enter');
    await page
      .locator('.jp-webmcp-proposal-example')
      .getByRole('button', { name: 'Accept', exact: true })
      .press('Enter');
    await expect(primary).toHaveText('Run sample');
    const accepted = await getCellSource(page, 'conversion-rate');
    expect(accepted).toContain('converted / eligible_sessions');

    // Save and reload the sample at 320x480 without resizing to desktop.
    await page.evaluate(() =>
      (window as any).jupyterapp.commands.execute('docmanager:save')
    );
    await waitForSavedWorkspaceNotebook(page, 'customer-analysis.ipynb');
    await page.reload();
    await waitForAppReady(page);
    await waitForActiveNotebook(page, 'customer-analysis.ipynb');
    expect(
      await page.evaluate(() =>
        (window as any).jupyterapp.commands.isEnabled('docmanager:save')
      )
    ).toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as any).jupyterapp.commands.isEnabled('notebook:shutdown-kernel')
        )
      )
      .toBe(true);
    expect(await getCellSource(page, 'conversion-rate')).toBe(accepted);
    await expect(primary).toHaveText('Run sample');
    await primary.press('Enter');
    await expect(guide.locator('.jp-webmcp-ribbon-output')).toContainText('2.9%', {
      timeout: 240_000
    });
    await expect(primary).toHaveText('Run again');
    await expect(primary).toBeFocused();

    // Rename, save, and reload at 320x480: the renamed notebook must stay
    // active and never be hijacked back to customer-analysis.ipynb.
    await page.evaluate(() =>
      (window as any).jupyterapp.shell.currentWidget.context.rename(
        'temporary-renamed.ipynb'
      )
    );
    await waitForActiveNotebook(page, 'temporary-renamed.ipynb');
    await expect(primary).toHaveText('Open sample');
    await page.evaluate(() =>
      (window as any).jupyterapp.commands.execute('docmanager:save')
    );
    await waitForSavedWorkspaceNotebook(page, 'temporary-renamed.ipynb');
    await page.reload();
    await waitForAppReady(page);
    await waitForActiveNotebook(page, 'temporary-renamed.ipynb');
    expect(
      await page.evaluate(() =>
        (window as any).jupyterapp.commands.isEnabled('docmanager:save')
      )
    ).toBe(true);
    expect(await getCellSource(page, 'conversion-rate')).toBe(accepted);
    await expect(primary).toHaveText('Open sample');
    await expect(guide).toContainText('Open customer-analysis.ipynb');
    await expect(guide).not.toContainText('Run sample');
  });

  test('CRITICAL: desktop browser-only walkthrough connects landing -> diff -> deny -> STALE_CELL preservation -> accept -> real Pyodide run', async ({
    page
  }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const pageErrors: Error[] = [];
    page.on('pageerror', err => pageErrors.push(err));

    // Start on the actual landing page with NO WebMCP shim and NO API key
    await page.goto('/');
    await page.locator('#hero-launch-walkthrough').click();

    await waitForAppReady(page);
    await page.waitForSelector('.jp-Notebook', { state: 'visible', timeout: 60_000 });

    // Confirm no WebMCP polyfill was injected
    expect(await page.evaluate(() => typeof (document as any).modelContext)).toBe('undefined');
    await expect(page.locator('.jp-webmcp-StatusItem')).toContainText('WebMCP unavailable');

    // Agent panel auto-opens on desktop from landing walkthrough and explains missing agent support
    const agentPanel = page.locator('.jp-webmcp-Panel-body');
    await expect(agentPanel).toBeVisible();
    await expect(agentPanel.locator('.jp-webmcp-connection')).toContainText('No browser agent API');
    await expect(page.locator('.jp-webmcp-WalkthroughRibbon')).toBeVisible();

    // 1. Stage deterministic example proposal via the real Propose/Deny review UI
    await agentPanel.locator('.jp-webmcp-walkthrough-primary').click();
    const banner = page.locator('.jp-webmcp-proposal');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Local example');
    await expect(banner).toContainText('-1 / +1');
    await expect(banner).toContainText('- conversion_rate = converted / visitors');
    await expect(banner).toContainText('+ conversion_rate = converted / eligible_sessions');
    await expect(agentPanel.locator('.jp-webmcp-walkthrough-status')).toContainText(
      'Example proposal staged inline below conversion-rate'
    );
    await expect(agentPanel.locator('.jp-webmcp-walkthrough-primary')).toContainText(
      'Jump to inline diff'
    );

    // Source is still untouched while proposal is pending
    expect(await getCellSource(page, 'conversion-rate')).toContain('converted / visitors');

    // 2. Deny with a reason -> cell stays untouched and reason is echoed
    await banner.locator('.jp-webmcp-proposal-reason').fill('Keep visitors baseline for now');
    await banner.locator('.jp-webmcp-proposal-deny').click();
    await expect(banner).toHaveCount(0);
    expect(await getCellSource(page, 'conversion-rate')).toContain('converted / visitors');
    await expect(agentPanel.locator('.jp-webmcp-walkthrough-status')).toContainText(
      'Keep visitors baseline for now'
    );

    // 3. Preserve human edit conflict: edit cell while proposal is pending -> Accept triggers STALE_CELL
    await agentPanel.locator('.jp-webmcp-walkthrough-primary').click();
    await expect(banner).toBeVisible();
    const baseline = (await getCellSource(page, 'conversion-rate'))!;
    const withHumanComment = `# human note preserved\n${baseline}`;
    await setCellSourceAsHuman(page, 'conversion-rate', withHumanComment);
    await banner.locator('.jp-webmcp-proposal-accept').click();
    await expect(banner).toHaveCount(0);
    await expect(agentPanel.locator('.jp-webmcp-walkthrough-status')).toContainText('STALE_CELL');
    expect(await getCellSource(page, 'conversion-rate')).toBe(withHumanComment);

    // 4. Re-stage over the human-edited cell: surrounding human comment is preserved, only denominator patches!
    await agentPanel.locator('.jp-webmcp-walkthrough-primary').click();
    await expect(banner).toBeVisible();
    await banner.locator('.jp-webmcp-proposal-accept').click();
    await expect(banner).toHaveCount(0);

    const acceptedSource = (await getCellSource(page, 'conversion-rate'))!;
    expect(acceptedSource).toContain('# human note preserved');
    expect(acceptedSource).toContain('conversion_rate = converted / eligible_sessions');
    await expect(page.locator('.jp-webmcp-diffToggle')).toBeVisible();

    // A reopened notebook can have saved counts but no variables in its new kernel.
    await page.evaluate(() => {
      const cells = (window as any).jupyterapp.shell.currentWidget.context.model.cells;
      for (let i = 0; i < cells.length; i++) {
        if (['load-data', 'funnel-def', 'working-filter'].includes(cells.get(i).id)) {
          cells.get(i).executionCount = 99;
        }
      }
    });

    // 5. Actually run the notebook cells in browser-local Pyodide and verify the 2.9% output!
    await agentPanel
      .locator('.jp-webmcp-walkthrough-primary', { hasText: 'Run setup and conversion' })
      .click();
    await expect(agentPanel.locator('.jp-webmcp-walkthrough-status')).toContainText('2.9%', {
      timeout: 240_000
    });
    await expect(
      page.locator('.jp-OutputArea-output', { hasText: 'conversion rate: 2.9%' }).first()
    ).toBeVisible();

    // A changed prerequisite must not be executed or leave stale success on screen.
    const setup = await getCellSource(page, 'working-filter');
    await setCellSourceAsHuman(page, 'working-filter', setup + '\nraise RuntimeError()');
    await expect(page.locator('.jp-webmcp-ribbon-output')).toHaveCount(0);
    await expect(agentPanel.locator('.jp-webmcp-walkthrough-primary')).toHaveText('Run setup and conversion');
    await agentPanel.locator('.jp-webmcp-walkthrough-primary').click();
    const status = agentPanel.locator('.jp-webmcp-walkthrough-status');
    await expect(status).toContainText('working-filter');
    await expect(status).not.toContainText('2.9%');
    await expect(status).toContainText('run custom cells manually');
    expect(unexpectedPageErrors(page, pageErrors)).toEqual([]);
  });

  test('failure & keyboard a11y paths: access refusal blocks example proposal, keyboard controls work', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const pageErrors: Error[] = [];
    page.on('pageerror', err => pageErrors.push(err));

    await openLab(page, { webmcp: false, path: 'customer-analysis.ipynb' });
    await page.waitForSelector('.jp-Notebook', { state: 'visible' });

    // Keyboard activation of the status bar item opens the diagnostics popup
    const statusItem = page.locator('.jp-webmcp-StatusItem');
    await statusItem.focus();
    await page.keyboard.press('Enter');
    const popup = page.locator('.jp-webmcp-StatusPopup');
    await expect(popup).toBeVisible();
    await expect(popup).toContainText('does not support WebMCP');

    // Open Agent panel from the diagnostics popup
    await popup.locator('button', { hasText: 'Open Agent panel' }).click();
    const agentPanel = page.locator('.jp-webmcp-Panel-body');
    await expect(agentPanel).toBeVisible();

    // Keyboard arrow navigation across Activity / Comments / Access tabs
    const activityTab = page.locator('#jp-webmcp-tab-activity');
    const commentsTab = page.locator('#jp-webmcp-tab-comments');
    const accessTab = page.locator('#jp-webmcp-tab-access');
    await activityTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(commentsTab).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(accessTab).toHaveAttribute('aria-selected', 'true');

    // Lock the whole notebook to Read-only, then try staging the example proposal -> cleanly refused!
    await page.locator('.jp-webmcp-notebookAccess-select').selectOption('read');
    await agentPanel.locator('.jp-webmcp-walkthrough-primary').click();
    await expect(agentPanel.locator('.jp-webmcp-walkthrough-status')).toContainText(
      'NOTEBOOK_ACCESS_DENIED'
    );
    await expect(page.locator('.jp-webmcp-proposal')).toHaveCount(0);

    // Restore Editable and verify recovery works
    await page.locator('.jp-webmcp-notebookAccess-select').selectOption('write');
    await agentPanel.getByRole('button', { name: 'Retry proposal' }).click();
    await expect(page.locator('.jp-webmcp-proposal')).toBeVisible();
    await page.locator('.jp-webmcp-proposal-deny').click();
    expect(unexpectedPageErrors(page, pageErrors)).toEqual([]);
  });

  test('mobile phone layout (390x844): landing -> walkthrough ribbon -> inline diff -> accept & run without clipping', async ({
    page
  }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const pageErrors: Error[] = [];
    page.on('pageerror', err => pageErrors.push(err));

    // 1. Mobile landing page fits cleanly with zero horizontal overflow
    await page.goto('/');
    await expect(page.locator('#capability-pill')).toBeVisible();
    const landingOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(landingOverflow).toBe(false);

    // 2. Tap walkthrough CTA -> opens sample notebook on mobile
    await page.locator('#hero-launch-walkthrough').click();
    await waitForAppReady(page);
    await page.waitForSelector('.jp-Notebook', { state: 'visible', timeout: 60_000 });

    // Notebook takes full width (left sidebar auto-collapsed) and compact walkthrough ribbon is visible
    const ribbon = page.locator('.jp-webmcp-WalkthroughRibbon');
    await expect(ribbon).toBeVisible();
    const nbBox = await page.locator('.jp-Notebook').first().boundingBox();
    expect(nbBox).not.toBeNull();
    expect(nbBox!.width).toBeGreaterThanOrEqual(300);

    // 3. Stage proposal from the mobile ribbon -> inline diff banner fits within 390px
    await ribbon.locator('.jp-webmcp-btn-primary').click();
    const banner = page.locator('.jp-webmcp-proposal');
    await expect(banner).toBeVisible();
    const bannerBox = await banner.boundingBox();
    expect(bannerBox).not.toBeNull();
    expect(bannerBox!.x).toBeGreaterThanOrEqual(0);
    expect(bannerBox!.x + bannerBox!.width).toBeLessThanOrEqual(392);

    // 4. Accept and run on mobile
    await banner.locator('.jp-webmcp-proposal-accept').click();
    await expect(banner).toHaveCount(0);

    await ribbon.locator('.jp-webmcp-btn-primary', { hasText: 'Run sample' }).click();
    await expect(ribbon).toContainText('2.9%', { timeout: 240_000 });

    // 5. Open and close Agent panel cleanly on phone
    await ribbon.locator('button', { hasText: 'Agent panel' }).click();
    await expect(page.locator('.jp-webmcp-Panel-body')).toBeVisible();
    await page.locator('.jp-webmcp-panelClose').click();

    expect(unexpectedPageErrors(page, pageErrors)).toEqual([]);
  });

  for (const [width, height] of [
    [320, 480],
    [320, 568],
    [390, 520],
    [568, 320]
  ]) {
    test('keyboard review, menu and status fit ' + width + 'x' + height, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto('/');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.locator('#hero-launch-walkthrough').press('Enter');
      await waitForAppReady(page);
      const primary = page.locator('.jp-webmcp-ribbon-actions .jp-webmcp-btn-primary');
      await primary.press('Enter');
      const banner = page.locator('.jp-webmcp-proposal-example');
      await expect(banner).toBeFocused();
      for (const selector of ['#jp-main-statusbar', '#jp-menu-panel', '.jp-webmcp-proposal-diff']) {
        await expect
          .poll(() => page.locator(selector).evaluate(el => el.scrollWidth - el.clientWidth))
          .toBeLessThanOrEqual(1);
      }
      // Check actual hit targets before Playwright has a chance to scroll.
      await expect
        .poll(
          () =>
            banner.locator('button,input').evaluateAll(
              controls =>
                controls.length === 3 &&
                controls.every(el => {
                  const r = el.getBoundingClientRect();
                  return [
                    [r.left + 3, r.top + 3],
                    [r.right - 3, r.bottom - 3]
                  ].every(([x, y]) => document.elementFromPoint(x, y) === el);
                })
            ),
          { timeout: 5000 }
        )
        .toBe(true);
      await page.keyboard.press(tabKey(page));
      await expect(banner.getByRole('button', { name: 'Accept' })).toBeFocused();
      await page.keyboard.press(tabKey(page));
      await page.keyboard.type('keep');
      await expect(banner.getByRole('textbox')).toHaveValue('keep');
      await page.keyboard.press(tabKey(page));
      await page.keyboard.press('Enter');
      await expect(banner).toHaveCount(0);
      await expect(primary).toBeFocused();
      expect(await getCellSource(page, 'conversion-rate')).toContain('converted / visitors');
    });
  }

  test('the example proposal puts Direct mode back once it is decided', async ({ page }) => {
    test.skip(isPhoneViewport(page), 'Uses the Agent side panel, which phones collapse');
    await page.addInitScript(installWebMCPShim);
    await page.goto('/');
    await page.locator('#hero-launch-walkthrough').click();
    await waitForAppReady(page);
    await waitForTools(page);
    const agent = page.locator('.jp-webmcp-Panel-body');
    const propose = agent.getByRole('button', { name: 'Propose mode' });
    await expect(propose).toHaveAttribute('aria-pressed', 'false');
    await agent.locator('.jp-webmcp-walkthrough-primary').click();
    await expect(propose).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.jp-webmcp-proposal-deny').click();
    await expect(propose).toHaveAttribute('aria-pressed', 'false');
  });

  test('agent review stays distinct from the sample with a compatible test browser', async ({
    page
  }) => {
    test.skip(isPhoneViewport(page), 'Uses the Agent side panel or status bar, which phones collapse');
    await page.addInitScript(installWebMCPShim);
    await page.goto('/');
    await page.locator('#hero-launch-walkthrough').click();
    await waitForAppReady(page);
    await waitForTools(page);
    const agent = page.locator('.jp-webmcp-Panel-body');
    await expect(agent.locator('.jp-webmcp-walkthrough-primary')).toHaveText('Stage example proposal');
    const propose = agent.getByRole('button', { name: 'Propose mode' });
    await propose.click();
    await expect(propose).toHaveAttribute('aria-pressed', 'true');
    const cell = (await callTool(page, 'jupyter_get_cells', { cellIds: ['conversion-rate'] })).payload
      .cells[0];
    await callToolInBackground(page, '__agentEdit', 'jupyter_update_cell', {
      cellId: cell.id ?? 'conversion-rate',
      expectedSourceHash: cell.sourceHash,
      source: cell.source + '\n# agent suggestion'
    });
    const proposal = page.locator('.jp-webmcp-proposal');
    await expect(proposal).toContainText('agent suggestion');
    await agent.locator('.jp-webmcp-walkthrough-primary').click();
    await expect(agent).toContainText('pending agent edit');
    await expect(proposal).not.toContainText('Local example');
    await proposal.getByRole('button', { name: 'Deny' }).click();
    expect((await awaitBackgroundCall(page, '__agentEdit')).payload.status).toBe('denied');
    const latest = agent.locator('.jp-webmcp-activity-row').first();
    await expect(latest.locator('.jp-webmcp-activity-chip')).toHaveText('declined');
    await expect(latest).toContainText('proposed an edit that was declined');
    await expect(page.locator('.jp-Cell.jp-webmcp-activity-write')).toHaveCount(0);
    expect(await getCellSource(page, 'conversion-rate')).toBe(cell.source);
    await agent.getByRole('button', { name: 'Direct mode' }).click();
    await expect(propose).toHaveAttribute('aria-pressed', 'false');
  });

  for (const blocked of [true, false]) {
    test(
      'local review survives ' + (blocked ? 'blocked browser API access' : 'partial registration'),
      async ({ page }) => {
    test.skip(isPhoneViewport(page), 'Uses the Agent side panel or status bar, which phones collapse');
        const errors: Error[] = [];
        page.on('pageerror', error => errors.push(error));
        await page.addInitScript(deny => {
          let registered = 0;
          const api = {
            registerTool() {
              if (registered++ === 2) {
                throw new Error('Browser refused registration');
              }
            }
          };
          Object.defineProperty(document, 'modelContext', {
            configurable: true,
            get() {
              if (deny) {
                throw new DOMException('Blocked', 'SecurityError');
              }
              return api;
            }
          });
        }, blocked);
        await page.goto('/');
        await expect(page.locator('#capability-pill')).toHaveAttribute(
          'data-state',
          blocked ? 'unavailable' : 'available'
        );
        await page.locator('#hero-launch-walkthrough').click();
        await waitForAppReady(page);
        await expect(page.locator('.jp-webmcp-connection')).toContainText(
          blocked ? 'No browser agent API' : 'Registration stopped after 2 tools'
        );
        const stage = page.locator('.jp-webmcp-walkthrough-primary');
        await expect(stage).toHaveText('Stage example proposal');
        await stage.click();
        await expect(page.locator('.jp-webmcp-proposal-deny')).toBeVisible();
        await page.locator('.jp-webmcp-proposal-deny').click();
        await expect(page.locator('.jp-webmcp-walkthrough-status')).toContainText('Proposal denied');
        expect(errors).toEqual([]);
      }
    );
  }
});
