import { WebMCPRegistry } from '../../src/webmcp/register';

describe('WebMCP input validation', () => {
  const saved = (globalThis as any).document;
  afterEach(() => {
    (globalThis as any).document = saved;
  });

  async function setup() {
    const handler = jest.fn(async () => ({ done: true }));
    let execute!: (input: unknown, options: unknown) => Promise<any>;
    (globalThis as any).document = {
      modelContext: {
        registerTool: async (tool: any) => {
          execute = tool.execute;
        }
      }
    };
    await new WebMCPRegistry().register([
      { name: 'probe', description: '', inputSchema: {}, handler } as any
    ]);
    return { handler, execute };
  }

  it.each([[[1]], [7], ['text'], [true]])(
    'refuses %p without running the tool',
    async input => {
      const { handler, execute } = await setup();
      const result = await execute(input, {});
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain('INVALID_ARGUMENT');
      expect(handler).not.toHaveBeenCalled();
    }
  );

  it.each([[{ a: 1 }], [undefined], [null]])('accepts %p', async input => {
    const { handler, execute } = await setup();
    await execute(input, {});
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
