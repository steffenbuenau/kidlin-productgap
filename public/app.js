// Kidlin ProductGap front end. Plain JavaScript, no build step.

import { demoApi } from './demo.js';
import { SAMPLE_REPORT } from './shared/sample.js';
import { checkCleanRoom, cleanRoomState, sealFiles, attestationHtml, trustDocument, maaKeys } from './attest.js';
import { verifyCertificate, filesDigest, sha256Hex, certificateFileName } from './shared/certificate.js';
import { decodeJwt } from './shared/verify.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtBytes = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const LAST_ROOM = 'kidlin.lastRoom';

let cfg = null;
let DEMO = false; // true when no backend answers: the static demo runs in the browser
let current = null; // { id, token }
let pollTimer = null;
let inviteLink = null; // shown to Party A when email is not configured

async function api(path, opts = {}) {
  if (DEMO) return demoApi(path, opts);
  const { method = 'GET', body, token, form, extraHeaders = {} } = opts;
  const headers = { ...extraHeaders };
  if (token) headers['x-room-token'] = token;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { method, headers, body: form || (body ? JSON.stringify(body) : undefined) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- routing ----------

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  const tab = ['room', 'sample', 'privacy', 'imprint', 'verify'].includes(parts[0]) ? parts[0] : 'overview';
  document.querySelectorAll('.tab').forEach((s) => (s.hidden = s.id !== `tab-${tab}`));
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  clearInterval(pollTimer);
  if (tab === 'sample') $('#sample-report').innerHTML = markdown(SAMPLE_REPORT);
  if (tab === 'verify') renderVerify();
  if (tab === 'room') {
    if (parts[1] && parts[2]) {
      if (current?.id !== parts[1]) inviteLink = null;
      current = { id: parts[1], token: parts[2] };
      localStorage.setItem(LAST_ROOM, JSON.stringify(current));
      loadRoom();
    } else {
      const last = JSON.parse(localStorage.getItem(LAST_ROOM) || 'null');
      renderCreate(last);
    }
  }
  window.scrollTo(0, 0);
}

// ---------- create room ----------

function renderCreate(last) {
  $('#room-root').innerHTML = `
    <h1>Run a product gap room</h1>
    <p class="lead">You are Party A, the buyer. Upload your side first, then we send the seller a private link. They see the same prompt and decide on the same terms.</p>
    ${last ? `<div class="banner">You have a room open in this browser. <a href="#/room/${esc(last.id)}/${esc(last.token)}">Return to it</a></div>` : ''}
    <form id="create" class="card">
      <div class="form-grid">
        <div><label for="a-name">Your name or deal team (buyer)</label><input id="a-name" type="text" required maxlength="120" placeholder="Corp Dev team"></div>
        <div><label for="a-email">Your email</label><input id="a-email" type="email" required placeholder="you@company.com"></div>
        <div><label for="b-name">Seller's contact name</label><input id="b-name" type="text" maxlength="120" placeholder="Optional"></div>
        <div><label for="b-email">Seller's email</label><input id="b-email" type="email" required placeholder="cto@seller.com"></div>
      </div>
      <p class="muted">Names and emails are used for the invitation only. The report is anonymised: it refers to Product A and Product B.</p>
      <div class="row"><button class="btn primary" type="submit">Create room</button><span id="create-msg" class="muted"></span></div>
    </form>`;
  $('#create').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#create-msg').textContent = 'Creating…';
    try {
      const r = await api('/api/rooms', {
        method: 'POST',
        body: {
          partyA: { name: $('#a-name').value, email: $('#a-email').value },
          partyB: { name: $('#b-name').value, email: $('#b-email').value },
        },
      });
      location.hash = `#/room/${r.roomId}/${r.token}`;
    } catch (err) {
      $('#create-msg').textContent = err.message;
    }
  });
}

// ---------- room ----------

async function loadRoom() {
  try {
    const room = await api(`/api/rooms/${current.id}`, { token: current.token });
    const editing = document.activeElement?.matches?.('#room-root textarea, #room-root input') || !$('#modal').hidden;
    if (!editing) renderRoom(room);
    clearTimeout(pollTimer);
    const awaitingCertificate = !DEMO && ['done', 'failed'].includes(room.status) && !room.certificate;
    if (room.status === 'running' || room.status === 'collecting' || awaitingCertificate) {
      pollTimer = setTimeout(loadRoom, room.status === 'collecting' ? 5000 : 2000);
    }
  } catch (err) {
    $('#room-root').innerHTML = `<div class="banner error">${esc(err.message)}</div><p><a href="#/room">Open a new room</a></p>`;
    localStorage.removeItem(LAST_ROOM);
  }
}

const partyLabel = (p) => (p === 'A' ? 'Party A (buyer)' : 'Party B (seller)');

function renderRoom(room) {
  const a = room.you === 'A';
  const other = a ? 'B' : 'A';
  const busy = room.status !== 'collecting';
  const accept = '.pdf,.docx,.txt,.md,.csv,.json,.html,.mp4,.mov,.webm,.mkv,.m4a,.mp3,.wav';
  const statusPill = (ok, yes, no) => `<span class="pill ${ok ? 'ok' : ''}">${ok ? yes : no}</span>`;

  $('#room-root').innerHTML = `
    <div class="row" style="justify-content:space-between">
      <div><p class="eyebrow">Product gap room · you are ${partyLabel(room.you)}</p><h1>${room.status === 'done' ? 'The analysis is complete' : a ? 'Your side of the analysis' : `${esc(room.other.name || 'The buyer')} invited you to a product gap room`}</h1></div>
      <span class="pill ${room.plan === 'paid' ? 'ok' : ''}">${room.plan === 'paid' ? 'Pro' : 'Free'}</span>
    </div>
    ${!a && room.status === 'collecting' ? `<p class="lead"><strong>${esc(room.other.name || 'The buyer')} has already uploaded ${room.other.fileCount} file(s), ${fmtBytes(room.other.totalBytes)}. Nothing runs until you have read the prompt and pressed Go.</strong> Upload your documents or demo-tenant recordings. Neither side sees the other's files. Both receive the same capability report, then all uploads are deleted. <a href="#/sample">See a sample report</a>.</p>` : ''}
    <div class="banner">Keep this page's link private: it is your key to the room. <button class="btn small" id="copy-own">Copy my link</button></div>
    ${room.error ? `<div class="banner error">${esc(room.error)}</div>` : ''}

    ${room.status === 'done' ? renderReport(room) : ''}
    ${room.status === 'running' ? `<div class="banner">Both sides pressed Go. The analysis is running…</div>` : ''}

    <div class="status-row">
      <div class="card">
        <h3>You, ${partyLabel(room.you)}</h3>
        <p>${statusPill(room.me.files.length, `${room.me.files.length} file(s) uploaded`, 'No files yet')}
           ${a ? statusPill(room.me.submitted, 'Seller invited', 'Seller not invited yet') : ''}
           ${statusPill(room.me.go, 'Go pressed', 'Not ready')}</p>
      </div>
      <div class="card">
        <h3>${partyLabel(other)}</h3>
        <p>${statusPill(room.other.fileCount, `${room.other.fileCount} file(s), ${fmtBytes(room.other.totalBytes)}`, 'No files yet')}
           ${statusPill(room.other.go, 'Go pressed', 'Not ready')}</p>
        <p class="muted">You see only a count and size, never the other side's files.</p>
      </div>
    </div>

    ${busy ? '' : `
    <div class="card stack" style="margin-top:1rem">
      <h3>1. Upload your documents and recordings</h3>
      <p class="muted">Product sheets, architecture charts, API docs, Q&A notes (PDF, DOCX, TXT, MD, CSV, JSON, HTML) and demo recordings (MP4, MOV, WEBM, MP3, WAV). Up to ${cfg?.maxFileMb || 100} MB per file. Please use demo tenants and non-production data.</p>
      <div class="dropzone" id="drop">Drop files here or click to choose<input id="file" type="file" multiple accept="${accept}" hidden></div>
      <div class="room-attest">${DEMO ? '' : attestationHtml()}</div>
      <div id="upload-msg" class="muted"></div>
      ${renderFiles(room.me.files)}
    </div>

    ${a ? `
    <div class="card stack" style="margin-top:1rem">
      <h3>2. Invite the seller</h3>
      <p class="muted">We email ${esc(room.me.files.length ? 'the seller' : 'the seller once you have uploaded')} a private link to upload their material.</p>
      <div class="row"><button class="btn" id="submit" ${room.me.files.length ? '' : 'disabled'}>${room.me.submitted ? 'Send the invitation again' : 'Send invitation email'}</button><span id="submit-msg" class="muted"></span></div>
      <div id="invite-link">${inviteLink ? `<p class="muted">${DEMO ? 'Demo: no email is sent. Open this link in this browser to play the seller (Party B):' : 'Email is not configured on this server. Send the seller this link yourself:'}</p><div class="copy"><input type="text" readonly value="${esc(inviteLink)}"><button class="btn small" id="copy-invite">Copy</button></div>` : ''}</div>
    </div>` : ''}

    <div class="card stack" style="margin-top:1rem">
      <h3>${a ? '3' : '2'}. The analysis prompt</h3>
      ${renderPrompt(room)}
    </div>

    <div class="card stack" style="margin-top:1rem">
      <h3>${a ? '4' : '3'}. Press Go</h3>
      <p class="muted">The analysis starts when both sides have pressed Go for the prompt with fingerprint <span class="hash">${esc(room.promptHash.slice(0, 16))}</span>. Afterwards all uploaded files and the room key are destroyed. Adding files later resets your Go.</p>
      <div class="row"><button class="btn primary" id="go" ${room.me.go ? 'disabled' : ''}>${room.me.go ? `Waiting for ${partyLabel(other)}…` : 'Go'}</button><span id="go-msg" class="muted"></span></div>
    </div>`}

    ${room.receipt ? renderReceipt(room) : ''}
    ${room.certificate ? renderCertificate(room) : ''}

    <details class="card" style="margin-top:1rem"><summary><strong>Room activity</strong></summary>
      <ul class="files">${room.log.map((l) => `<li><span>${esc(l.text)}</span><span class="muted">${new Date(l.at).toLocaleString()}</span></li>`).join('')}</ul>
    </details>`;

  $('#copy-own').onclick = (e) => copy(location.href, e.target);
  wireCertificate(room);
  if (!busy) wireRoom(room);
}

async function copy(text, btn) {
  const label = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Copy failed';
  }
  setTimeout(() => (btn.textContent = label), 1500);
}

function renderFiles(files) {
  if (!files.length) return '';
  return `<ul class="files">${files.map((f) => `<li><span>${esc(f.name)} <span class="muted">· ${fmtBytes(f.bytes)} · ${f.kind}</span></span><code title="SHA-256 fingerprint">${esc(f.sha256.slice(0, 16))}…</code></li>`).join('')}</ul>`;
}

function renderPrompt(room) {
  const a = room.you === 'A';
  if (room.canEditPrompt) {
    return `
      <p class="muted">Pro is unlocked (demo payment ${esc(room.payment?.reference)}). Edit the prompt below. The seller sees the prompt and must press Go for this exact version.</p>
      <textarea id="prompt">${esc(room.prompt)}</textarea>
      <div class="row"><button class="btn" id="save-prompt">Save prompt</button><span id="prompt-msg" class="muted"></span></div>`;
  }
  return `
    <p class="muted">${room.plan === 'paid' ? 'Party A has customised this prompt (Pro).' : 'Free plan: the anonymous product review prompt is fixed.'} Both sides see the exact text that will run.</p>
    <textarea readonly>${esc(room.prompt)}</textarea>
    ${a && room.plan !== 'paid' ? `<div class="row"><button class="btn primary" id="upgrade">Unlock prompt editing · €${cfg?.priceEur || 50}</button><span class="muted">One-time, per product gap room</span></div>` : ''}`;
}

function renderReceipt(room) {
  const r = room.receipt;
  return `
    <div class="card stack" style="margin-top:1rem">
      <h3>Deletion receipt</h3>
      <p>Keys destroyed at ${esc(new Date(r.keysDestroyedAt).toLocaleString())}. Uploaded files deleted: ${r.ciphertextDeleted ? 'yes' : 'no'}.</p>
      <p class="muted">Your files' fingerprints (compare them with your originals). The other side uploaded ${r.otherPartyFileCount} file(s).</p>
      <ul class="files">${r.files.map((f) => `<li><span>${fmtBytes(f.bytes)}</span><code>${esc(f.sha256)}</code></li>`).join('')}</ul>
      <p class="muted">Prompt <span class="hash">${esc(r.promptSha256)}</span><br>Report <span class="hash">${esc(r.reportSha256 || 'none')}</span><br>Receipt <span class="hash">${esc(r.receiptSha256)}</span></p>
    </div>`;
}

function renderCertificate(room) {
  const payload = decodeJwt(room.certificate).payload;
  return `
    <div class="card stack" style="margin-top:1rem">
      <h3>Session certificate</h3>
      <p>The clean room signed a record of this room: the release that ran, the prompt and report fingerprints, a fingerprint of each side's files, and when the files were destroyed. Both sides get the same certificate. ${payload.cleanRoom.attestationMode === 'skr' ? 'Its signing key can only be used inside the attested clean room.' : '<strong>This server runs without hardware attestation, so the certificate is for testing only.</strong>'}</p>
      <div class="row"><button class="btn primary" id="cert-download">Download certificate</button><a class="btn ghost" href="#/verify">Check a certificate</a></div>
    </div>`;
}

function wireCertificate(room) {
  const btn = $('#cert-download');
  if (!btn) return;
  btn.onclick = () => {
    const payload = decodeJwt(room.certificate).payload;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([room.certificate], { type: 'application/jose' }));
    a.download = certificateFileName(payload);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
}

// ---------- check a certificate ----------

function renderVerify() {
  const root = $('#verify-root');
  if (!root || root.dataset.ready) return;
  root.dataset.ready = '1';
  root.innerHTML = `
    <div class="card stack">
      <p>Anyone can check a session certificate here, without an account. Your browser does the check itself: it loads the published releases from GitHub and the signing keys of Microsoft Azure Attestation, and nothing you select here is uploaded.</p>
      <label>Certificate (.jws)<input type="file" id="v-cert" accept=".jws,.txt,application/jose"></label>
      <label>Optional: your original files, to confirm they are the ones that were analysed<input type="file" id="v-files" multiple></label>
      <div class="row"><button class="btn primary" id="v-run">Check</button></div>
      <div id="v-out"></div>
    </div>`;
  $('#v-run').onclick = async () => {
    const out = $('#v-out');
    const certFile = $('#v-cert').files[0];
    if (!certFile) return (out.innerHTML = '<div class="banner error">Choose a certificate file first.</div>');
    out.innerHTML = '<p class="muted">Checking…</p>';
    try {
      const [jws, trust] = await Promise.all([certFile.text(), trustDocument()]);
      let attested = false;
      try {
        attested = decodeJwt(jws.trim()).payload?.cleanRoom?.attestationMode === 'skr';
      } catch {
        // not a JWS: verifyCertificate says so
      }
      const jwks = attested ? await maaKeys(trust.maaIssuer) : { keys: [] };
      const r = await verifyCertificate(jws, trust, jwks);
      const p = r.payload;
      let filesLine = '';
      const own = [...$('#v-files').files];
      if (p && own.length) {
        const digest = await filesDigest(await Promise.all(own.map(async (f) => sha256Hex(await f.arrayBuffer()))));
        const side = ['A', 'B'].find((k) => p.inputs?.[k]?.digest === digest);
        filesLine = side
          ? `<p><strong>Your ${own.length} file(s) match what ${side === 'A' ? 'Party A (buyer)' : 'Party B (seller)'} uploaded.</strong></p>`
          : `<p><strong>Your ${own.length} file(s) do not match either side's uploads.</strong> Select exactly the files you uploaded, all of them.</p>`;
      }
      out.innerHTML = `
        <div class="banner ${r.ok ? '' : 'error'}">${r.ok
          ? `Valid. Signed inside the attested clean room running ${r.release ? `<a href="https://github.com/steffenbuenau/kidlin-productgap/releases/tag/${esc(r.release.tag)}" target="_blank" rel="noopener">${esc(r.release.tag)}</a>` : 'a published release'}${r.signingKeySource === 'key-vault-hsm' ? ', with the key that Key Vault releases only to that release' : ''}.`
          : `Not valid: ${r.problems.map(esc).join(' ')}`}</div>
        ${p ? `<ul class="files">
          <li><span>Room</span><code>${esc(p.room)}</code></li>
          <li><span>Outcome</span><span>${esc(p.outcome)}</span></li>
          <li><span>Analysis started</span><span>${p.timeline?.analysisStarted ? new Date(p.timeline.analysisStarted).toLocaleString() : 'not started'}</span></li>
          <li><span>Files destroyed</span><span>${p.timeline?.filesDestroyed ? new Date(p.timeline.filesDestroyed).toLocaleString() : 'unknown'}</span></li>
          <li><span>Party A uploads</span><span>${p.inputs.A.files} file(s), ${fmtBytes(p.inputs.A.bytes)}</span></li>
          <li><span>Party B uploads</span><span>${p.inputs.B.files} file(s), ${fmtBytes(p.inputs.B.bytes)}</span></li>
          <li><span>Prompt</span><code>${esc(p.promptSha256)}</code></li>
          <li><span>Report</span><code>${esc(p.reportSha256 || 'none')}</code></li>
        </ul>` : ''}
        ${filesLine}`;
    } catch (e) {
      out.innerHTML = `<div class="banner error">Could not complete the check: ${esc(e.message)}</div>`;
    }
  };
}

function renderReport(room) {
  const r = room.report;
  return `
    <h2>Product gap analysis</h2>
    <p class="muted">Generated ${esc(new Date(r.createdAt).toLocaleString())} · ${r.mode === 'demo' ? 'demo mode' : `model ${esc(r.model)}`} · <a href="#" id="dl-report">Download as Markdown</a></p>
    <article class="report">${markdown(r.markdown)}</article>`;
}

function wireRoom(room) {
  const drop = $('#drop');
  const input = $('#file');
  drop.onclick = () => input.click();
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); upload(e.dataTransfer.files); };
  input.onchange = () => upload(input.files);

  $('#submit')?.addEventListener('click', async () => {
    $('#submit-msg').textContent = 'Sending…';
    try {
      const r = await api(`/api/rooms/${current.id}/submit`, { method: 'POST', token: current.token });
      inviteLink = r.inviteLink;
      if (r.delivered) $('#submit-msg').textContent = 'Invitation sent.';
      loadRoom();
    } catch (err) {
      $('#submit-msg').textContent = err.message;
    }
  });

  $('#copy-invite')?.addEventListener('click', (e) => copy(inviteLink, e.target));
  $('#upgrade')?.addEventListener('click', openCheckout);

  $('#save-prompt')?.addEventListener('click', async () => {
    try {
      await api(`/api/rooms/${current.id}/prompt`, { method: 'PUT', token: current.token, body: { prompt: $('#prompt').value } });
      $('#prompt-msg').textContent = 'Saved. Both sides need to press Go again.';
      setTimeout(loadRoom, 900);
    } catch (err) {
      $('#prompt-msg').textContent = err.message;
    }
  });

  $('#go')?.addEventListener('click', async () => {
    try {
      const r = await api(`/api/rooms/${current.id}/go`, { method: 'POST', token: current.token, body: { promptHash: room.promptHash } });
      renderRoom(r);
      clearTimeout(pollTimer);
      pollTimer = setTimeout(loadRoom, 1500);
    } catch (err) {
      $('#go-msg').textContent = err.message;
    }
  });

  async function upload(files) {
    if (!files?.length) return;
    const att = cleanRoomState();
    let form;
    const extraHeaders = {};
    try {
      if (!DEMO && att?.mode === 'skr') {
        if (!att.ok) throw new Error('Uploads are blocked: the clean room could not be verified. See the check above.');
        $('#upload-msg').textContent = `Sealing ${files.length} file(s) in your browser to the attested clean room…`;
        form = await sealFiles(files, current.id, room.you);
        extraHeaders['x-kidlin-sealed'] = 'v1';
      } else {
        form = new FormData();
        for (const f of files) form.append('files', f);
      }
      $('#upload-msg').textContent = `Uploading ${files.length} file(s)…`;
      await api(`/api/rooms/${current.id}/files`, { method: 'POST', token: current.token, form, extraHeaders });
      loadRoom();
    } catch (err) {
      $('#upload-msg').textContent = err.message;
    }
  }
}

document.addEventListener('click', (e) => {
  if (e.target.id !== 'dl-report') return;
  e.preventDefault();
  api(`/api/rooms/${current.id}`, { token: current.token }).then((room) => {
    const blob = new Blob([room.report.markdown], { type: 'text/markdown' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'product-gap-analysis.md' });
    a.click();
    URL.revokeObjectURL(a.href);
  });
});

// ---------- dummy checkout ----------

function openCheckout() {
  const modal = $('#modal');
  modal.hidden = false;
  modal.innerHTML = `
    <div class="dialog stack" role="dialog" aria-modal="true" aria-labelledby="co-title">
      <h3 id="co-title">Unlock Pro for this product gap room</h3>
      <p><strong>€${cfg.priceEur}.00</strong> · one-time · payee ${esc(cfg.company.name)}</p>
      <div class="banner warn">Demo checkout. No payment details are collected and no money is charged.</div>
      <div class="row"><button class="btn primary" id="co-pay">Pay €${cfg.priceEur} (demo)</button><button class="btn ghost" id="co-cancel">Cancel</button></div>
      <p id="co-msg" class="muted"></p>
    </div>`;
  $('#co-cancel').onclick = () => (modal.hidden = true);
  $('#co-pay').onclick = async () => {
    $('#co-msg').textContent = 'Processing…';
    try {
      await api(`/api/rooms/${current.id}/checkout`, { method: 'POST', token: current.token });
      modal.hidden = true;
      loadRoom();
    } catch (err) {
      $('#co-msg').textContent = err.message;
    }
  };
}

// ---------- minimal, escaping Markdown renderer for the report ----------

function inline(s) {
  return esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
}

function markdown(src) {
  const lines = src.replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) { i++; continue; }
    let m;
    if ((m = line.match(/^(#{1,4})\s+(.*)/))) {
      const level = Math.min(m[1].length + 1, 4);
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
      i++;
    } else if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    } else if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ''));
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${tag}>`);
    } else if (/^>\s?/.test(line)) {
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${inline(q.join(' '))}</blockquote>`);
    } else {
      const p = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*\||\s*([-*]|\d+\.)\s|>)/.test(lines[i])) p.push(lines[i++]);
      out.push(`<p>${inline(p.join(' '))}</p>`);
    }
  }
  return out.join('\n');
}

// ---------- imprint and boot ----------

function renderImprint(c) {
  $('#imprint').innerHTML = `
    <dl>
      <dt>Operator</dt><dd>${esc(c.name)}</dd>
      <dt>Address</dt><dd>${esc(c.street)}<br>${esc(c.careOf)}<br>${esc(c.city)}<br>${esc(c.country)}</dd>
      <dt>Commercial register</dt><dd>${esc(c.register)}</dd>
      <dt>Managing directors</dt><dd>${c.managingDirectors.map(esc).join(', ')}</dd>
      <dt>Contact</dt><dd><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></dd>
      <dt>VAT ID</dt><dd>${esc(c.vatId)}</dd>
    </dl>`;
  $('#footer-company').textContent = c.name;
}

async function boot() {
  try {
    const res = await fetch('/api/config');
    if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) throw new Error('no backend');
    cfg = await res.json();
  } catch {
    DEMO = true;
    cfg = await demoApi('/api/config');
    document.body.insertAdjacentHTML('afterbegin', '<div class="demo-bar">Live demo: everything runs in your browser and no files leave your device. Open the seller\'s link in this same browser. The analysis here is a keyword comparison, not the AI model.</div>');
  }
  try {
    renderImprint(cfg.company);
    for (const id of ['#repo-link', '#footer-repo']) $(id).href = cfg.githubUrl;
  } catch {
    $('#imprint').textContent = 'Could not load company details.';
  }
  window.addEventListener('hashchange', route);
  route();
  if (!DEMO) {
    await checkCleanRoom();
    const slot = $('#attestation-status');
    if (slot) slot.innerHTML = attestationHtml();
    if (current) loadRoom();
  }
}

boot();
