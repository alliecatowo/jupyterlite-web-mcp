import {
  describeRuntimeSupport,
  sampleRuntimeReady
} from '../../src/ui/runtimeSupport';

describe('describeRuntimeSupport', () => {
  it('says nothing when the page is isolated and SharedArrayBuffer exists', () => {
    const result = describeRuntimeSupport({
      crossOriginIsolated: true,
      SharedArrayBuffer: function () {},
      navigator: { serviceWorker: {} }
    });
    expect(result.level).toBe('full');
    expect(result.summary).toBeNull();
    expect(result.detail).toBeNull();
  });

  it('explains the compatibility mode when isolation is missing (WebKit)', () => {
    const result = describeRuntimeSupport({
      crossOriginIsolated: false,
      navigator: { serviceWorker: {} }
    });
    expect(result.level).toBe('fallback');
    expect(result.summary).toMatch(/compatibility mode/i);
    expect(result.detail).toMatch(/Save your work before reloading/);
  });

  it('does not claim that the presence of an API proves a running service worker', () => {
    const result = describeRuntimeSupport({
      crossOriginIsolated: false,
      navigator: { serviceWorker: { controller: null } }
    });
    expect(result.level).toBe('limited');
    expect(result.summary).toMatch(/waiting for a service worker/);
    expect(result.detail).toMatch(/give the browser a moment/);
    expect(result.detail).toMatch(
      /If service workers are blocked, save your work/
    );
    expect(result.detail).not.toMatch(/cells still run|runs through/i);
  });

  it('waits for first control, removes the listener and notices recovery on retry', async () => {
    const worker = Object.assign(new EventTarget(), {
      controller: null as object | null
    });
    const removed = jest.spyOn(worker, 'removeEventListener');
    const env = { navigator: { serviceWorker: worker } };
    const first = sampleRuntimeReady(env);
    worker.dispatchEvent(new Event('controllerchange'));
    worker.controller = {};
    worker.dispatchEvent(new Event('controllerchange'));
    expect(await first).toBe(true);
    expect(removed).toHaveBeenCalledTimes(1);
    worker.controller = null;
    expect(await sampleRuntimeReady(env, 1)).toBe(false);
    expect(removed).toHaveBeenCalledTimes(2);
    worker.controller = {};
    expect(await sampleRuntimeReady(env)).toBe(true);
    expect(describeRuntimeSupport(env).level).toBe('fallback');
  });

  it('accepts isolated shared memory without workers and rejects missing transports', async () => {
    expect(
      await sampleRuntimeReady({
        crossOriginIsolated: true,
        SharedArrayBuffer: function () {}
      })
    ).toBe(true);
    expect(await sampleRuntimeReady({ navigator: {} })).toBe(false);
  });

  it('treats isolation without SharedArrayBuffer as fallback, not full', () => {
    const result = describeRuntimeSupport({
      crossOriginIsolated: true,
      navigator: { serviceWorker: {} }
    });
    expect(result.level).toBe('fallback');
  });

  it('reports limited support when service workers are unavailable too', () => {
    const result = describeRuntimeSupport({
      crossOriginIsolated: false,
      navigator: {}
    });
    expect(result.level).toBe('limited');
    expect(result.detail).toMatch(/still work/);
  });

  it('claims nothing about a missing or hostile environment', () => {
    for (const env of [null, undefined]) {
      const result = describeRuntimeSupport(env);
      expect(result.level).toBe('unknown');
      expect(result.detail).toBeNull();
      expect(result.startHint).toBeNull();
    }
    const hostile = {} as Record<string, unknown>;
    Object.defineProperty(hostile, 'crossOriginIsolated', {
      get() {
        throw new Error('blocked');
      }
    });
    expect(describeRuntimeSupport(hostile).level).toBe('unknown');
  });

  it('offers a short start hint only when support is reduced', () => {
    expect(
      describeRuntimeSupport({
        crossOriginIsolated: true,
        SharedArrayBuffer: function () {},
        navigator: { serviceWorker: {} }
      }).startHint
    ).toBeNull();
    expect(
      describeRuntimeSupport({
        crossOriginIsolated: false,
        navigator: { serviceWorker: {} }
      }).startHint
    ).toMatch(/compatibility mode/);
    expect(
      describeRuntimeSupport({ crossOriginIsolated: false, navigator: {} })
        .startHint
    ).toMatch(/service workers/);
  });
});
