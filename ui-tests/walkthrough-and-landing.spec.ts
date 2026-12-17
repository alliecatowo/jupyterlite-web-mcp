import { expect, Page, test } from '@playwright/test';
import { getCellSource, openLab, setCellSourceAsHuman } from './utils';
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

    // Theme toggle works and updates aria-pressed
    const themeToggle = page.locator('#theme-toggle');
    const beforePressed = await themeToggle.getAttribute('aria-pressed');
    await themeToggle.click();
    const afterPressed = await themeToggle.getAttribute('aria-pressed');
    expect(afterPressed).not.toBe(beforePressed);

    // Zero horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);
    expect(pageErrors).toEqual([]);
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
    await expect(agentPanel.locator('.jp-webmcp-connection')).toContainText(
      'No browser agent API'
    );
    await expect(page.locator('.jp-webmcp-WalkthroughRibbon')).toBeVisible();

    // 1. Stage deterministic example proposal via the real Propose/Deny review UI
    await agentPanel.locator('.jp-webmcp-walkthrough-primary').click();
    const banner = page.locator('.jp-webmcp-proposal');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Example proposal (local) — jupyter_update_cell');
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

    // 5. Actually run the notebook cells in browser-local Pyodide and verify the 2.9% output!
    await agentPanel.locator('.jp-webmcp-walkthrough-primary', { hasText: 'Run cell in Pyodide' }).click();
    await expect(agentPanel.locator('.jp-webmcp-walkthrough-status')).toContainText(
      '2.9%',
      { timeout: 240_000 }
    );
    await expect(page.locator('.jp-OutputArea-output', { hasText: 'conversion rate: 2.9%' }).first()).toBeVisible();

    expect(pageErrors).toEqual([]);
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
    expect(pageErrors).toEqual([]);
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

    await ribbon.locator('.jp-webmcp-btn-primary', { hasText: 'Run cell in Pyodide' }).click();
    await expect(ribbon).toContainText('2.9%', { timeout: 240_000 });

    // 5. Open and close Agent panel cleanly on phone
    await ribbon.locator('button', { hasText: 'Agent panel' }).click();
    await expect(page.locator('.jp-webmcp-Panel-body')).toBeVisible();
    await page.locator('.jp-webmcp-panelClose').click();

    expect(pageErrors).toEqual([]);
  });
});
