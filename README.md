# AI ticket triage with n8n and Claude

[![test](https://github.com/gguirocha/n8n-ai-ticket-triage/actions/workflows/test.yml/badge.svg)](https://github.com/gguirocha/n8n-ai-ticket-triage/actions/workflows/test.yml)
![license](https://img.shields.io/badge/license-MIT-blue)

An n8n workflow that classifies new help desk tickets with an LLM (Claude): **category, priority, one-line
summary and suggested team**. Confident answers update the ticket automatically; anything uncertain, critical or
suspicious goes to a person.

The point is not "call an LLM from n8n". It is doing it in a way you can leave running in production:
**untrusted input is contained, the output is constrained and validated, failures have a path, and the logic is
tested outside n8n.**

## Flow

```mermaid
flowchart LR
  W[Webhook<br/>header auth] --> C[Config] --> S[Sanitize ticket]
  S --> V{Valid?}
  V -->|no| R400[Respond 400]
  V -->|yes| L[Classify ticket<br/>LLM chain + Claude]
  P[Structured output<br/>JSON schema] -.-> L
  L -->|ok| G[Apply guardrails]
  L -->|error after retry| F[Model failed:<br/>send to human]
  G --> H{Needs a human?}
  F --> H
  H -->|yes| N[Notify team<br/>chat webhook]
  H -->|no| U[Update helpdesk ticket<br/>PATCH]
  N --> R[Respond]
  U --> R
```

## Guardrails

| Risk | What the workflow does |
|---|---|
| Prompt injection in the ticket text ("ignore previous instructions…") | Text is wrapped in `<ticket>` tags (a ticket cannot close them: tags are stripped on input) and the system prompt says it is data only; the model can only answer inside a JSON schema with enum values; a deterministic check for typical injection phrasing **forces human review**, so the model cannot be talked into auto-updating. See [`examples/ticket-injection.json`](examples/ticket-injection.json). |
| Injected text reaching people | Links and `@everyone/@here/@channel` mentions are removed from model text before it goes to the chat channel or the ticket. |
| Hallucinated or malformed output | Structured output parser + a second validation in code (`applyGuardrails`): unknown category/priority, empty summary or non-numeric confidence send the ticket to a person. |
| Wrong automatic decision on something important | `critical` priority and confidence below 0.7 are always reviewed by a person. |
| Model or API outage | 2 tries 3 s apart, then the error output routes the ticket to a person instead of dropping it (provider error text is not forwarded). |
| Help desk or chat API outage | 3 tries 2 s apart; if it still fails the workflow continues and the response says `"delivered": false`, so the caller knows to retry. |
| Cost and abuse | Webhook expects a header token (attach the credential after import and confirm an unauthenticated POST gets 403); title capped at 200 chars and description at 4,000; ids validated; temperature 0 and max 400 output tokens; a small, fast model (`claude-haiku-5-5`). |
| Leaking data | No credentials in the JSON (you attach your own after import), successful executions are not stored (`saveDataSuccessExecution: none`). |

## Tested outside n8n

The logic in the Code nodes lives in [`src/triage-rules.js`](src/triage-rules.js) and is copied into the workflow
by [`scripts/build.mjs`](scripts/build.mjs). The tests:

- unit-test `sanitizeTicket` and `applyGuardrails`;
- run each Code node's **embedded** code the way n8n does (`$json`, `$('Node')`);
- check every connection points to a real node;
- fail if the committed workflow JSON drifts from the source (`npm run build`);
- fail if the workflow contains credentials, tokens or non-example URLs.

```bash
npm test
```

## Setup

1. In n8n: **Workflows → Import from file** → [`workflow/ai-ticket-triage.json`](workflow/ai-ticket-triage.json).
2. Credentials:
   - **New ticket (webhook)** → Header Auth (e.g. `X-Triage-Token: <long random value>`).
   - **Claude** → Anthropic API credential.
   - **Update helpdesk ticket** → Header Auth with your help desk API token.
3. **Config** node: set `helpdesk_api_url` and `notify_webhook_url` (Slack, Discord, Teams or Google Chat incoming
   webhook). Use https endpoints you control.
4. Adjust the `PATCH` body in **Update helpdesk ticket** to your help desk API (GLPI, Zendesk, Freshdesk, Jira
   Service Management…).
5. Activate and send a test:

```bash
curl -X POST "https://<your-n8n>/webhook/ticket-triage" \
  -H "Content-Type: application/json" -H "X-Triage-Token: <token>" \
  --data @examples/ticket-access.json
```

Expected response:

```json
{ "ticket_id": "TCK-1042", "routed_to": "auto", "delivered": true, "category": "access", "priority": "high" }
```

## Adapting

- Categories and priorities: change `CATEGORIES` / `PRIORITIES` in `src/triage-rules.js` and the enums in
  `scripts/build.mjs`, then `npm run build`.
- Confidence threshold: `MIN_CONFIDENCE` (default 0.7). Start strict and lower it as you measure agreement
  between the model and your team.
- Model: `MODEL_ID` in `scripts/build.mjs`.

Validated against n8n 2.50.8: the workflow imports cleanly (`n8n import:workflow`) and every node type, version and parameter exists in that release. A live end-to-end run needs your own credentials and endpoints.

## License

MIT
