# Kidlin ProductGap

**Product gap analysis for M&A, without either side showing its cards.**

Every software acquisition needs a product feature comparison: where do the buyer's and the target's products overlap, where do they complement each other, and what would the combined roadmap look like? In practice that analysis stalls. The target won't hand screen recordings, architecture charts and roadmaps to a potential acquirer, and the buyer won't reveal its own product plans. Weeks go by in NDAs, data-room requests and half-filled spreadsheets.

Kidlin ProductGap is a neutral clean room for M&A practitioners. Both sides upload their product material, an anonymous product review prompt runs, and only the report comes out. Neither side sees the other's files, and all uploads are destroyed after the analysis. A comparison that used to take weeks of back and forth can be done in an afternoon.

**Live demo:** https://steffenbuenau.github.io/kidlin-productgap/ (runs entirely in your browser; open Party B's invite link in the same browser).

## How it works

1. **Party A opens a deal room** and uploads product documents: terms of service, product sheets, architecture charts, API docs, Q&A notes.
2. **Party B receives an email** with a private link and uploads its documents and product videos.
3. **Both sides press Go.** Go is tied to the prompt's SHA-256 fingerprint, so each side approves the exact instructions that will run.
4. **The report is shared with both sides.** Uploads are deleted, the room key is destroyed, and both parties get a deletion receipt.

| Plan | Price | What you get |
| --- | --- | --- |
| Free | €0 | Fixed anonymous product review prompt |
| Pro | €50 per deal room | Edit the prompt to match your own capability map; both sides approve the edited version |

The €50 button is a price test: clicking it explains that prompt editing is free in this version and unlocks it. Nothing is charged and no payment data is collected.

## Privacy

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). In this first iteration files are encrypted at rest under a per-room key held only in memory, each side's material is read in its own model context, the report is anonymised, and everything is deleted after the run. The next step is running the clean room inside a confidential VM with a confidential GPU and remote attestation, so that the protection can be verified rather than trusted.

**This is a prototype.** Until the confidential computing deployment is live, use demo tenants and non-production data.

## Run it

Requires Node.js 20 or later.

```bash
npm install
npm start            # http://localhost:3000
npm test             # end-to-end flow tests
```

Configuration is via environment variables, see [.env.example](.env.example):

- **Model**: set `LLM_BASE_URL` and `LLM_MODEL` to an OpenAI-compatible endpoint. The production choice is Privatemode confidential inference through its local proxy (see below). Without a model, the app runs in demo mode with a keyword comparison so the whole flow can be tried.
- **Recordings**: with `ffmpeg` installed, a screen recording is split into its audio track (sent to `TRANSCRIBE_MODEL`) and keyframes every `FRAME_EVERY_SEC` seconds (described by `VISION_MODEL`). Decrypted media exists only in a private temp folder while ffmpeg runs, and is overwritten and removed afterwards.
- **Email**: set `SMTP_HOST` and friends to send invitations. Without it, Party A is shown the invite link to forward.
- **Links**: set `PUBLIC_BASE_URL` when deploying, so invitation links point at your domain.

Static demo: `public/` works without the backend. When no API answers, the page switches to a browser-only demo (rooms in localStorage, nothing uploaded). The GitHub Pages workflow in `.github/workflows/pages.yml` publishes it on every push to `main`.

Docker:

```bash
docker build -t kidlin-productgap .
docker run -p 3000:3000 --env-file .env kidlin-productgap
```

## Confidential inference (Privatemode)

The model runs at [Privatemode](https://www.privatemode.ai) by Edgeless Systems, in EU data centres, inside AMD SEV-SNP confidential VMs with NVIDIA confidential-computing GPUs. The open-source Privatemode proxy runs next to the app. Before it sends anything, it checks the provider's hardware attestation against a published manifest, then encrypts every request to the attested enclave. Privatemode's operators cannot read prompts or uploads, in transit or during inference. The app itself moves into an attested Azure confidential container in the next phase, so that Kidlin cannot read them either.

```bash
docker run -p 127.0.0.1:8080:8080 -v "$PWD/keys:/secrets:ro" \
  ghcr.io/edgelesssys/privatemode/privatemode-proxy:latest --api-key @/secrets/privatemode
LLM_BASE_URL=http://localhost:8080/v1 LLM_API_KEY="$(cat keys/privatemode)" LLM_MODEL=glm-latest \
  TRANSCRIBE_MODEL=whisper-large-v3 \
  VISION_MODEL=glm-flash-latest npm start
```

The workflow [`.github/workflows/privatemode.yml`](.github/workflows/privatemode.yml) runs the full analysis on two invented products in [`samples/`](samples/) (documents plus a rendered screen recording) through the proxy on every relevant push. It uses the repository secret `PRIVATEMODE_API_KEY`, checks that no product name leaks into the report, and keeps the report, deletion receipt and the proxy's attestation log as a run artifact. Run it locally with `node scripts/privatemode-smoke.js [video]`.

## Project layout

```
server.js            Express API and static hosting
lib/store.js         Rooms, encryption at rest, deletion receipts
lib/analysis.js      Two-stage analysis and output gate
lib/prompts.js       Fixed anonymous review prompt and extraction prompt
lib/extract.js       PDF, DOCX and text extraction; recordings to text
lib/media.js         ffmpeg: audio track and keyframes of recordings
lib/llm.js           Model client (chat, transcription, keyframe descriptions)
lib/mailer.js        Invitation email
public/              One-page front end (Overview, Deal room, Privacy, Imprint)
public/demo.js       Browser-only version of the API for the static live demo
public/shared/       Prompts, company details and report helpers used by both
test/                End-to-end tests with a stub model server
samples/             Two invented products for the Privatemode test run
scripts/             Privatemode end-to-end run, sample recording renderer
docs/                Architecture notes
```

## Operator

Kidlin Strategy GmbH, Leipziger Platz 15, 10117 Berlin. Amtsgericht Berlin (Charlottenburg), HRB 271921. VAT ID DE453172953. Contact: a.schroeder@kidlin.com.

## License

Apache License 2.0, see [LICENSE](LICENSE).
