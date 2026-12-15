// Report helpers shared by the server and the static demo.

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
export function demoReport(a, b, notes) {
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
  return `> **Demo mode.** No model is configured on this server, so this is a keyword comparison, not an AI analysis. Connect a model to run the real prompt.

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

