// Calls to an OpenAI-compatible model endpoint. In production this is the
// Privatemode proxy, which verifies the provider's attestation and encrypts each
// request to the attested enclave before it leaves the clean room.

import { config } from './config.js';

// Error from the model endpoint. Keeps the provider's short reason (never our data).
export class ModelError extends Error {
  constructor(what, status, body = '') {
    const reason = String(body).replace(/\s+/g, ' ').slice(0, 200);
    super(`${what} failed with HTTP ${status}${reason ? `: ${reason}` : ''}`);
    this.status = status;
  }
}

const auth = () => (config.llm.apiKey ? { Authorization: `Bearer ${config.llm.apiKey}` } : {});

export async function chat(messages, { json = false, model = config.llm.model } = {}) {
  const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth() },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.2,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    }),
  });
  if (!res.ok) throw new ModelError('Model call', res.status, await res.text());
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

export async function transcribe(name, mimetype, buffer) {
  const form = new FormData();
  form.append('model', config.llm.transcribeModel);
  form.append('file', new Blob([buffer], { type: mimetype || 'application/octet-stream' }), name);
  const res = await fetch(`${config.llm.baseUrl}/audio/transcriptions`, { method: 'POST', headers: auth(), body: form });
  if (!res.ok) throw new ModelError('Transcription', res.status, await res.text());
  return (await res.json()).text || '';
}

const FRAME_PROMPT =
  'This is a frame from a software product screen recording. Describe in two or three short sentences which product ' +
  'screen is shown and which features, settings or actions are visible. Do not copy names of people, companies or customers.';

export async function describeFrame(jpeg) {
  return chat(
    [
      {
        role: 'user',
        content: [
          { type: 'text', text: FRAME_PROMPT },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } },
        ],
      },
    ],
    { model: config.llm.visionModel },
  );
}
