import { JupyterFrontEnd, JupyterFrontEndPlugin } from '@jupyterlab/application';
import { showErrorMessage } from '@jupyterlab/apputils';
import { IFileBrowserFactory } from '@jupyterlab/filebrowser';

import { isNotebookPath } from './paths';

/**
 * Only the demo menu opts into this command (overrides.json).
 * Lite's normal Download serializes an imported notebook's base64 storage
 * string as JSON until its first save. The drive URL returns the actual
 * file bytes without opening the notebook or changing its saved state.
 */
export const downloadPlugin: JupyterFrontEndPlugin<void> = {
  id: 'jupyterlite-webmcp:download',
  autoStart: true,
  optional: [IFileBrowserFactory],
  activate(app: JupyterFrontEnd, factory: IFileBrowserFactory | null): void {
    if (!factory || !app.hasPlugin('@jupyterlite/application-extension:download')) {
      return;
    }
    const native = 'filebrowser:download';
    app.commands.addCommand('jupyterlite-webmcp:download-files', {
      label: () => app.commands.label(native),
      icon: args => app.commands.icon(native, args),
      execute: async () => {
        const browser = factory.tracker.currentWidget;
        if (!browser) {
          return;
        }
        const files = Array.from(browser.selectedItems()).filter(
          item => item.type !== 'directory'
        );
        if (!files.some(file => isNotebookPath(file.path))) {
          return app.commands.execute(native);
        }

        // Snapshot the whole selection before awaiting any drive request.
        const { contents } = browser.model.manager.services;
        for (const file of files) {
          try {
            const url = await contents.getDownloadUrl(file.path);
            const link = document.createElement('a');
            link.download = file.name;
            link.href = url;
            document.body.appendChild(link);
            try {
              link.click();
            } finally {
              link.remove();
              if (url.startsWith('blob:')) {
                window.setTimeout(() => URL.revokeObjectURL(url), 1000);
              }
            }
          } catch (error) {
            await showErrorMessage('Cannot download ' + file.name, String(error));
          }
        }
      }
    });
  }
};
