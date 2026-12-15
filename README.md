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

The €50 checkout in this version is a **dummy**: it unlocks Pro and records a demo receipt, but collects no payment data and charges nothing.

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

- **Model**: set `LLM_BASE_URL`, `LLM_MODEL` (and optionally `LLM_API_KEY`, `TRANSCRIBE_MODEL`) to any OpenAI-compatible endpoint, ideally a self-hosted open-weights model. Without it, the app runs in demo mode with a keyword comparison so the whole flow can be tried.
- **Email**: set `SMTP_HOST` and friends to send invitations. Without it, Party A is shown the invite link to forward.
- **Links**: set `PUBLIC_BASE_URL` when deploying, so invitation links point at your domain.

Static demo: `public/` works without the backend. When no API answers, the page switches to a browser-only demo (rooms in localStorage, nothing uploaded). The GitHub Pages workflow in `.github/workflows/pages.yml` publishes it on every push to `main`.

Docker:

```bash
docker build -t kidlin-productgap .
docker run -p 3000:3000 --env-file .env kidlin-productgap
```

## Project layout

```
server.js            Express API and static hosting
lib/store.js         Rooms, encryption at rest, deletion receipts
lib/analysis.js      Two-stage analysis and output gate
lib/prompts.js       Fixed anonymous review prompt and extraction prompt
lib/extract.js       PDF, DOCX and text extraction; optional transcription
lib/mailer.js        Invitation email
public/              One-page front end (Overview, Deal room, Privacy, Imprint)
public/demo.js       Browser-only version of the API for the static live demo
public/shared/       Prompts, company details and report helpers used by both
test/                End-to-end tests with a stub model server
docs/                Architecture notes
```

## Operator

Kidlin Strategy GmbH, Leipziger Platz 15, 10117 Berlin. Amtsgericht Berlin (Charlottenburg), HRB 271921. VAT ID DE453172953. Contact: a.schroeder@kidlin.com.

## License

Apache License 2.0, see [LICENSE](LICENSE).
