// Prints the MCP tools/list result for some tools (all with no argument), as an eval mock's
// _tools.json: the real names, descriptions and input schemas, without a running server.
//   node scripts/mcp-tools-json.ts shows_list,search > ../../../plugins/autologger/evals/mocks/autologger/_tools.json
import { loadOps } from '../src/kernel.ts';

await loadOps();
const { mcpTools } = await import('../src/mcp/server.ts');
const want = process.argv[2]?.split(',');
const tools = mcpTools().tools.filter((t) => !want || want.includes(t.name));
process.stdout.write(`${JSON.stringify({ tools }, null, 1)}\n`);
process.exit(0);
