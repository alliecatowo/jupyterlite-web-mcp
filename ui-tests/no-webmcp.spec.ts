import { expect, test } from '@playwright/test';
import { activeNotebook, openLab } from './utils';

test.describe('without the WebMCP shim', () => {
  test('the app loads and works normally with no WebMCP present', async ({ page }) => {
    // Allows for a slow Pyodide boot (240s) plus the reload afterwards.
    test.setTimeout(720_000);
    const pageErrors: Error[] = [];
    page.on('pageerror', err => pageErrors.push(err));

    await openLab(page, { webmcp: false, path: 'scratch.ipynb' });

    const hasModelContext = await page.evaluate(() => typeof (window as any).document.modelContext);
    expect(hasModelContext).toBe('undefined');

    expect(pageErrors, `uncaught page errors: ${pageErrors.map(e => e.message).join(', ')}`).toEqual([]);

    // Review panel commands still exist without WebMCP.
    const hasReviewCommand = await page.evaluate(() =>
      (window as any).jupyterapp.commands.hasCommand('jupyterlite-webmcp:add-comment')
    );
    expect(hasReviewCommand).toBe(true);

    // Open scratch.ipynb and interact through the real UI.
    await page.waitForFunction(
      () => (window as any).jupyterapp.shell.currentWidget?.context?.path === 'scratch.ipynb',
      null,
      { timeout: 120_000 }
    );

    const cellContent = activeNotebook(page).locator('.jp-Cell .cm-content').first();
    await cellContent.click();
    await page.keyboard.type('print(1 + 1)');

    const sourceAfterTyping = await page.evaluate(() => {
      const panel = (window as any).jupyterapp.shell.currentWidget;
      return panel.context.model.cells.get(0).sharedModel.getSource();
    });
    expect(sourceAfterTyping).toContain('print(1 + 1)');

    // Require a real kernel result. Editable source alone cannot demonstrate
    // that the Python worker started or that output survived a site reload.
    await page.keyboard.press('Shift+Enter');
    const output = page.locator('.jp-Notebook:visible .jp-OutputArea-output').first();
    await expect(output).toHaveText('2', { timeout: 240_000 });

    const snapshot = () => page.evaluate(async () => {
      const panel = (window as any).jupyterapp.shell.currentWidget;
      await panel.context.ready;
      const cell = panel.context.model.toJSON().cells[0];
      return { id: cell.id, source: cell.source, count: cell.execution_count, outputs: cell.outputs };
    });
    const before = await snapshot();
    expect(before.count).toBeGreaterThan(0);
    expect(before.outputs).toHaveLength(1);
    await page.evaluate(() => (window as any).jupyterapp.commands.execute('docmanager:save'));
    await page.waitForFunction(
      () => (window as any).jupyterapp.shell.currentWidget.context.model.dirty === false
    );
    await page.reload();
    await page.waitForFunction(() => !!(window as any).jupyterapp, null, { timeout: 120_000 });
    await page.evaluate(() => (window as any).jupyterapp.restored);
    await page.waitForFunction(
      () => (window as any).jupyterapp.shell.currentWidget?.context?.path === 'scratch.ipynb',
      null,
      { timeout: 120_000 }
    );
    await expect(output).toHaveText('2', { timeout: 120_000 });
    expect(await snapshot()).toEqual(before);

    expect(pageErrors, `uncaught page errors after run: ${pageErrors.map(e => e.message).join(', ')}`).toEqual([]);
  });
});
