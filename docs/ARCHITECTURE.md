# Architecture

Kidlin ProductGap is a clean room for M&A product gap analysis. Two parties upload product material, a fixed or agreed prompt runs, and only the report leaves.

## This iteration (v0.1)

```
Party A browser ──docs──┐                     ┌──> report (anonymised) ──> both parties
                        ├─> Node.js server ───┤
Party B browser ─docs+video┘  AES-256-GCM at rest,   └──> deletion receipt ──> both parties
                              key in memory only
```

- **Rooms** live in memory. Each room has a random 256-bit key that is never written to disk.
- **Uploads** are encrypted with AES-256-GCM (room key, random IV, room and file id as AAD) before they touch disk.
- **Access** is by capability links: each party has its own 192-bit token in the URL fragment, so it does not reach server logs. A party sees the other side's file count and total size only.
- **Prompt** is fingerprinted with SHA-256. Free rooms use the fixed anonymous review prompt (`lib/prompts.js`). Pro rooms let Party A edit it; any edit resets both sides' Go, and Go carries the prompt hash the party saw.
- **Analysis** (`lib/analysis.js`) runs in two stages. Stage 1 extracts a feature catalog for each party in a separate model call. Stage 2 compares only the two catalogs with the room prompt. Raw documents of the two sides never share a model context, which limits prompt injection between parties.
- **Output gate** replaces party names and emails with "Product A" / "Product B" and strips email addresses.
- **Deletion**: after the report (or on failure, or after 24 hours), ciphertext is deleted and the key is zeroised. Both parties get a receipt with their file fingerprints and the prompt and report hashes.
- **Model** is any OpenAI-compatible endpoint (`LLM_BASE_URL`). Without one, a keyword-based demo report is produced so the flow can be tested end to end.
- **Payment** is a dummy checkout: it records a demo receipt and unlocks prompt editing. No payment data is collected.

## Target architecture

The full plan is in the project's architecture document. In short:

1. Run the server and model in a **confidential VM with a confidential GPU** (AMD SEV-SNP or Intel TDX plus NVIDIA confidential computing) in an EU region, one VM per room.
2. **Remote attestation**: the browser (or an open-source CLI) verifies the hardware report and the image measurement before uploading.
3. **Client-side encryption**: the browser encrypts files with a fresh data key and wraps it to a session key bound into the attestation, so the operator only handles ciphertext.
4. **Reproducible builds** and a public transparency log of every image hash and session certificate.
5. **Redline approval**: each party approves the report lines about its own product before release.
6. Self-hosted **open-weights models** (speech to text, OCR, a vision-capable LLM) inside the enclave.

## Known limits of v0.1

- The operator could in principle read memory of the server process; protection depends on running this code as published until step 1 is live.
- Video is only analysed when a transcription model is configured; keyframe and screen-text analysis are not yet implemented.
- Rooms are lost on restart (by design: keys are memory-only).
