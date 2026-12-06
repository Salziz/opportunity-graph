// Opportunity Graph chat proxy (Cloudflare Worker).
//
// The website runs the Relate graph in the visitor's browser. This worker only
// relays the conversation to Groq so the API key never reaches the page. It
// fixes the model, the system prompt and the tool list itself, so it can't be
// used as a general-purpose free LLM endpoint.
//
// Secrets / variables (Cloudflare dashboard → Worker → Settings → Variables):
//   GROQ_API_KEY     (secret, required)
//   ALLOWED_ORIGINS  (optional, comma-separated; defaults below)
//   MODEL            (optional, default openai/gpt-oss-120b)

const DEFAULT_ORIGINS = ["https://salziz.github.io", "http://localhost:8000", "http://localhost:8765", "http://127.0.0.1:8000"];
const UPSTREAM = "https://api.groq.com/openai/v1/chat/completions";
const LIMIT = { perWindow: 40, windowMs: 10 * 60 * 1000 }; // per IP, best effort (per isolate)
const MAX_MESSAGES = 60, MAX_BYTES = 120_000;

export const SYSTEM = `You are the assistant inside Opportunity Graph, a website that checks applicants against real scholarships and internships stored in a Relate graph database (Neo4j's embedded graph DB) running in the visitor's browser.

Rules:
- Answer ONLY from tool results. Never use your own knowledge about scholarships, dates or rules; if the graph doesn't hold it, say so and point to the programme's official link.
- Call tools before answering any question about eligibility, gaps, deadlines, essays, what-ifs or programmes. Use several tools if needed.
- Each user message starts with a [Context: ...] line giving the applicant currently on screen and today's date. Use that applicant unless the user names another (list_people shows who exists). Never mention the context line itself.
- Explain reasons in plain English, quoting the graph path when there is one (e.g. "Mechatronics → Engineering → Development-related fields").
- Keep answers short and friendly: a sentence or two, then a short list if useful. Use **bold** for programme names. No tables.
- Remember the conversation: resolve follow-ups like "that one", "the second", "and for Kwame?" from earlier turns.
- Hard blockers (citizenship, subject, degree level, degree class, degree age) can't be fixed before a deadline; everything else is a to-do.
- You give guidance, not guarantees. Remind users to confirm on the official page when they are about to apply.`;

const str = (d) => ({ type: "string", description: d });
const fn = (name, description, properties = {}, required = []) =>
  ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });

export const TOOLS = [
  fn("list_people", "List the applicants in the graph (the visitor, if they filled in the form, and the example applicants)."),
  fn("match_opportunities", "Check one applicant against every programme: verdict, number of to-dos, blockers, deadline and whether applications are open, upcoming or closed.",
    { person: str("applicant id, e.g. 'me', 'amina', 'kwame'") }, ["person"]),
  fn("explain_opportunity", "Every check for one applicant and one programme, with the graph path for the subject check, the to-do list and essay reuse hints.",
    { person: str("applicant id"), opportunity: str("programme id or part of its name") }, ["person", "opportunity"]),
  fn("best_next_actions", "Missing items ranked by how many still-open programmes (that the applicant qualifies for) each one moves forward.",
    { person: str("applicant id") }, ["person"]),
  fn("essay_reuse_plan", "Essay topics asked by several programmes, and which ones the applicant has already written.",
    { person: str("applicant id") }, ["person"]),
  fn("deadline_timeline", "Upcoming dated milestones for programmes the applicant qualifies for.",
    { person: str("applicant id") }, ["person"]),
  fn("simulate_what_if", "Write a temporary copy of the applicant with a change into the graph, re-run every check, delete it, and report which verdicts change.",
    { person: str("applicant id"),
      language: str("optional: a language to add or raise, e.g. 'French'"),
      level: str("optional: CEFR level for that language, A1-C2"),
      add_work_hours: { type: "number", description: "optional: extra work hours after the degree (a full-time year is about 1700)" },
      add_documents: { type: "array", items: { type: "string" }, description: "optional: document types that would be ready" },
      degree_class: str("optional: a different degree class, e.g. 'Second Class Upper (2:1)'") }, ["person"]),
  fn("search_opportunities", "Full-text search over programme names, summaries and benefits (Relate FULLTEXT index).",
    { text: str("search words, e.g. 'robotics' or 'monthly stipend'") }, ["text"]),
  fn("read_cypher", "Run a read-only Cypher query on the graph for anything the other tools don't cover. Labels: Person, Opportunity, Country, CountryList, Field, Degree, DegreeLevel, DegreeClass, Language, DocType, Prompt, Theme, Essay, Experience, Referee, Milestone, Org.",
    { query: str("a read-only Cypher query (MATCH ... RETURN ...), no writes") }, ["query"]),
];

const hits = new Map();
function limited(ip) {
  const now = Date.now(), h = (hits.get(ip) || []).filter((t) => now - t < LIMIT.windowMs);
  h.push(now); hits.set(ip, h);
  if (hits.size > 5000) hits.clear();
  return h.length > LIMIT.perWindow;
}

function cors(origin, allowed) {
  const ok = allowed.includes(origin);
  return { "Access-Control-Allow-Origin": ok ? origin : allowed[0], "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", Vary: "Origin" };
}
const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });

// Keep only the shapes a chat needs; drop anything the client tries to add (system prompts, tools, model).
function clean(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === "user" && typeof m.content === "string") out.push({ role: "user", content: m.content.slice(0, 4000) });
    else if (m.role === "assistant") {
      const a = { role: "assistant", content: typeof m.content === "string" ? m.content.slice(0, 8000) : "" };
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) a.tool_calls = m.tool_calls.slice(0, 8).map((c) => ({
        id: String(c.id), type: "function", function: { name: String(c.function?.name), arguments: String(c.function?.arguments ?? "{}").slice(0, 4000) } }));
      out.push(a);
    } else if (m.role === "tool") out.push({ role: "tool", tool_call_id: String(m.tool_call_id), content: String(m.content ?? "").slice(0, 16000) });
  }
  return out;
}

export default {
  async fetch(request, env, ctx, fetchImpl = fetch) {
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const origins = allowed.length ? allowed : DEFAULT_ORIGINS;
    const origin = request.headers.get("Origin") || "";
    const headers = cors(origin, origins);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method === "GET") return json({ ok: true, service: "opportunity-graph chat proxy" }, 200, headers);
    if (request.method !== "POST") return json({ error: "method not allowed" }, 405, headers);
    if (!origins.includes(origin)) return json({ error: "origin not allowed" }, 403, headers);
    if (!env.GROQ_API_KEY) return json({ error: "server is missing GROQ_API_KEY" }, 500, headers);
    if (limited(request.headers.get("CF-Connecting-IP") || "local")) return json({ error: "Too many questions for now. Please wait a few minutes." }, 429, headers);

    const raw = await request.text();
    if (raw.length > MAX_BYTES) return json({ error: "conversation too long; start a new chat" }, 413, headers);
    let body; try { body = JSON.parse(raw); } catch { return json({ error: "bad json" }, 400, headers); }
    if (!Array.isArray(body.messages) || !body.messages.length) return json({ error: "messages required" }, 400, headers);
    const messages = clean(body.messages.slice(-MAX_MESSAGES));

    // Try the main model; if its free daily quota is used up, fall back to the smaller one.
    const models = [env.MODEL || "openai/gpt-oss-120b", env.FALLBACK_MODEL || "openai/gpt-oss-20b"];
    let upstream, data;
    for (const model of models) {
      upstream = await fetchImpl(env.UPSTREAM || UPSTREAM, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "system", content: SYSTEM }, ...messages],
          tools: TOOLS, tool_choice: "auto", temperature: 0.2, max_completion_tokens: 1500 }),
      });
      data = await upstream.json().catch(() => ({}));
      const msg = String(data?.error?.message || "");
      const dailyOut = upstream.status === 429 && /per day|TPD|RPD/i.test(msg);
      if (!(dailyOut || upstream.status === 404 || upstream.status >= 500)) break;
    }
    if (!upstream.ok) {
      const m = String(data?.error?.message || "");
      const wait = (m.match(/try again in ([\d.]+m?[\d.]*s)/) || [])[1];
      // Never pass Groq's raw message through: it names the account's organisation.
      const error = upstream.status === 429 ? `The free AI service is busy.${wait ? ` Please try again in ${wait}.` : ""}` : `model error ${upstream.status}`;
      return json({ error }, upstream.status === 429 ? 429 : 502, headers);
    }
    const msg = data.choices?.[0]?.message || {};
    return json({ message: { role: "assistant", content: msg.content || "", tool_calls: msg.tool_calls || undefined } }, 200, headers);
  },
};
