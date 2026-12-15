// Two-stage analysis. Stage 1 turns each party's material into a feature
// catalog in its own model context, so one side's documents never share a
// context with the other side's. Stage 2 compares only the two catalogs,
// using the room's prompt. An output gate then anonymises the report.

import { config, llmConfigured } from './config.js';
import { EXTRACT_PROMPT } from './prompts.js';
import { documentText, mediaText } from './extract.js';
import { chat } from './llm.js';
import { anonymise, demoReport } from '../public/shared/report.js';

export { anonymise };

// Decrypts and converts one party's files to text, in memory.
export async function partyCorpus(store, room, party) {
  const parts = [];
  const notes = [];
  for (const file of room.parties[party].files) {
    const buffer = await store.readFile(room, file);
    try {
      if (file.kind === 'document') {
        parts.push(`--- Document ---\n${await documentText(file.name, buffer)}`);
      } else {
        const media = await mediaText(file.name, file.mimetype, buffer);
        parts.push(...media.parts);
        notes.push(...media.notes);
      }
    } finally {
      buffer.fill(0);
    }
  }
  const text = parts.join('\n\n').slice(0, config.maxCharsPerParty);
  return { text, notes };
}

async function extractCatalog(text) {
  const raw = await chat(
    [
      { role: 'system', content: EXTRACT_PROMPT },
      { role: 'user', content: `<material>\n${text}\n</material>` },
    ],
    { json: true, label: 'extract catalog', effort: 'low' },
  );
  try {
    const parsed = JSON.parse(raw.replace(/^```(json)?|```$/g, '').trim());
    return Array.isArray(parsed.features) ? parsed.features.slice(0, 200) : [];
  } catch {
    return [];
  }
}

export async function runAnalysis(store, room) {
  const a = await partyCorpus(store, room, 'A');
  const b = await partyCorpus(store, room, 'B');
  const notes = [...a.notes.map((n) => `Product A: ${n}`), ...b.notes.map((n) => `Product B: ${n}`)];

  let markdown;
  let mode;
  let featuresA = 0;
  let featuresB = 0;
  if (llmConfigured()) {
    const [catA, catB] = [await extractCatalog(a.text), await extractCatalog(b.text)];
    featuresA = catA.length;
    featuresB = catB.length;
    markdown = await chat([
      { role: 'system', content: room.prompt },
      {
        role: 'user',
        content: `Product A feature catalog:\n${JSON.stringify(catA)}\n\nProduct B feature catalog:\n${JSON.stringify(catB)}`,
      },
    ], { label: 'compare', maxTokens: 24000 });
    if (notes.length) markdown += `\n\n## Processing notes\n\n${notes.map((n) => `- ${n}`).join('\n')}`;
    mode = 'model';
  } else {
    markdown = demoReport(a, b, notes);
    mode = 'demo';
  }
  a.text = '';
  b.text = '';
  return {
    markdown: anonymise(markdown, room),
    mode,
    model: mode === 'model' ? config.llm.model : null,
    features: mode === 'model' ? { A: featuresA, B: featuresB } : null,
    createdAt: new Date().toISOString(),
  };
}
