// Two-stage analysis. Stage 1 turns each party's material into a feature
// catalog in its own model context, so one side's documents never share a
// context with the other side's. Stage 2 compares only the two catalogs,
// using the room's prompt. An output gate then anonymises the report.

import { config, llmConfigured } from './config.js';
import { EXTRACT_PROMPT } from './prompts.js';
import { documentText, mediaTranscript } from './extract.js';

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

// Removes names and emails of both parties from the report.
export function anonymise(markdown, room) {
  let out = markdown;
  for (const p of ['A', 'B']) {
    const { name, email } = room.parties[p];
    for (const term of [email, name].filter((t) => t && t.trim().length > 1)) {
      const escaped = term.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(escaped, 'gi'), `Product ${p}`);
    }
  }
  return out.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email removed]');
}

const STOP = new Set(
  'the and for with that this from are was were will can our your you their they have has not but all any into more also use used using such than then them its per via each other which when where what who how about over only most some very may must should could would there here been being out new one two'.split(' '),
);

function keywords(text) {
  const counts = new Map();
  for (const w of text.toLowerCase().match(/[a-zäöüß][a-zäöüß-]{3,}/g) || []) {
    if (!STOP.has(w)) counts.set(w, (counts.get(w) || 0) + 1);
  }
  return counts;
}

// Used when no model is configured, so the whole flow can be tried end to end.
function demoReport(a, b, notes) {
  const strip = (t) => t.replace(/^--- (Document|Recording transcript) ---$/gm, '');
  const ka = keywords(strip(a.text));
  const kb = keywords(strip(b.text));
  const top = (m, filter) =>
    [...m.entries()].filter(([w]) => filter(w)).sort((x, y) => y[1] - x[1]).slice(0, 12).map(([w]) => w);
  const shared = top(ka, (w) => kb.has(w));
  const onlyA = top(ka, (w) => !kb.has(w));
  const onlyB = top(kb, (w) => !ka.has(w));
  const words = (t) => (t.match(/\S+/g) || []).length;
  const list = (xs) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- none found');
  return `> **Demo mode.** No model is configured on this server, so this is a keyword comparison, not an AI analysis. Set LLM_BASE_URL and LLM_MODEL to run the real prompt.

## Executive summary

Product A's material contains about ${words(a.text)} words, Product B's about ${words(b.text)}. They share ${shared.length} of the most frequent terms, which gives a first, rough sense of overlap.

## Terms in both products' material

${list(shared)}

## Terms only in Product A's material

${list(onlyA)}

## Terms only in Product B's material

${list(onlyB)}

## Notes

${list(notes)}`;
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
