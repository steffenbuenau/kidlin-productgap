// Turns uploaded files into plain text. Runs on decrypted buffers in memory only.

import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import { config, llmConfigured } from './config.js';

const ext = (name) => (name.toLowerCase().match(/\.[a-z0-9]+$/) || [''])[0];

export const DOC_EXT = ['.pdf', '.docx', '.txt', '.md', '.csv', '.json', '.html', '.htm'];
export const MEDIA_EXT = ['.mp4', '.mov', '.webm', '.mkv', '.m4a', '.mp3', '.wav'];

export function classify(name) {
  const e = ext(name);
  if (DOC_EXT.includes(e)) return 'document';
  if (MEDIA_EXT.includes(e)) return 'media';
  return null;
}

export async function documentText(name, buffer) {
  const e = ext(name);
  if (e === '.pdf') {
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    try {
      return (await parser.getText()).text;
    } finally {
      await parser.destroy();
    }
  }
  if (e === '.docx') return (await mammoth.extractRawText({ buffer })).value;
  if (e === '.html' || e === '.htm') return buffer.toString('utf8').replace(/<[^>]+>/g, ' ');
  return buffer.toString('utf8');
}

// Speech to text through an OpenAI-compatible /audio/transcriptions endpoint,
// for example a self-hosted Whisper. Returns null when none is configured.
export async function mediaTranscript(name, mimetype, buffer) {
  if (!llmConfigured() || !config.llm.transcribeModel) return null;
  const form = new FormData();
  form.append('model', config.llm.transcribeModel);
  form.append('file', new Blob([buffer], { type: mimetype || 'application/octet-stream' }), name);
  const res = await fetch(`${config.llm.baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: config.llm.apiKey ? { Authorization: `Bearer ${config.llm.apiKey}` } : {},
    body: form,
  });
  if (!res.ok) throw new Error(`Transcription failed with HTTP ${res.status}`);
  return (await res.json()).text || '';
}
