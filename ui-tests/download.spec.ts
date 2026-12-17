import { expect, Page, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openLab } from './utils';

const imported = 'Imported café.ipynb';
const fixture = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {
    example: { label: '雪 🌱' },
    kernelspec: { name: 'python', display_name: 'Python (Pyodide)', language: 'python' }
  },
  cells: [{
    id: 'result',
    cell_type: 'code',
    source: 'print("π")',
    metadata: { example: { owner: 'sample' } },
    execution_count: 11,
    outputs: [{ output_type: 'stream', name: 'stdout', text: 'π\n' }]
  }]
};
const bytes = Buffer.from(JSON.stringify(fixture, null, 1) + '\n');

function file(page: Page, name: string) {
  return page.locator('.jp-DirListing-itemText:visible').filter({ hasText: name });
}

async function download(page: Page, name: string) {
  await file(page, name).click({ button: 'right', timeout: 10_000 });
  const item = page.locator('.lm-Menu-item:visible').filter({ hasText: /^\s*Download\s*$/ });
  await expect(item).toHaveCount(1);
  const [result] = await Promise.all([page.waitForEvent('download'), item.click()]);
  try {
    expect(result.suggestedFilename()).toBe(name);
    return await readFile(await result.path());
  } finally {
    await result.delete();
  }
}

test.beforeEach(async ({ page }) => {
  await openLab(page, { webmcp: false, path: 'scratch.ipynb' });
  await expect(page.locator('.jp-Notebook:visible')).toBeVisible();
  if (!await file(page, 'scratch.ipynb').isVisible()) {
    await page.getByRole('tab', { name: /File Browser/ }).first().click();
  }
  await expect(file(page, 'scratch.ipynb')).toBeVisible();
});

test('File Browser preserves uploaded notebook bytes before the first save', async ({ page }) => {
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('.jp-id-upload:visible').click()
  ]);
  await picker.setFiles({ name: imported, mimeType: 'application/x-ipynb+json', buffer: bytes });
  expect(await download(page, imported)).toEqual(bytes);
  const stored = await page.evaluate(async name => {
    const drive = (window as any).jupyterapp.serviceManager.contents;
    return (await drive.get(name, { content: true })).format;
  }, imported);
  expect(stored).toBe('base64');

  await file(page, imported).dblclick();
  await page.waitForFunction(name =>
    (window as any).jupyterapp.shell.currentWidget?.context?.path === name, imported
  );
  const renamed = 'Renamed.ipynb';
  await page.evaluate(name =>
    (window as any).jupyterapp.shell.currentWidget.context.rename(name), renamed
  );
  expect(await download(page, renamed)).toEqual(bytes);
  await page.evaluate(() => (window as any).jupyterapp.commands.execute('docmanager:save'));

  const notebook = JSON.parse((await download(page, renamed)).toString('utf8'));
  expect(notebook.nbformat).toBe(4);
  expect(notebook.metadata.example).toEqual(fixture.metadata.example);
  expect(notebook.cells).toHaveLength(1);
  const [cell] = notebook.cells;
  expect(cell.id).toBe('result');
  expect([cell.source].flat().join('')).toBe(fixture.cells[0].source);
  expect(cell.metadata.example).toEqual(fixture.cells[0].metadata.example);
  expect(cell.execution_count).toBe(11);
  expect([cell.outputs[0].text].flat().join('')).toBe('π\n');
});

test('File Browser downloads new notebooks, bundled notebooks and ordinary files', async ({ page }) => {
  const empty = await page.evaluate(async () => {
    const app = (window as any).jupyterapp;
    return (await app.commands.execute('docmanager:new-untitled', {
      type: 'notebook', path: ''
    })).path;
  });
  const fresh = JSON.parse((await download(page, empty)).toString('utf8'));
  expect(fresh.nbformat).toBe(4);
  expect(fresh.metadata).toBeDefined();
  expect(fresh.cells).toEqual([]);
  const original = await readFile('../content/customer-analysis.ipynb');
  expect(JSON.parse((await download(page, 'customer-analysis.ipynb')).toString('utf8')))
    .toEqual(JSON.parse(original.toString('utf8')));
  expect(await download(page, 'README.md')).toEqual(await readFile('../content/README.md'));
});

test('a mixed selection downloads each stored file once', async ({ page }) => {
  const notebook = 'customer-analysis.ipynb';
  const text = 'README.md';
  await file(page, text).click();
  await file(page, notebook).click({ modifiers: ['ControlOrMeta'] });
  await file(page, notebook).click({ button: 'right' });
  await expect(page.locator('.jp-DirListing-item.jp-mod-selected')).toHaveCount(2);
  const downloads: string[] = [];
  page.on('download', item => downloads.push(item.suggestedFilename()));
  const [ipynb, markdown] = await Promise.all([
    page.waitForEvent('download', { predicate: d => d.suggestedFilename() === notebook, timeout: 10_000 }),
    page.waitForEvent('download', { predicate: d => d.suggestedFilename() === text, timeout: 10_000 }),
    page.locator('.lm-Menu-item:visible').filter({ hasText: /^\s*Download\s*$/ }).click()
  ]);
  try {
    expect(await readFile(await ipynb.path())).toEqual(await readFile('../content/' + notebook));
    expect(await readFile(await markdown.path())).toEqual(await readFile('../content/' + text));
    expect(downloads.sort()).toEqual([text, notebook]);
  } finally {
    await Promise.all([ipynb.delete(), markdown.delete()]);
  }
});
