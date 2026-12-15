// Two-stage analysis. Stage 1 turns each party's material into a feature
// catalog in its own model context, so one side's documents never share a
// context with the other side's. Stage 2 compares only the two catalogs,
// using the room's prompt. An output gate then anonymises the report.

import { config, llmConfigured } from './config.js';
import { EXTRACT_PROMPT } from './prompts.js';
import { documentText, mediaTranscript } from './extract.js';
import { anonymise, demoReport } from '../public/shared/report.js';

export { anonymise };

async function chat(messages, { json = false } = {}) {
  const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(config.llm.apiKey ? { Authorization: `Bearer ${config.llm.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: config.llm.model,
      messages,
      temperature: 0.2,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Model call failed with HTTP ${res.status}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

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
        const transcript = await mediaTranscript(file.name, file.mimetype, buffer);
        if (transcript === null) notes.push('A recording was uploaded but no transcription model is configured.');
        else parts.push(`--- Recording transcript ---\n${transcript}`);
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
    { json: true },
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
  if (llmConfigured()) {
    const [catA, catB] = [await extractCatalog(a.text), await extractCatalog(b.text)];
    markdown = await chat([
      { role: 'system', content: room.prompt },
      {
        role: 'user',
        content: `Product A feature catalog:\n${JSON.stringify(catA)}\n\nProduct B feature catalog:\n${JSON.stringify(catB)}`,
      },
    ]);
    if (notes.length) markdown += `\n\n## Processing notes\n\n${notes.map((n) => `- ${n}`).join('\n')}`;
    mode = 'model';
  } else {
    markdown = demoReport(a, b, notes);
    mode = 'demo';
  }
  a.text = '';
  b.text = '';
  return { markdown: anonymise(markdown, room), mode, model: mode === 'model' ? config.llm.model : null, createdAt: new Date().toISOString() };
}
