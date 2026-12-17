import { expect, test } from '@playwright/test';
import { openLab } from './utils';

/**
 * Browser-agnostic resilience checks. They are written so the same assertions
 * hold in Chromium (isolated, no note shown) and WebKit (not isolated, an
 * explanatory note shown), which is the whole point of running them on both.
 *
 * Run on WebKit with: JLITE_WEBKIT=1 npx playwright test runtime-resilience --project=webkit
 */
test.describe('runtime support messaging and resize stability', () => {
  test('landing page note mirrors real cross-origin isolation and never overflows', async ({
    page
  }) => {
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1440, height: 900 }
    ]) {
      await page.setViewportSize(viewport);
      await page.goto('/');
      const note = page.locator('#capability-runtime');
      const isolated = await page.evaluate(
        () =>
          window.crossOriginIsolated === true &&
          typeof (window as any).SharedArrayBuffer !== 'undefined'
      );
      if (isolated) {
        await expect(note).toBeHidden();
        await expect(note).toHaveAttribute('data-runtime-support', 'full');
      } else {
        await expect(note).toBeVisible();
        await expect(note).toHaveAttribute('data-runtime-support', /fallback|limited/);
        await expect(note).toContainText(/compatibility mode|may not run/);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(overflow, `horizontal overflow at ${viewport.width}px`).toBe(false);
    }
  });

  test('resizing the notebook shell emits no ResizeObserver loop errors', async ({
    page
  }) => {
    await page.addInitScript(() => {
      (window as any).__resizeErrors = [];
      window.addEventListener('error', event => {
        if (/ResizeObserver/i.test(String(event.message))) {
          (window as any).__resizeErrors.push(String(event.message));
        }
      });
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openLab(page, { path: 'customer-analysis.ipynb' });

    // Cross the 768px narrow threshold and the 860px compact threshold both ways,
    // letting a couple of frames settle between steps.
    for (const width of [1280, 900, 700, 390, 700, 1280, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(
        () =>
          new Promise<void>(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
    }

    expect(await page.evaluate(() => (window as any).__resizeErrors)).toEqual([]);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);
  });
});

test.describe('a fresh browser with worker registration blocked', () => {
  test.use({ serviceWorkers: 'block' });

  test('explains a missing Python transport and keeps accepted edits retryable', async ({
    page
  }) => {
    await page.goto('/');
    const isolated = await page.evaluate(
      () => window.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined'
    );
    const note = page.locator('#capability-runtime');
    if (isolated) {
      // This browser has a working transport independent of its service worker.
      await expect(note).toHaveAttribute('data-runtime-support', 'full');
      await expect(note).toBeHidden();
      return;
    }
    await expect(note).toContainText(/service workers/);
    await page.locator('#hero-launch-walkthrough').click();
    const ribbon = page.locator('.jp-webmcp-ribbon-inner');
    const primary = ribbon.locator('.jp-webmcp-btn-primary');
    await expect(primary).toHaveText('Try proposal');
    await page.locator('.jp-webmcp-StatusItem').click();
    await expect(
      page.locator('.jp-webmcp-StatusPopup [data-runtime-support="limited"]')
    ).toContainText(/service worker/i);
    await page.keyboard.press('Escape');
    await primary.click();
    await page.locator('.jp-webmcp-proposal-example .jp-webmcp-proposal-accept').click();
    await expect(primary).toHaveText('Run sample');
    await primary.click();
    await expect(ribbon.locator('[aria-live="polite"]')).toContainText(
      'Python needs a service worker'
    );
    await expect(primary).toBeEnabled();
    await expect(primary).toHaveText('Run sample');
    await expect(ribbon.locator('.jp-webmcp-ribbon-output')).toHaveCount(0);
    const cells = await page.evaluate(() =>
      (window as any).jupyterapp.shell.currentWidget.context.model.toJSON().cells
    );
    const edited = cells.find((cell: any) => cell.id === 'conversion-rate');
    expect(JSON.stringify(edited.source)).toContain('converted / eligible_sessions');
    expect(edited.execution_count).toBeNull();
  });
});
