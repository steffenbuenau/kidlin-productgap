// End-to-end test against a real model endpoint, normally the Privatemode proxy.
// Runs the full clean-room analysis on the invented products in samples/ and
// writes the report to out/report.md. Fails if the model path was not used,
// if the report is empty, or if a party's product name leaks into it.
//
// Usage: LLM_BASE_URL=http://localhost:8080/v1 LLM_MODEL=glm-latest node scripts/privatemode-smoke.js [video]

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RoomStore } from '../lib/store.js';
import { classify } from '../lib/extract.js';
import { runAnalysis } from '../lib/analysis.js';
import { llmConfigured } from '../lib/config.js';

if (!llmConfigured()) {
  console.error('Set LLM_BASE_URL and LLM_MODEL first.');
  process.exit(2);
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const store = new RoomStore({ dataDir: await fs.mkdtemp(path.join(os.tmpdir(), 'kpg-smoke-')), ttlHours: 1 });
await store.init();
const room = store.create({
  partyA: { name: 'Northwind Ledger', email: 'a@example.com' },
  partyB: { name: 'Brightline Books', email: 'b@example.com' },
});

const add = async (party, file, mimetype) => {
  const buffer = await fs.readFile(file);
  await store.addFile(room, party, { originalname: path.basename(file), mimetype, buffer }, classify(file));
  console.log(`Party ${party}: added ${path.basename(file)} (${buffer.length} bytes)`);
};
await add('A', path.join(root, 'samples/party-a/product-overview.md'), 'text/markdown');
await add('B', path.join(root, 'samples/party-b/product-overview.md'), 'text/markdown');
if (process.argv[2]) await add('B', path.resolve(process.argv[2]), 'video/mp4');

const started = Date.now();
const report = await runAnalysis(store, room);
room.report = report;
const receipt = await store.shred(room, 'analysis complete');
const seconds = ((Date.now() - started) / 1000).toFixed(1);

await fs.mkdir(path.join(root, 'out'), { recursive: true });
await fs.writeFile(path.join(root, 'out/report.md'), report.markdown);
await fs.writeFile(path.join(root, 'out/receipt.json'), JSON.stringify(receipt, null, 2));

console.log(`\nMode: ${report.mode}, model: ${report.model}, ${seconds}s, ${report.markdown.length} characters`);
console.log(`Features extracted: Product A ${report.features?.A}, Product B ${report.features?.B}\n`);
console.log(report.markdown);

const problems = [];
if (report.mode !== 'model') problems.push('the model was not used');
if (report.markdown.trim().length < 400) problems.push('the report is very short');
if (!report.features?.A || !report.features?.B) problems.push('a feature catalog is empty');
for (const name of ['Northwind', 'Brightline']) if (report.markdown.includes(name)) problems.push(`"${name}" leaked into the report`);
if (process.argv[2] && !/could not be|no transcription model|not described|no usable/.test(report.markdown)) {
  console.log('Recording: transcript and screens were both used.');
} else if (process.argv[2]) {
  console.log('WARNING: part of the recording was not processed, see the processing notes in the report.');
}
if (problems.length) {
  console.error(`\nFAILED: ${problems.join('; ')}`);
  process.exit(1);
}
console.log('\nOK: report produced through the model, no product names in it, inputs deleted.');
