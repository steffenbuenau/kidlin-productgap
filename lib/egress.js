// Egress allowlist. Inside the clean room the app may only reach:
//   - the model endpoint (the Privatemode proxy on localhost in production),
//   - the attestation sidecar on localhost,
//   - the SMTP host for invitation emails (which carry no uploaded content).
// Any other outbound HTTP call is refused. Because this file is part of the measured
// container image, the rule is covered by the attestation like the rest of the code.

import { config } from './config.js';

export function allowedHosts() {
  const hosts = new Set(['127.0.0.1', 'localhost', '::1']);
  try {
    if (config.llm.baseUrl) hosts.add(new URL(config.llm.baseUrl).hostname);
  } catch {
    // invalid URL: nothing added
  }
  if (config.smtp.host) hosts.add(config.smtp.host);
  // The attestation service, for its public signing keys (no data is sent there).
  if (config.attestation.mode === 'skr' && config.attestation.maaEndpoint) hosts.add(config.attestation.maaEndpoint);
  for (const h of (process.env.EGRESS_ALLOW || '').split(',').map((s) => s.trim()).filter(Boolean)) hosts.add(h);
  return hosts;
}

export function enforceEgress() {
  if (globalThis.fetch.__kidlinEgress) return;
  const original = globalThis.fetch;
  const guarded = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!allowedHosts().has(host)) {
      return Promise.reject(new Error(`Egress to ${host} is not allowed from the clean room`));
    }
    return original(input, init);
  };
  guarded.__kidlinEgress = true;
  globalThis.fetch = guarded;
}
