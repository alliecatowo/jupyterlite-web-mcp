/**
 * Browser capabilities used by Python in the local JupyterLite walkthrough.
 *
 * The site requests isolation, but a browser may ignore COEP credentialless.
 * The service worker API can also be present when registration is blocked.
 * These flags describe capabilities, never whether a kernel started.
 *
 * It deliberately does not weaken isolation or guess at the browser: it only
 * reads `crossOriginIsolated` / `SharedArrayBuffer` and reports them. Kept free
 * of `@jupyterlab/*` imports so it can be unit-tested under plain Node.
 */

/** The subset of `window`/`globalThis` this module reads. */
export interface IRuntimeEnvironment {
  crossOriginIsolated?: boolean;
  SharedArrayBuffer?: unknown;
  navigator?: { serviceWorker?: unknown } | null;
}

export type RuntimeSupportLevel = 'full' | 'fallback' | 'limited' | 'unknown';

export interface IRuntimeSupport {
  level: RuntimeSupportLevel;
  isolated: boolean;
  sharedArrayBuffer: boolean;
  serviceWorker: boolean;
  /** Short label; `null` when nothing needs saying. */
  summary: string | null;
  /** Full sentence for a popup or tooltip; `null` when nothing needs saying. */
  detail: string | null;
  /** One short sentence for a "Python is slow to start" message; `null` when fully supported. */
  startHint: string | null;
}

/** Reads the capability facts from an environment without throwing. */
export function describeRuntimeSupport(
  env: IRuntimeEnvironment | null | undefined
): IRuntimeSupport {
  let isolated = false;
  let sharedArrayBuffer = false;
  let serviceWorker = false;
  // With no readable environment (Node, tests, a hostile getter) we know
  // nothing, so claim nothing rather than showing a wrong warning.
  const unknown: IRuntimeSupport = {
    level: 'unknown',
    isolated,
    sharedArrayBuffer,
    serviceWorker,
    summary: null,
    detail: null,
    startHint: null
  };
  if (!env) {
    return unknown;
  }
  try {
    isolated = env.crossOriginIsolated === true;
    sharedArrayBuffer = typeof env.SharedArrayBuffer !== 'undefined';
    serviceWorker = !!env.navigator && !!env.navigator.serviceWorker;
  } catch {
    return unknown;
  }

  if (isolated && sharedArrayBuffer) {
    return {
      level: 'full',
      isolated,
      sharedArrayBuffer,
      serviceWorker,
      summary: null,
      detail: null,
      startHint: null
    };
  }

  // A fresh page may be waiting for activation. A blocked registration
  // exposes the same API, so a null controller alone is not proof of a block.
  if (serviceWorker) {
    try {
      const worker = env.navigator?.serviceWorker as { controller?: unknown };
      if (worker.controller === null) {
        return {
          level: 'limited',
          isolated,
          sharedArrayBuffer,
          serviceWorker,
          summary: 'Python is waiting for a service worker',
          detail:
            'On first use, give the browser a moment to finish setup and retry. ' +
            'If service workers are blocked, save your work and allow them before reloading. ' +
            'You can still edit, review and export your notebook.',
          startHint:
            'Wait for a service worker or allow service workers and retry.'
        };
      }
    } catch {
      return unknown;
    }

    return {
      level: 'fallback',
      isolated,
      sharedArrayBuffer,
      serviceWorker,
      startHint:
        'Python compatibility mode may need service workers. If the browser blocks ' +
        'them, save your work and try a normal browser window.',
      summary: 'Python compatibility mode',
      detail:
        'Shared memory is unavailable here. Python may start slowly or fail to start ' +
        'if service workers are blocked. Interrupting a cell or answering input() ' +
        'may be limited. Save your work before reloading.'
    };
  }

  return {
    level: 'limited',
    isolated,
    sharedArrayBuffer,
    serviceWorker,
    startHint:
      'This browser blocks service workers (private browsing?), so Python may not start. ' +
      'Try a normal window; editing, review and export still work.',
    summary: 'Python may not run in this browser',
    detail:
      'This browser has neither cross-origin isolation nor service workers ' +
      '(private browsing or a strict privacy setting can disable them), so ' +
      'Python execution may not start. Notebook editing, proposals, review ' +
      'and export still work. Try a normal (non-private) window in a ' +
      'current Chrome, Edge, Firefox or Safari.'
  };
}

/** Wait for actual control of this page, not just an installed registration.
 * A later retry always checks the current controller again. */
export async function sampleRuntimeReady(
  env: IRuntimeEnvironment,
  timeoutMs = 4000
): Promise<boolean> {
  const runtime = describeRuntimeSupport(env);
  if (runtime.level === 'full') {
    return true;
  }
  if (!runtime.serviceWorker) {
    return false;
  }
  try {
    const worker = env.navigator?.serviceWorker as ServiceWorkerContainer;
    if (worker.controller) {
      return true;
    }
    return await new Promise<boolean>(resolve => {
      const finish = (): void => {
        clearTimeout(timer);
        worker.removeEventListener('controllerchange', changed);
        resolve(Boolean(worker.controller));
      };
      const changed = (): void => {
        if (worker.controller) {
          finish();
        }
      };
      const timer = setTimeout(finish, timeoutMs);
      worker.addEventListener('controllerchange', changed);
      changed();
    });
  } catch {
    return false;
  }
}
