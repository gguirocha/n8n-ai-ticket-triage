// Pure rules used by the n8n workflow's Code nodes. Single source of truth:
// scripts/build.mjs copies these functions into workflow/ai-ticket-triage.json, and the tests check they are in sync.
// No imports and no n8n globals here, so the same code runs in Node tests and inside n8n.

const CATEGORIES = ["access", "hardware", "software", "network", "erp", "data_request", "other"];
const PRIORITIES = ["low", "medium", "high", "critical"];
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 4000;
const MIN_CONFIDENCE = 0.7;

// Normalizes the incoming webhook body. Ticket text is untrusted: trim it, cap its size (cost and prompt-injection
// surface), drop control characters, and refuse requests without an id or any text.
function sanitizeTicket(body) {
  const clean = (v, max) =>
    String(v ?? "")
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
      // The prompt wraps the ticket in <ticket> tags; a ticket must not be able to close them early.
      .replace(/<\s*\/?\s*ticket\b[^>]*>/gi, "")
      .replace(/\s+\n/g, "\n")
      .trim()
      .slice(0, max);
  const id = String(body?.id ?? "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return { ok: false, error: "invalid or missing ticket id" };
  }
  const title = clean(body?.title, MAX_TITLE);
  const description = clean(body?.description, MAX_DESCRIPTION);
  if (!title && !description) {
    return { ok: false, error: "ticket has no title or description" };
  }
  return {
    ok: true,
    ticket: { id, title, description, requester: clean(body?.requester, 120) },
    suspicious: INJECTION_HINTS.test(`${title}\n${description}`),
  };
}

// Phrases typical of prompt injection. A match does not block the ticket; it forces human review, because the
// model deciding "needs_human: false" is exactly what a successful injection would ask for.
const INJECTION_HINTS =
  /\b(ignore|disregard|forget)\b.{0,40}\b(previous|above|prior|all)\b.{0,20}\b(instructions?|prompts?|rules?)\b|\bsystem prompt\b|\byou are now\b|\bnew instructions?\b/i;

// Model text goes to a chat channel and to the ticket: drop mentions and links so injected text cannot ping
// everyone or smuggle a phishing link through a trusted bot.
function safeText(s, max) {
  return String(s ?? "")
    .replace(/https?:\/\/\S+/gi, "[link removed]")
    .replace(/@(everyone|here|channel)\b/gi, "")
    .replace(/<[@!#][^>]*>/g, "")
    .slice(0, max);
}

// The model's answer is a suggestion, not a decision. Anything outside the allowed values, low confidence, a
// critical priority or an explicit "needs human" sends the ticket to a person instead of updating it automatically.
function applyGuardrails(ticketId, llm, suspicious = false) {
  const reasons = [];
  const out = {
    ticket_id: ticketId,
    category: "other",
    priority: "medium",
    summary: "",
    suggested_team: "",
    confidence: 0,
    needs_human: false,
    reasons,
  };
  if (!llm || typeof llm !== "object") {
    reasons.push("model returned no structured output");
    out.needs_human = true;
    return out;
  }
  if (CATEGORIES.includes(llm.category)) out.category = llm.category;
  else reasons.push(`unknown category: ${safeText(llm.category, 40)}`);
  if (PRIORITIES.includes(llm.priority)) out.priority = llm.priority;
  else reasons.push(`unknown priority: ${safeText(llm.priority, 40)}`);
  out.summary = safeText(llm.summary, 300);
  out.suggested_team = safeText(llm.suggested_team, 60);
  const c = Number(llm.confidence);
  out.confidence = Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0;
  if (out.confidence < MIN_CONFIDENCE) reasons.push(`low confidence (${out.confidence})`);
  if (out.priority === "critical") reasons.push("critical priority always reviewed by a person");
  if (llm.needs_human === true) reasons.push("model asked for human review");
  if (suspicious) reasons.push("ticket text looks like a prompt-injection attempt");
  if (!out.summary) reasons.push("empty summary");
  out.needs_human = reasons.length > 0;
  return out;
}

if (typeof module !== "undefined") {
  module.exports = { sanitizeTicket, applyGuardrails, CATEGORIES, PRIORITIES, MIN_CONFIDENCE };
}
