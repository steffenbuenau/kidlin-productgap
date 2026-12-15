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

// Logs timing and token counts only, never content.
const log = (what, model, started, usage) => {
  if (!config.llm.log) return;
  const t = ((Date.now() - started) / 1000).toFixed(1);
  const tokens = usage ? ` ${usage.prompt_tokens ?? '?'} in / ${usage.completion_tokens ?? '?'} out` : '';
  console.log(`[model] ${what} ${model} ${t}s${tokens}`);
};

// Streams the answer, so long reports do not hit idle timeouts on the way and
// a stalled call is noticed quickly. Falls back to a plain JSON answer when the
// server does not stream.
export async function chat(messages, { json = false, model = config.llm.model, effort = config.llm.reasoningEffort, label = 'chat', maxTokens } = {}) {
  const started = Date.now();
  if (config.llm.log) console.log(`[model] ${label} ${model} started`);
  const total = AbortSignal.timeout(config.llm.timeoutSec * 1000);
  const idle = new AbortController();
  let idleTimer;
  const touch = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idle.abort(new Error(`no data from the model for ${config.llm.idleSec}s`)), config.llm.idleSec * 1000);
  };
  touch();
  try {
    const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth() },
      signal: AbortSignal.any([total, idle.signal]),
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.2,
        stream: true,
        stream_options: { include_usage: true },
        ...(maxTokens ? { max_tokens: maxTokens } : {}),
        ...(effort ? { reasoning_effort: effort } : {}),
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    if (!res.ok) throw new ModelError('Model call', res.status, await res.text());

    if (!(res.headers.get('content-type') || '').includes('text/event-stream')) {
      const data = await res.json();
      log(label, model, started, data.usage);
      return data.choices?.[0]?.message?.content || '';
    }

    let content = '';
    let reasoningChars = 0;
    let finish = null;
    let usage = null;
    let buffered = '';
    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
      touch();
      buffered += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, nl).trim();
        buffered = buffered.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        let event;
        try {
          event = JSON.parse(payload);
        } catch {
          continue;
        }
        if (event.usage) usage = event.usage;
        const choice = event.choices?.[0];
        content += choice?.delta?.content || '';
        reasoningChars += (choice?.delta?.reasoning_content || choice?.delta?.reasoning || '').length;
        if (choice?.finish_reason) finish = choice.finish_reason;
      }
    }
    log(label, model, started, usage);
    if (!content.trim() && finish === 'length' && reasoningChars) {
      throw new Error(`${label}: the model spent its whole token budget on reasoning; lower reasoning effort or raise max tokens`);
    }
    return content;
  } finally {
    clearTimeout(idleTimer);
  }
}

export async function transcribe(name, mimetype, buffer) {
  const form = new FormData();
  form.append('model', config.llm.transcribeModel);
  form.append('file', new Blob([buffer], { type: mimetype || 'application/octet-stream' }), name);
  const started = Date.now();
  if (config.llm.log) console.log(`[model] transcription ${config.llm.transcribeModel} started (${buffer.length} bytes)`);
  const res = await fetch(`${config.llm.baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: auth(),
    body: form,
    signal: AbortSignal.timeout(config.llm.timeoutSec * 1000),
  });
  if (!res.ok) throw new ModelError('Transcription', res.status, await res.text());
  const text = (await res.json()).text || '';
  log('transcription', config.llm.transcribeModel, started);
  return text;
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
    { model: config.llm.visionModel, effort: 'low', label: 'keyframe' },
  );
}
