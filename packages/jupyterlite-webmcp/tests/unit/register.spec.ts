import { WebMCPRegistry } from '../../src/webmcp/register';
import { summarize } from '../../src/ui/statusText';
import { IToolDefinition } from '../../src/webmcp/types';

function tool(name: string): IToolDefinition {
  return {
    name,
    title: name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    handler: async () => ({})
  } as unknown as IToolDefinition;
}

describe('WebMCPRegistry partial registration', () => {
  // Jest runs in the `node` environment, so there is no `document`: stub one.
  const g = globalThis as any;
  const originalDocument = g.document;
  let registerTool: jest.Mock;
  let failB = true;

  beforeEach(() => {
    failB = true;
    registerTool = jest.fn(async (def: { name: string }) => {
      if (def.name === 'b' && failB) {
        throw new Error('bad schema');
      }
    });
    g.document = { modelContext: { registerTool } };
  });

  afterEach(() => {
    if (originalDocument === undefined) {
      delete g.document;
    } else {
      g.document = originalDocument;
    }
  });

  it('keeps later tools when a middle tool fails', async () => {
    const registry = new WebMCPRegistry();
    await registry.register([tool('a'), tool('b'), tool('c')]);
    expect(registry.state.toolNames).toEqual(['a', 'c']);
    expect(registry.state.failedTools).toEqual([
      { name: 'b', error: 'bad schema' }
    ]);
    expect(registry.state.registrationError).toContain('b');
  });

  it('retries only missing tools without duplicates', async () => {
    const registry = new WebMCPRegistry();
    const tools = [tool('a'), tool('b'), tool('c')];
    await registry.register(tools);
    failB = false;
    registerTool.mockClear();
    await registry.register(tools);
    expect(registerTool.mock.calls.map(c => c[0].name)).toEqual(['b']);
    expect(registry.state.toolNames).toEqual(['a', 'c', 'b']);
    expect(registry.state.failedTools).toBeUndefined();
    expect(registry.state.registrationError).toBeUndefined();
  });

  it('keeps failing tools reported when a retry fails again', async () => {
    const registry = new WebMCPRegistry();
    const tools = [tool('a'), tool('b'), tool('c')];
    await registry.register(tools);
    await registry.register(tools);
    expect(registry.state.toolNames).toEqual(['a', 'c']);
    expect(registry.state.failedTools).toEqual([
      { name: 'b', error: 'bad schema' }
    ]);
    expect(registerTool.mock.calls.map(c => c[0].name)).toEqual([
      'a',
      'b',
      'c',
      'b'
    ]);
  });

  it('serializes concurrent calls and skips duplicate names', async () => {
    failB = false;
    const registry = new WebMCPRegistry();
    const tools = [tool('a'), tool('b'), tool('a')];
    await Promise.all([registry.register(tools), registry.register(tools)]);
    expect(registerTool.mock.calls.map(c => c[0].name)).toEqual(['a', 'b']);
    expect(registry.state.toolNames).toEqual(['a', 'b']);
  });

  it('preserves recent invocations across a retry', async () => {
    const registry = new WebMCPRegistry();
    const tools = [tool('a'), tool('b')];
    await registry.register(tools);
    const def = registerTool.mock.calls.find(c => c[0].name === 'a')![0];
    await def.execute({}, { signal: new AbortController().signal });
    expect(registry.state.recent).toHaveLength(1);
    failB = false;
    await registry.register(tools);
    expect(registry.state.recent).toHaveLength(1);
    expect(registry.state.toolNames).toEqual(['a', 'b']);
  });

  it('reports unavailable, then registers once available', async () => {
    const registry = new WebMCPRegistry();
    const tools = [tool('a')];
    g.document = {};
    await registry.register(tools);
    expect(registry.state.available).toBe(false);
    expect(registry.state.registrationError).toBeUndefined();
    expect(registry.state.failedTools).toBeUndefined();

    g.document = { modelContext: { registerTool } };
    await registry.register(tools);
    expect(registry.state.available).toBe(true);
    expect(registry.state.toolNames).toEqual(['a']);
  });

  it('summarizes a partial failure distinctly from a total failure', async () => {
    const registry = new WebMCPRegistry();
    await registry.register([tool('a'), tool('b')]);
    expect(summarize(registry.state, null).text).toBe('WebMCP partial');
    const none = new WebMCPRegistry();
    await none.register([tool('b')]);
    expect(summarize(none.state, null).text).toBe('WebMCP error');
  });
});
