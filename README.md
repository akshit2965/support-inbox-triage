# Relay — Local AI Support Inbox

Support-message classification, help-center retrieval, LLM reply drafting, and human review. The app now defaults to **Ollama + llama3.2:latest** running locally on your Mac. No paid API key is needed.

## Run with real AI

Requires Node.js 22+ and a running Ollama installation with `llama3.2:latest` downloaded.

1. Open the Ollama Mac app (or run `ollama serve` if you run it from the terminal).
2. In this project folder, start the app:

   ```sh
   npm start
   ```

3. Open http://127.0.0.1:3000 in your browser. Click **New conversation**, enter a subject and message, and wait for the local model to draft a reply. The first request can take longer while the model loads.
4. Review the category, priority, knowledge sources, and editable reply. Save the draft or approve it. Approval records a review decision; it does not send email.

The initial six conversations are sample fixtures. Only newly submitted conversations run real inference. Tickets and reviews currently live in server memory and reset when the server restarts. The displayed dashboard usage/resolution statistics are sample figures.

Optional settings: copy `.env.example` to `.env`. The server loads `.env` at startup; existing shell environment variables take precedence. `OLLAMA_MODEL` selects an installed model and `OLLAMA_BASE_URL` selects the local service. No model is downloaded automatically.

## Add n8n orchestration

You can try the complete AI flow before installing or configuring n8n. When ready:

1. Import `n8n/support-triage-workflow.json` into a local n8n instance.
2. Open **Configure Ollama**. The default model is `llama3.2:latest`. For native n8n on your Mac, leave the URL as `http://127.0.0.1:11434`. For n8n in Docker Desktop on Mac, use `http://host.docker.internal:11434` if your container can reach the host service. Do not expose Ollama publicly to make this work.
3. Execute a test request using n8n's test webhook, then publish/activate the workflow. Set `N8N_WEBHOOK_URL` in `.env` to its production URL (usually `http://localhost:5678/webhook/support-triage`). Restart the app.
4. New conversations will follow **app → n8n webhook → retrieve articles → Ollama → validate JSON → app → human approval**.

The workflow uses an HTTP Request node against Ollama's `/api/chat`. It includes a JSON output schema, waits for a non-streamed response, and filters source IDs against retrieved articles. It contains no API keys. A failed Ollama or n8n request returns an error rather than silently substituting demo rules.

Changes to the knowledge base, retrieval function, prompt, or schema can be included in the exported workflow by running `npm run workflow:build`, then reimporting the workflow.

## Open the HTML directly

Double-click `public/index.html` for a browser-only demo with sample data and keyword rules. Real Ollama inference and n8n orchestration require the Node server. Browser-only edits reset when the page reloads.

## Local checks

```sh
npm run check:ollama
```

This uses a temporary server and your local Ollama model with fictional input. It checks retrieval/source filtering, real inference, ticket creation and approval, and malformed requests. It does not send email or call a paid API. The temporary server shuts down after the check.

## Code map

- `server.mjs` — loopback-only HTTP server, input validation, in-memory ticket storage, and n8n routing
- `triage.mjs` — lexical article retrieval, Ollama request, JSON schema, and response validation
- `public/` — inbox UI and browser-only demo data
- `data/knowledge-base.json` — five fictional help-center articles
- `n8n/support-triage-workflow.json` — importable local Ollama workflow
- `n8n/build-workflow.mjs` — builds that workflow from the shared triage code
- `scripts/check-ollama.mjs` — real local integration check

## Practical limits

Retrieval is lexical, not embeddings or vector search. Confidence is a model estimate, not a calibrated accuracy score. Sample help-center links use the fictional `acme.test` domain. Small local models can misunderstand requests or draft unsupported claims, so every reply requires human review. The app is intended for local portfolio development; authentication, persistent storage, evaluation datasets, and email delivery remain future work.

Ollama API reference: https://docs.ollama.com/api/chat
Structured output reference: https://docs.ollama.com/capabilities/structured-outputs
