# Quickstart

Two ways in: use the hosted demo (nothing to install), or add the extension to
your own JupyterLab or JupyterLite.

## Try the hosted demo

1. Open the [live demo](https://jupyterlite-web-mcp.vercel.app/) and choose **Try the sample notebook**. It opens `customer-analysis.ipynb` with a guide. **Skip the guide** opens the same notebook without the bar.
2. Choose **Try proposal** in the bar or **Stage example proposal** in the Agent panel. The sample switches cell updates to Propose mode and suggests a local edit without contacting an agent. Compare the removed and added lines. Use **Tab** to reach Accept, the optional reason and Deny. Press **Enter** on a button to choose it.
3. **Deny** keeps the original. Try again and **Accept** to divide by eligible paid sessions. If you edited the cell during review, the proposal stops with `STALE_CELL` and preserves your version.
4. Select **Run sample** or **Run setup and conversion**. Each run executes three setup cells and then `conversion-rate`. The first run needs a network connection to download Python packages. Expect 36 conversions and **2.9%** with the bundled data.

If the page won't open offline, reconnect and open the link again. Python
can take longer to download than the notebook. If **Still waiting for Python**
persists, check your connection and save all open work before reloading the
tab. Reloading interrupts the current run. Choose **Run sample** again after
the saved notebook opens. If your network blocks the download, you can still
review, edit and save the notebook.

On a phone, open **Agent panel** from the bar and use **Close** to return.
If you hide the guide with **×**, press **Enter** on **Show notebook bar**
to bring it back. The local example needs JavaScript and works without an
account, agent or API key.

When you reopen a saved sample, the last output can still be visible.
Choose **Run sample** to repeat setup and calculate the result in the current
kernel. Download a copy of your notebook before resetting browser storage.

For a read-only sample, check **Agent → Access** and retry after restoring
write access if appropriate. If setup or conversion code has been customized,
review and run those cells manually. For a missing kernel, select Python
(Pyodide) in the notebook toolbar. You can still edit or download the notebook.

### Try a compatible browser agent

Use a browser and agent that support `document.modelContext`. Check the
Agent panel for registration. **WebMCP ready** means tools are available.
It cannot tell you whether an agent is listening. Start on an unchanged
sample and select **Propose** before asking your agent for an edit.
Only updates to existing cells wait for review. Other tools, including
execution, run immediately. Use only trusted agents and notebooks.

```text
Open customer-analysis.ipynb. The conversion rate looks wrong to me:
read the conversion-rate cell and check its denominator against how
eligible_sessions is defined further up. If it's wrong, fix only that
expression. After I accept, run the setup cells and conversion-rate.
Leave a review comment on the changed line explaining why.
```

You should see the targeted cell ring and report `Applying…`,
`converted / visitors` become `converted / eligible_sessions`, a `±2 changed`
button appear (click it for the diff), the execution count increment, and a
review thread show up in the **Agent** panel.

### Then try the parts that aren't about prompting

- **Highlight** `eligible_sessions` and ask the agent what you selected. It reads the exact substring.
- **Right-click a cell → Agent Access → Hidden**, then ask the agent to read it. It will behave as if the cell doesn't exist, while you can still edit it.
- **Edit a cell without saving**, then ask the agent to rewrite it. The write is refused and your text is untouched.
- **Switch the Agent panel to Propose mode** and ask for another edit. It waits for your Accept or Deny. See [Propose mode](/propose-mode).

Other seeded notebooks: `needs-review.ipynb` (deliberate problems, good for a
review task) and `reviewed-analysis.ipynb` (a finished human-and-agent session
with review threads). `scratch.ipynb` is nearly empty, for experiments.

### Download a notebook copy

In the demo’s File Browser, right-click the notebook and choose **Download**.
You can download an imported notebook before its first save. The copy contains
the file stored in this browser. To include edits from an open tab, save the
notebook first.

## Add it to your own notebooks

```bash
pip install jupyterlite-webmcp
jupyter labextension list   # should show jupyterlite-webmcp enabled OK
jupyter lab
```

For a JupyterLite site, add `jupyterlite-webmcp` to your `requirements.txt`
next to `jupyterlite-core` and the Pyodide kernel, then run `jupyter lite build`.
The [install guide](/install) covers each platform and how to verify it.

## Check the tools by hand

In a WebMCP-capable browser, open the devtools console:

```js
const tools = await document.modelContext.getTools();
tools.map(t => t.name);                                        // 22 names
const ctx = tools.find(t => t.name === 'jupyter_get_context');
JSON.parse(await document.modelContext.executeTool(ctx, '{}'));
```

Chrome passes arguments and results as JSON strings; each result parses to a
`{ content, structuredContent, isError }` envelope. The
[tool reference](/webmcp-tools) lists inputs, outputs, bounds and error codes.
