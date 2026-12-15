// Turns uploaded files into plain text. Runs on decrypted buffers in memory only.

import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import { config, llmConfigured } from './config.js';
import { transcribe, describeFrame } from './llm.js';
import { hasFfmpeg, splitMedia } from './media.js';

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

// Turns a recording into text: a transcript of its audio and short descriptions
// of keyframes. Returns { parts: [string], notes: [string] }.
export async function mediaText(name, mimetype, buffer) {
  const notes = [];
  const parts = [];
  if (!llmConfigured()) return { parts, notes: ['A recording was uploaded but no model is configured.'] };
  const wantTranscript = Boolean(config.llm.transcribeModel);
  const wantFrames = Boolean(config.llm.visionModel);
  if (!wantTranscript && !wantFrames) {
    return { parts, notes: ['A recording was uploaded but no transcription model is configured.'] };
  }

  if (!(await hasFfmpeg())) {
    // Without ffmpeg, send the file as it is. Works for plain audio files.
    if (wantTranscript) parts.push(`--- Recording transcript ---\n${await transcribe(name, mimetype, buffer)}`);
    if (wantFrames) notes.push('Screens of a recording were not described because ffmpeg is not installed.');
    return { parts, notes };
  }

  const { audio, frames } = await splitMedia(name, buffer, {
    frameEverySec: config.llm.frameEverySec,
    maxFrames: config.llm.maxFrames,
    wantFrames,
  });
  try {
    // One failing step (for example a model the plan does not include) should
    // not stop the analysis: the other step still runs, and the report says so.
    if (wantTranscript && audio) {
      try {
        const text = (await transcribe('audio.mp3', 'audio/mpeg', audio)).trim();
        if (text) parts.push(`--- Recording transcript ---\n${text}`);
      } catch (e) {
        notes.push(`The audio of a recording could not be transcribed (${e.status ? `HTTP ${e.status}` : 'error'}).`);
        console.warn(e.message);
      }
    }
    if (wantFrames && frames.length) {
      try {
        const lines = [];
        for (const f of frames) lines.push(`[about ${f.at}s] ${(await describeFrame(f.jpeg)).trim()}`);
        parts.push(`--- Recording screens ---\n${lines.join('\n')}`);
      } catch (e) {
        notes.push(`The screens of a recording could not be described (${e.status ? `HTTP ${e.status}` : 'error'}).`);
        console.warn(e.message);
      }
    }
    if (!parts.length) notes.push('A recording was uploaded but contained no usable audio or screens.');
  } finally {
    audio?.fill(0);
    for (const f of frames) f.jpeg.fill(0);
  }
  return { parts, notes };
}
