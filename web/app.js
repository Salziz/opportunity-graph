// Opportunity Graph in the browser.
// Relate (Neo4j's embedded graph database, compiled to WebAssembly) holds the graph;
// every answer on this page is a Cypher query against it. Cytoscape.js draws the "why" graph.
import init, { RelateDb } from "./vendor/relate-wasm/relate.js";
import cytoscape from "./vendor/cytoscape/cytoscape.esm.min.mjs";
import { CHAT_URL } from "./config.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const CEFR = { A1: 1, A2: 2, B1: 3, B2: 4, C1: 5, C2: 6 };
const params = new URLSearchParams(location.search);
const state = { db: null, pid: null, today: params.get("today") || new Date().toISOString().slice(0, 10),
  list: [], selected: null, filter: "all", cy: null, full: false };
const ME = "me";
const STORE_KEY = "opportunity-graph-profile-v1";

// ------------------------------------------------------------------ Relate
function q(cypher, p) {
  const env = JSON.parse(state.db.execute(cypher, p ? JSON.stringify(p) : null));
  if (env.error) throw new Error(env.error.message || JSON.stringify(env.error));
  return env.rows;
}

async function boot() {
  const slow = setTimeout(() => { $("#cta-note").textContent = "Still loading the graph engine. On a slow connection this can take up to a minute…"; }, 9000);
  await init();
  clearTimeout(slow);
  state.db = new RelateDb();
  const seed = await (await fetch("seed.cypher")).text();
  const t0 = performance.now();
  state.db.executeScript(seed);
  const ms = Math.round(performance.now() - t0);
  const n = q("MATCH (n) RETURN count(n) AS n")[0].n, r = q("MATCH ()-[r]->() RETURN count(r) AS r")[0].r;
  $("#engine-status").textContent = `Graph ready · ${n} nodes, ${r} links · built in ${ms} ms`;
  $("#engine-status").className = "engine ready";
  $("#cta-note").textContent = "Takes about 2 minutes. Nothing you type leaves your browser.";
  $("#start-me").disabled = $("#start-demo").disabled = false;

  const opps = q("MATCH (o:Opportunity)-[:STUDY_IN]->(c:Country) RETURN o.name AS name, o.kind AS kind, c.name AS country, c.code AS cc, o.deadline AS deadline ORDER BY o.deadline");
  $("#opp-count").textContent = opps.length;
  $("#preview-list").innerHTML = opps.map((o) => `<li data-cc="${esc(o.cc)}"><b>${esc(o.name)}</b>${esc(o.kind)} · ${esc(o.country)}</li>`).join("");
  fillForm();
  wire();

  const saved = localStorage.getItem(STORE_KEY);
  if (saved) { try { writeProfile(JSON.parse(saved)); } catch (e) { console.warn(e); } }
  chatInit();
  if (params.get("demo")) showResults(params.get("demo"));
  else if (params.get("view") === "form") showForm();
}

// ------------------------------------------------------------------- views
function show(id) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === id));
  window.scrollTo({ top: 0 });
}
function showForm() {
  const saved = localStorage.getItem(STORE_KEY);
  if (saved) loadIntoForm(JSON.parse(saved));
  show("view-form");
}

function wire() {
  $("#start-me").onclick = showForm;
  $("#start-demo").onclick = () => showResults("amina");
  $("#form-back").onclick = () => show("view-welcome");
  $("#home-link").onclick = (e) => { e.preventDefault(); show("view-welcome"); };
  $("#nav-about").onclick = () => $("#about").showModal();
  $("#edit-profile").onclick = showForm;
  $("#profile-form").onsubmit = (e) => {
    e.preventDefault();
    const p = readForm();
    localStorage.setItem(STORE_KEY, JSON.stringify(p));
    writeProfile(p);
    showResults(ME);
  };
  $("#person").onchange = (e) => showResults(e.target.value);
  $$(".filter .chip").forEach((b) => (b.onclick = () => {
    $$(".filter .chip").forEach((x) => x.classList.toggle("on", x === b));
    state.filter = b.dataset.f; renderCards();
  }));
  $("#g-fit").onclick = () => state.cy && state.cy.fit(undefined, 24);
  $("#g-full").onclick = () => { state.full = !state.full; $("#g-full").textContent = state.full ? "Back to the reasons" : "Whole database"; drawGraph(); };
  $$("#quick-qs .chip").forEach((b) => (b.onclick = () => (chat.on ? chatSend(b.textContent) : answer(b.dataset.q))));
  $("#ask-form").onsubmit = (e) => {
    e.preventDefault(); const t = $("#ask-input").value.trim(); if (!t) return;
    if (chat.on) { $("#ask-input").value = ""; chatSend(t); } else answer(intentOf(t), t);
  };
  $("#chat-new").onclick = chatReset;
  $("#run").onclick = runConsole;
}

// --------------------------------------------------------------- the form
function opts(rows, sel) { return rows.map((r) => `<option value="${esc(r.v)}"${r.v === sel ? " selected" : ""}>${esc(r.t)}</option>`).join(""); }

function fillForm() {
  const f = $("#profile-form");
  const countries = q("MATCH (c:Country) RETURN c.code AS v, c.name AS t ORDER BY CASE c.code WHEN 'XX' THEN 1 ELSE 0 END, t");
  f.country.innerHTML = opts(countries, "NG");
  f.level.innerHTML = opts(q("MATCH (l:DegreeLevel) RETURN l.name AS v, l.name + CASE l.name WHEN 'Bachelor' THEN ' (BSc, BEng, BA, HND top-up…)' WHEN 'Master' THEN ' (MSc, MEng, MBA…)' ELSE '' END AS t ORDER BY l.rank"), "Bachelor");
  const abstract = ["Any field", "STEM", "Development-related fields", "Oil and Gas related", "Social Sciences", "Natural Sciences", "Engineering"];
  const fields = q("MATCH (f:Field) RETURN f.name AS v, f.name AS t ORDER BY t").filter((r) => !abstract.includes(r.v));
  fields.push({ v: "Engineering", t: "Other engineering" }, { v: "Natural Sciences", t: "Other natural science" }, { v: "Social Sciences", t: "Other social science" }, { v: "Any field", t: "Something else" });
  f.field.innerHTML = opts(fields, "Mechatronics");
  f.class.innerHTML = `<option value="">Not sure / no class</option>` + opts(q("MATCH (k:DegreeClass) RETURN k.name AS v, k.name AS t ORDER BY k.rank DESC"), "Second Class Upper (2:1)");
  const levels = Object.keys(CEFR).map((k) => ({ v: k, t: k }));
  f.english.innerHTML = opts(levels, "C1");
  f.lang2.innerHTML = `<option value="">None</option>` + opts(q("MATCH (l:Language) WHERE l.name <> 'English' RETURN l.name AS v, l.name AS t ORDER BY t"), "");
  f.lang2level.innerHTML = opts(levels, "A1");
  f.year.value = 2025;
  $("#doc-checks").innerHTML = q("MATCH (d:DocType) OPTIONAL MATCH (o:Opportunity)-[:REQUIRES_DOC]->(d) RETURN d.name AS v, count(o) AS n ORDER BY n DESC, v")
    .map((d) => `<label><input type="checkbox" name="doc" value="${esc(d.v)}"> ${esc(d.v)}</label>`).join("");
  $("#essay-checks").innerHTML = q("MATCH (t:Theme) RETURN t.name AS v ORDER BY v")
    .map((t) => `<label><input type="checkbox" name="essay" value="${esc(t.v)}"> ${esc(t.v)}</label>`).join("");
}

function readForm() {
  const f = $("#profile-form");
  return {
    id: ME, name: f.name.value.trim(), country: f.country.value, level: f.level.value, year: Number(f.year.value),
    field: f.field.value, class: f.class.value, hours: Number(f.hours.value) || 0, leader: f.leader.checked,
    english: f.english.value, lang2: f.lang2.value, lang2level: f.lang2level.value,
    docs: $$("#doc-checks input:checked").map((i) => i.value),
    essays: $$("#essay-checks input:checked").map((i) => i.value),
    referees: Number(f.referees.value),
  };
}
function loadIntoForm(p) {
  const f = $("#profile-form");
  for (const k of ["name", "country", "level", "year", "field", "class", "hours", "english", "lang2", "lang2level", "referees"]) if (p[k] !== undefined) f[k].value = p[k];
  f.leader.checked = !!p.leader;
  $$("#doc-checks input").forEach((i) => (i.checked = p.docs.includes(i.value)));
  $$("#essay-checks input").forEach((i) => (i.checked = p.essays.includes(i.value)));
}

// A profile object <-> the graph. Demo profiles come from the seed; yours from the form.
function writeProfile(p) {
  const id = p.id;
  q("MATCH (p:Person {id: $id}) OPTIONAL MATCH (p)-[:HOLDS|HAS_EXPERIENCE|WROTE|CAN_ASK]->(x) DETACH DELETE x, p", { id });
  q("MATCH (c:Country {code: $country}) CREATE (:Person {id: $id, name: $name})-[:CITIZEN_OF]->(c)",
    { id, country: p.country, name: p.name ? `${p.name} (you)` : "You" });
  q(`MATCH (p:Person {id: $id}), (f:Field {name: $field}), (l:DegreeLevel {name: $level})
     CREATE (p)-[:HOLDS]->(d:Degree {id: $did, title: $level + ' in ' + $field, year: $year})-[:IN_FIELD]->(f), (d)-[:AT_LEVEL]->(l)`,
    { id, did: id + "#deg", field: p.field, level: p.level, year: p.year });
  if (p.class) q("MATCH (d:Degree {id: $did}), (k:DegreeClass {name: $cls}) CREATE (d)-[:WITH_CLASS]->(k)", { did: id + "#deg", cls: p.class });
  q("MATCH (p:Person {id: $id}), (l:Language {name: 'English'}) CREATE (p)-[:SPEAKS {level: $lv, rank: $rk}]->(l)", { id, lv: p.english, rk: CEFR[p.english] });
  if (p.lang2) q("MATCH (p:Person {id: $id}), (l:Language {name: $lang}) CREATE (p)-[:SPEAKS {level: $lv, rank: $rk}]->(l)", { id, lang: p.lang2, lv: p.lang2level, rk: CEFR[p.lang2level] });
  q("MATCH (p:Person {id: $id}) CREATE (p)-[:HAS_EXPERIENCE]->(:Experience {role: 'Work since graduating', hours: $h, after_degree: true, leadership: false})", { id, h: p.hours });
  if (p.leader) q("MATCH (p:Person {id: $id}) CREATE (p)-[:HAS_EXPERIENCE]->(:Experience {role: 'Led a team or project', hours: 0, after_degree: false, leadership: true})", { id });
  for (const d of p.docs) q("MATCH (p:Person {id: $id}), (d:DocType {name: $d}) CREATE (p)-[:HAS_DOC {status: 'ready'}]->(d)", { id, d });
  for (const t of p.essays) q("MATCH (p:Person {id: $id}), (t:Theme {name: $t}) CREATE (p)-[:WROTE]->(:Essay {id: $eid, title: 'Your essay on ' + $t})-[:COVERS]->(t)", { id, t, eid: `${id}#essay-${t}` });
  for (let i = 0; i < p.referees; i++) q("MATCH (p:Person {id: $id}) CREATE (p)-[:CAN_ASK]->(:Referee {name: $n})", { id, n: `Referee ${i + 1}` });
}

function readProfile(pid) {
  const P = { pid };
  const base = q(`MATCH (p:Person {id: $pid})-[:CITIZEN_OF]->(c) OPTIONAL MATCH (p)-[:HOLDS]->(d:Degree)-[:IN_FIELD]->(f), (d)-[:AT_LEVEL]->(l)
                  OPTIONAL MATCH (d)-[:WITH_CLASS]->(k) RETURN p.name AS name, c.code AS country, f.name AS field, l.name AS level, k.name AS cls, d.year AS year LIMIT 1`, P)[0];
  const langs = q("MATCH (:Person {id: $pid})-[s:SPEAKS]->(l) RETURN l.name AS l, s.level AS lv", P);
  const exp = q("MATCH (:Person {id: $pid})-[:HAS_EXPERIENCE]->(e) RETURN sum(CASE WHEN e.after_degree THEN e.hours ELSE 0 END) AS h, max(CASE WHEN e.leadership THEN 1 ELSE 0 END) AS lead", P)[0];
  const other = langs.find((x) => x.l !== "English");
  return {
    id: pid, name: base.name, country: base.country, level: base.level, year: base.year, field: base.field, class: base.cls || "",
    hours: exp.h || 0, leader: !!exp.lead, english: (langs.find((x) => x.l === "English") || { lv: "A1" }).lv,
    lang2: other ? other.l : "", lang2level: other ? other.lv : "A1",
    docs: q("MATCH (:Person {id: $pid})-[h:HAS_DOC {status: 'ready'}]->(d) RETURN d.name AS d", P).map((r) => r.d),
    essays: q("MATCH (:Person {id: $pid})-[:WROTE]->()-[:COVERS]->(t) RETURN DISTINCT t.name AS t", P).map((r) => r.t),
    referees: q("MATCH (:Person {id: $pid})-[:CAN_ASK]->(r) RETURN count(r) AS n", P)[0].n,
  };
}

// -------------------------------------------------------------- assessment
// Each check is one Cypher query over all programmes; results are turned into plain sentences.
function assessAll(pid) {
  const P = { pid, year: Number(state.today.slice(0, 4)) };
  const opps = q(`MATCH (o:Opportunity) OPTIONAL MATCH (o)-[:STUDY_IN]->(c:Country)
                  RETURN o.id AS id, o.name AS name, o.kind AS kind, o.deadline AS deadline, o.opens AS opens,
                  o.next_cycle AS next_cycle, o.url AS url, o.summary AS summary, o.benefits AS benefits, c.name AS country`);
  const map = new Map(opps.map((o) => [o.id, { ...o, checks: [], todo: [] }]));
  const add = (id, c) => map.get(id)?.checks.push(c);

  for (const r of q(`MATCH (p:Person {id: $pid})-[:CITIZEN_OF]->(c:Country) MATCH (o:Opportunity)-[:OPEN_TO]->(l:CountryList)
                     OPTIONAL MATCH (c)-[m:MEMBER_OF]->(l) RETURN o.id AS id, c.name AS c, l.name AS l, m IS NOT NULL AS ok`, P))
    add(r.id, r.ok ? { k: "ok", t: `${r.c} is on its list of eligible countries`, s: r.l }
                   : { k: "block", t: `${r.c} is not on its list of eligible countries`, s: r.l });

  for (const r of q(`MATCH (p:Person {id: $pid})-[:HOLDS]->(:Degree)-[:IN_FIELD]->(f:Field) MATCH (o:Opportunity)
                     OPTIONAL MATCH path = (f)-[:PART_OF|COUNTS_AS*0..6]->(:Field)<-[:ACCEPTS_FIELD]-(o)
                     WITH o, f, path ORDER BY length(path) WITH o, f, collect(path)[0] AS best
                     OPTIONAL MATCH (o)-[:ACCEPTS_FIELD]->(af)
                     RETURN o.id AS id, f.name AS f, [n IN nodes(best) WHERE n:Field | n.name] AS via, collect(af.name) AS acc`, P))
    add(r.id, r.via && r.via.length ? { k: "ok", t: r.via.length === 1 || r.via[r.via.length - 1] === "Any field" && r.via.length <= 2
        ? `Your subject (${r.f}) is accepted` : `Your subject counts: ${r.via.filter((x) => x !== "Any field").join(" → ")}${r.via.includes("Any field") ? " (any subject is accepted)" : ""}` }
      : { k: "block", t: `Your subject (${r.f}) isn't one it funds`, s: `It funds: ${r.acc.join(", ")}` });

  for (const r of q(`MATCH (o:Opportunity)-[:REQUIRES_DEGREE]->(rl) OPTIONAL MATCH (:Person {id: $pid})-[:HOLDS]->(:Degree)-[:AT_LEVEL]->(pl)
                     WITH o, rl, max(pl.rank) AS have RETURN o.id AS id, rl.name AS need, coalesce(have, 0) >= rl.rank AS ok`, P))
    add(r.id, r.ok ? { k: "ok", t: `You have the ${r.need.toLowerCase()}'s degree it asks for` } : { k: "block", t: `It needs a ${r.need.toLowerCase()}'s degree first` });

  for (const r of q(`MATCH (o:Opportunity)-[:REQUIRES_CLASS]->(rc) OPTIONAL MATCH (:Person {id: $pid})-[:HOLDS]->(:Degree)-[:WITH_CLASS]->(pc)
                     RETURN o.id AS id, rc.name AS need, pc.name AS have, coalesce(pc.rank, 0) >= rc.rank AS ok`, P))
    add(r.id, r.ok ? { k: "ok", t: `Your grade (${r.have}) meets its minimum of ${r.need}` }
                   : { k: "block", t: `It needs at least ${r.need}`, s: r.have ? `You entered ${r.have}` : "You didn't enter a grade" });

  for (const r of q(`MATCH (o:Opportunity) WHERE o.max_years_since_degree IS NOT NULL MATCH (:Person {id: $pid})-[:HOLDS]->(d:Degree)
                     WITH o, $year - max(d.year) AS age RETURN o.id AS id, o.max_years_since_degree AS mx, age, age <= o.max_years_since_degree AS ok`, P))
    add(r.id, r.ok ? { k: "ok", t: `Your degree is recent enough (${r.age} year${r.age === 1 ? "" : "s"} old, limit ${r.mx})` } : { k: "block", t: `Your degree is ${r.age} years old; the limit is ${r.mx}` });

  for (const r of q(`MATCH (o:Opportunity) WHERE o.min_work_hours > 0 OPTIONAL MATCH (:Person {id: $pid})-[:HAS_EXPERIENCE]->(e)
                     WITH o, sum(CASE WHEN e.after_degree THEN e.hours ELSE 0 END) AS have RETURN o.id AS id, o.min_work_hours AS need, have, have >= o.min_work_hours AS ok`, P)) {
    const yrs = (h) => (h / 1700).toFixed(1).replace(".0", "");
    add(r.id, r.ok ? { k: "ok", t: `You have enough work experience (${fmtN(r.have)} of ${fmtN(r.need)} hours)` }
                   : { k: "gap", t: `It needs about ${yrs(r.need)} years of work after your degree (${fmtN(r.need)} hours); you have ${fmtN(r.have)}`, todo: `Gain ${fmtN(r.need - r.have)} more hours of work experience (about ${yrs(r.need - r.have)} years full-time)` });
  }
  for (const r of q(`MATCH (o:Opportunity) WHERE o.needs_leadership OPTIONAL MATCH (:Person {id: $pid})-[:HAS_EXPERIENCE]->(e) WHERE e.leadership
                     RETURN o.id AS id, count(e) > 0 AS ok`, P))
    add(r.id, r.ok ? { k: "ok", t: "You have leadership experience, which it asks for" } : { k: "gap", t: "It asks for leadership experience", todo: "Show leadership: lead a team, project or community group" });

  for (const r of q(`MATCH (o:Opportunity)-[rq:REQUIRES_LANGUAGE]->(l) OPTIONAL MATCH (:Person {id: $pid})-[s:SPEAKS]->(l)
                     RETURN o.id AS id, l.name AS l, rq.level AS need, s.level AS have, coalesce(s.rank, 0) >= rq.rank AS ok`, P))
    add(r.id, r.ok ? { k: "ok", t: `Your ${r.l} (${r.have}) meets its ${r.need} requirement` }
                   : { k: "gap", t: `It needs ${r.l} at ${r.need}; you have ${r.have || "none"}`, todo: `Reach ${r.l} ${r.need}` });

  for (const r of q(`MATCH (o:Opportunity)-[rq:ACCEPTS_LANGUAGE]->(l) OPTIONAL MATCH (:Person {id: $pid})-[s:SPEAKS]->(l)
                     WITH o, rq.level AS need, collect(l.name) AS langs, max(CASE WHEN s.rank >= rq.rank THEN 1 ELSE 0 END) AS hit
                     RETURN o.id AS id, need, langs, hit = 1 AS ok`, P))
    add(r.id, r.ok ? { k: "ok", t: `You speak one of ${r.langs.join(", ")} at ${r.need} or above` }
                   : { k: "gap", t: `It needs one of ${r.langs.join(", ")} at ${r.need}`, todo: `Reach ${r.need} in one of ${r.langs.join(", ")}` });

  for (const r of q(`MATCH (o:Opportunity) WHERE o.references > 0 OPTIONAL MATCH (:Person {id: $pid})-[:CAN_ASK]->(x:Referee)
                     WITH o, count(x) AS have RETURN o.id AS id, o.references AS need, have, have >= o.references AS ok`, P))
    add(r.id, r.ok ? { k: "ok", t: `You have enough referees (${r.need} needed)` }
                   : { k: "gap", t: `It needs ${r.need} referees; you have ${r.have}`, todo: `Find ${r.need - r.have} more referee${r.need - r.have > 1 ? "s" : ""}` });

  for (const r of q(`MATCH (o:Opportunity)-[rd:REQUIRES_DOC]->(d) OPTIONAL MATCH (:Person {id: $pid})-[h:HAS_DOC]->(d)
                     RETURN o.id AS id, d.name AS d, rd.note AS note, rd.count AS n, h.status AS st`, P)) {
    const o = map.get(r.id);
    if (r.st === "ready") o.checks.push({ k: "ok", t: `${r.d}: ready`, doc: true });
    else o.todo.push({ t: `Get ready: ${r.d}${r.n > 1 ? ` (×${r.n})` : ""}${r.st === "draft" ? " (finish your draft)" : ""}`, s: r.note, doc: r.d });
  }
  for (const r of q(`MATCH (o:Opportunity)-[:ASKS]->(pr:Prompt)-[:ON_THEME]->(t) OPTIONAL MATCH (:Person {id: $pid})-[:WROTE]->(e)-[:COVERS]->(t)
                     RETURN o.id AS id, pr.title AS title, pr.words AS words, collect(DISTINCT t.name) AS themes, collect(DISTINCT e.title) AS have`, P)) {
    const o = map.get(r.id); o.prompts = o.prompts || [];
    o.prompts.push(r);
    if (!r.have.filter(Boolean).length) o.todo.push({ t: `Write an essay: ${r.title}${r.words ? ` (${r.words} words)` : ""}`, s: `Topics: ${r.themes.join(", ")}` });
  }

  const today = new Date(state.today);
  for (const a of map.values()) {
    a.todo = [...a.checks.filter((c) => c.k === "gap").map((c) => ({ t: c.todo })), ...a.todo];
    a.blocked = a.checks.some((c) => c.k === "block");
    a.days = Math.round((new Date(a.deadline) - today) / 86400000);
    a.window = a.days < 0 ? "closed" : a.opens && new Date(a.opens) > today ? "upcoming" : "open";
    a.cls = a.blocked ? "no" : a.todo.length ? "todo" : "yes";
  }
  const order = { open: 0, upcoming: 1, closed: 2 };
  return [...map.values()].sort((x, y) => (x.blocked - y.blocked) || (order[x.window] - order[y.window]) || (x.days - y.days));
}
const fmtN = (n) => Number(n).toLocaleString("en");
const fmtD = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function timeBadge(a) {
  if (a.window === "closed") return `<span class="badge time">Closed this round</span>`;
  if (a.window === "upcoming") return `<span class="badge time">Opens ${fmtD(a.opens)}</span>`;
  return `<span class="badge ${a.days <= 14 ? "urgent" : "time"}">${a.days === 0 ? "Closes today" : a.days + " days left"}</span>`;
}
function verdictWords(a) {
  if (a.blocked) return { cls: "no", head: "Not for you this round", sub: a.checks.filter((c) => c.k === "block").map((c) => c.t).join(". ") + "." };
  if (a.window === "closed") return { cls: "todo", head: "You'd qualify, but this round has closed", sub: a.next_cycle || "Watch for the next round." };
  if (!a.todo.length) return { cls: "yes", head: "You qualify, and you're ready to apply", sub: `Deadline: ${fmtD(a.deadline)}.` };
  return { cls: "todo", head: `You qualify. ${a.todo.length} thing${a.todo.length > 1 ? "s" : ""} to do before ${fmtD(a.deadline)}`,
    sub: a.window === "upcoming" ? `Applications open ${fmtD(a.opens)}.` : "" };
}

// ----------------------------------------------------------------- results
function personOptions() {
  const people = q("MATCH (p:Person) WHERE p.id <> '__whatif' RETURN p.id AS id, p.name AS name ORDER BY CASE p.id WHEN 'me' THEN 0 ELSE 1 END, id");
  $("#person").innerHTML = people.map((p) => `<option value="${p.id}">${esc(p.id === ME ? p.name : p.name.replace("(demo)", "(example)"))}</option>`).join("");
}

function showResults(pid) {
  if (!q("MATCH (p:Person {id: $pid}) RETURN p.id AS id", { pid }).length) pid = "amina";
  state.pid = pid;
  personOptions();
  $("#person").value = pid;
  state.list = assessAll(pid);
  const yes = state.list.filter((a) => !a.blocked);
  const openYes = yes.filter((a) => a.window !== "closed");
  const soon = openYes.filter((a) => a.window === "open" && a.days <= 45);
  const name = q("MATCH (p:Person {id: $pid}) RETURN p.name AS n", { pid })[0].n;
  $("#summary-title").textContent = pid === ME ? "Your results" : `Example: ${name.replace(" (demo)", "")}`;
  $("#summary-line").innerHTML = `${pid === ME ? "You qualify" : "Qualifies"} for <b>${yes.length} of ${state.list.length}</b> programmes` +
    (openYes.length ? `, and <b>${openYes.length}</b> of them can still be applied for this round` : "") +
    (soon.length ? `. <b>${soon.length}</b> close${soon.length === 1 ? "s" : ""} in the next 45 days.` : ".") +
    (pid !== ME ? ` <span class="muted">This is a made-up applicant. <a href="#" id="try-me">Check yourself instead</a>.</span>` : "");
  const tm = $("#try-me"); if (tm) tm.onclick = (e) => { e.preventDefault(); showForm(); };
  state.selected = (state.list.find((a) => !a.blocked && a.window !== "closed") || state.list[0]).id;
  state.full = false; $("#g-full").textContent = "Whole database";
  $("#answer").hidden = true;
  show("view-results");
  renderCards(); renderDetail();
}

function renderCards() {
  const list = state.list.filter((a) => state.filter === "all" || (state.filter === "yes" && !a.blocked) || (state.filter === "open" && a.window === "open"));
  $("#cards").innerHTML = list.map((a) => {
    const v = a.blocked ? `<span class="badge no">Not eligible</span>` : a.todo.length ? `<span class="badge todo">You qualify · ${a.todo.length} to do</span>` : `<span class="badge yes">Ready to apply</span>`;
    return `<li class="card ${a.cls}${a.id === state.selected ? " sel" : ""}" data-id="${a.id}" tabindex="0">
      <div class="t">${esc(a.name)}</div><div class="m">${v}${timeBadge(a)}<span class="muted">${esc(a.kind)} · ${esc(a.country || "")}</span></div></li>`;
  }).join("") || `<li class="muted">Nothing matches this filter.</li>`;
  $$(".card").forEach((c) => { c.onclick = () => select(c.dataset.id); c.onkeydown = (e) => { if (e.key === "Enter") select(c.dataset.id); }; });
}

function select(id) {
  state.selected = id; state.full = false; $("#g-full").textContent = "Whole database";
  $$(".card").forEach((c) => c.classList.toggle("sel", c.dataset.id === id));
  renderDetail();
  if (window.innerWidth < 980) $("#detail").scrollIntoView({ behavior: "smooth" });
}

function renderDetail() {
  const a = state.list.find((x) => x.id === state.selected);
  $("#d-title").textContent = a.name;
  $("#d-sub").textContent = [a.summary, a.benefits && `Covers: ${a.benefits}`].filter(Boolean).join(" ");
  $("#d-link").href = a.url;
  const v = verdictWords(a);
  $("#d-verdict").className = "verdict " + v.cls;
  const stamp = a.blocked ? ["no", "Not eligible"] : a.window === "closed" ? ["closed", "Round closed"] : a.todo.length ? ["todo", "Eligible"] : ["yes", "Ready"];
  $("#d-verdict").innerHTML = `${esc(v.head)}${v.sub ? `<small>${esc(v.sub)}</small>` : ""}<span class="stamp ${stamp[0]}">${stamp[1]}</span>`;
  const icon = { ok: "✓", gap: "!", block: "✕" };
  const shown = a.checks.filter((c) => !c.doc);
  const docsReady = a.checks.filter((c) => c.doc).length;
  $("#d-checks").innerHTML = shown.map((c) => `<li><span class="ic ${c.k}">${icon[c.k]}</span><span>${esc(c.t)}${c.s ? `<br><span class="muted">${esc(c.s)}</span>` : ""}</span></li>`).join("") +
    (docsReady ? `<li><span class="ic ok">✓</span><span>${docsReady} of the documents it asks for are ready</span></li>` : "");
  $("#d-todo-h").hidden = !a.todo.length || a.blocked;
  $("#d-todo").innerHTML = a.blocked ? "" : a.todo.map((t) => `<li>${esc(t.t)}${t.s ? `<br><span class="muted">${esc(t.s)}</span>` : ""}</li>`).join("");
  const reuse = (a.prompts || []).filter((p) => p.have.filter(Boolean).length);
  $("#d-essays").innerHTML = reuse.length && !a.blocked ? `<div class="reuse"><b>Reuse what you've written:</b> ${reuse.map((p) => `"${esc(p.title)}" can start from ${esc(p.have.filter(Boolean)[0])}`).join("; ")}.</div>` : "";
  drawGraph();
}

// ------------------------------------------------------------- the graph
const KIND = {
  Person: { c: "#1f4d3a", label: "Applicant", shape: "ellipse", size: 46 },
  Opportunity: { c: "#6b4fa0", label: "Programme", shape: "round-rectangle", size: 46 },
  Country: { c: "#3d7f8f", label: "Country" }, CountryList: { c: "#2f6d7a", label: "Country list (who can apply)", shape: "round-tag" },
  Degree: { c: "#2c6a50", label: "Your degree" }, Field: { c: "#c08a2b", label: "Subject area", shape: "round-diamond" },
  DegreeLevel: { c: "#5c940d", label: "Degree level" }, DegreeClass: { c: "#5c940d", label: "Degree class" },
  Language: { c: "#d08a3a", label: "Language" }, DocReady: { c: "#2f7a4b", label: "Document (ready)", shape: "round-rectangle" },
  DocMissing: { c: "#b8620f", label: "Document (missing)", shape: "round-rectangle" }, DocType: { c: "#868e96", label: "Document type", shape: "round-rectangle" },
  Prompt: { c: "#8a5a9e", label: "Essay question", shape: "round-rectangle" }, Theme: { c: "#b0476b", label: "Essay topic", shape: "round-triangle" },
  Essay: { c: "#2f7a4b", label: "Essay you wrote" }, Experience: { c: "#495057", label: "Experience" }, Referee: { c: "#495057", label: "Referee" },
  Milestone: { c: "#adb5bd", label: "Date" }, Org: { c: "#adb5bd", label: "Organisation" },
};
const EDGE_WORDS = { CITIZEN_OF: "citizen of", MEMBER_OF: "is on", OPEN_TO: "open to", HOLDS: "holds", IN_FIELD: "in", PART_OF: "part of",
  COUNTS_AS: "counts as", ACCEPTS_FIELD: "accepts", REQUIRES_DOC: "needs", HAS_DOC: "has", SPEAKS: "speaks", ASKS: "asks", ON_THEME: "about",
  COVERS: "covers", WROTE: "wrote", AT_LEVEL: "level", WITH_CLASS: "class", REQUIRES_DEGREE: "needs", REQUIRES_CLASS: "needs at least" };

function whyElements(a) {
  const P = { pid: state.pid, oid: a.id };
  const nodes = new Map(), edges = [];
  const node = (n, kind) => { const id = String(n.id); if (!nodes.has(id)) nodes.set(id, { id, label: String(n.properties.name || n.properties.title || n.properties.id || n.properties.label || n.labels[0]), kind: kind || n.labels[0], props: n.properties }); return id; };
  const edge = (s, t, label, cls) => edges.push({ s: String(s), t: String(t), label, cls });
  const st = (bad) => (bad ? (a.blocked ? "block" : "gap") : "ok");

  const me = q("MATCH (p:Person {id: $pid}) RETURN p", P)[0].p; node(me);
  const opp = q("MATCH (o:Opportunity {id: $oid}) RETURN o", P)[0].o; node(opp);
  const cit = q("MATCH (p:Person {id: $pid})-[:CITIZEN_OF]->(c), (o:Opportunity {id: $oid})-[:OPEN_TO]->(l) OPTIONAL MATCH (c)-[m:MEMBER_OF]->(l) RETURN c, l, m IS NOT NULL AS ok", P)[0];
  node(cit.c); node(cit.l);
  edge(me.id, cit.c.id, "citizen of", "ok");
  edge(cit.c.id, cit.l.id, cit.ok ? "is on" : "NOT on", cit.ok ? "ok" : "block");
  edge(opp.id, cit.l.id, "open to", cit.ok ? "ok" : "block");

  const fp = q(`MATCH path = (:Person {id: $pid})-[:HOLDS]->(:Degree)-[:IN_FIELD]->(:Field)-[:PART_OF|COUNTS_AS*0..6]->(:Field)<-[:ACCEPTS_FIELD]-(:Opportunity {id: $oid})
                RETURN path ORDER BY length(path) LIMIT 1`, P);
  if (fp.length) {
    const path = fp[0].path;
    path.filter((e) => e.kind === "node").forEach((n) => node(n));
    path.filter((e) => e.kind === "relationship").forEach((r) => edge(r.start_node, r.end_node, EDGE_WORDS[r.type] || r.type, "ok"));
  } else for (const r of q("MATCH (:Person {id: $pid})-[:HOLDS]->(d)-[:IN_FIELD]->(f), (o:Opportunity {id: $oid})-[:ACCEPTS_FIELD]->(af) RETURN d, f, af", P)) {
    node(r.d); node(r.f); node(r.af);
    edge(me.id, r.d.id, "holds", "ok"); edge(r.d.id, r.f.id, "in", "ok");
    edge(r.f.id, r.af.id, "not a kind of", "block"); edge(opp.id, r.af.id, "accepts", "ok");
  }
  for (const r of q(`MATCH (o:Opportunity {id: $oid})-[rq:REQUIRES_LANGUAGE|ACCEPTS_LANGUAGE]->(l) OPTIONAL MATCH (:Person {id: $pid})-[s:SPEAKS]->(l)
                     RETURN l, type(rq) AS t, rq.level AS need, rq.rank AS nr, s.level AS have, s.rank AS hr`, P)) {
    node(r.l); const ok = (r.hr || 0) >= r.nr;
    edge(opp.id, r.l.id, `${r.t === "ACCEPTS_LANGUAGE" ? "any of, " : "needs "}${r.need}`, ok ? "ok" : "gap");
    if (r.have) edge(me.id, r.l.id, `speaks ${r.have}`, ok ? "ok" : "gap");
  }
  for (const r of q(`MATCH (o:Opportunity {id: $oid})-[:REQUIRES_DOC]->(d) OPTIONAL MATCH (:Person {id: $pid})-[h:HAS_DOC]->(d) RETURN d, h.status AS st`, P)) {
    node(r.d, r.st === "ready" ? "DocReady" : "DocMissing");
    edge(opp.id, r.d.id, "needs", r.st === "ready" ? "ok" : "gap");
    if (r.st === "ready") edge(me.id, r.d.id, "has", "ok");
  }
  for (const r of q(`MATCH (o:Opportunity {id: $oid})-[:ASKS]->(pr)-[:ON_THEME]->(t) OPTIONAL MATCH (:Person {id: $pid})-[:WROTE]->(e)-[:COVERS]->(t) RETURN pr, t, e`, P)) {
    node(r.pr); node(r.t);
    edge(opp.id, r.pr.id, "asks", "ok"); edge(r.pr.id, r.t.id, "about", r.e ? "ok" : "gap");
    if (r.e) { node(r.e); edge(me.id, r.e.id, "wrote", "ok"); edge(r.e.id, r.t.id, "covers", "ok"); }
  }
  const seen = new Set();
  return { nodes: [...nodes.values()], edges: edges.filter((e) => { const k = e.s + ">" + e.t; if (seen.has(k)) return false; seen.add(k); return true; }), meId: String(me.id), oppId: String(opp.id) };
}

function fullElements() {
  const nodes = q("MATCH (n) WHERE NOT n:Milestone RETURN n").map((r) => ({ id: String(r.n.id), label: String(r.n.properties.name || r.n.properties.title || r.n.properties.id || r.n.properties.label || r.n.labels[0]), kind: r.n.labels[0], props: r.n.properties }));
  const ids = new Set(nodes.map((n) => n.id));
  const edges = q("MATCH (a)-[r]->(b) RETURN r").map((x) => ({ s: String(x.r.start_node), t: String(x.r.end_node), label: EDGE_WORDS[x.r.type] || x.r.type.toLowerCase(), cls: "plain" }))
    .filter((e) => ids.has(e.s) && ids.has(e.t));
  return { nodes, edges };
}

function layoutWhy(nodes, meId, oppId) {
  // columns: applicant | their things | shared concepts | essay questions | programme
  const COL = { Person: 0, Country: 1, Degree: 1, Essay: 1, CountryList: 2, Field: 2, Language: 2, DocReady: 2, DocMissing: 2, Theme: 2, Prompt: 3, Opportunity: 4 };
  const ROW = { Country: 0, CountryList: 0, Degree: 1, Field: 1, Language: 2, DocReady: 3, DocMissing: 4, Essay: 5, Theme: 5, Prompt: 5 };
  const cols = [[], [], [], [], []];
  nodes.forEach((n) => cols[COL[n.kind] ?? 2].push(n));
  const pos = {};
  const X = [0, 210, 420, 600, 760], GAP = 44;
  const H = Math.max(...cols.map((c) => c.length)) * GAP;
  cols.forEach((col, c) => {
    col.sort((a, b) => (ROW[a.kind] ?? 9) - (ROW[b.kind] ?? 9));
    const top = H / 2 - ((col.length - 1) * GAP * (c === 2 ? 1 : 1.6)) / 2;
    col.forEach((n, i) => { pos[n.id] = { x: X[c] + (c === 2 ? (i % 2 ? 40 : -40) : 0), y: col.length === 1 ? H / 2 : top + i * GAP * (c === 2 ? 1 : 1.6) }; });
  });
  return pos;
}

function drawGraph() {
  const a = state.list.find((x) => x.id === state.selected);
  const g = state.full ? fullElements() : whyElements(a);
  const els = [
    ...g.nodes.map((n) => ({ data: { id: n.id, label: n.label, kind: n.kind, color: (KIND[n.kind] || {}).c || "#868e96", props: n.props }, classes: n.kind })),
    ...g.edges.map((e, i) => ({ data: { id: "e" + i, source: e.s, target: e.t, label: e.label }, classes: e.cls })),
  ];
  if (state.cy) state.cy.destroy();
  const shapes = Object.fromEntries(Object.entries(KIND).map(([k, v]) => [k, v]));
  state.cy = cytoscape({
    container: $("#cy"), elements: els, minZoom: 0.2, maxZoom: 3,
    layout: state.full ? { name: "cose", animate: false, nodeRepulsion: 9000, idealEdgeLength: 70, padding: 20 }
      : { name: "preset", positions: layoutWhy(g.nodes, g.meId, g.oppId), padding: 24 },
    style: [
      { selector: "node", style: { "background-color": "data(color)", label: "data(label)", "font-size": 12, "font-family": "Instrument Sans, sans-serif", color: "#1d2a23",
        "text-valign": "bottom", "text-margin-y": 6, "text-wrap": "wrap", "text-max-width": 150, width: 22, height: 22,
        "text-background-color": "#fffcf4", "text-background-opacity": 0.9, "text-background-padding": 2, "text-background-shape": "roundrectangle",
        "border-width": 1.5, "border-color": "#1d2a23" } },
      ...Object.entries(shapes).filter(([, v]) => v.shape || v.size).map(([k, v]) => ({ selector: "node." + k, style: { shape: v.shape || "ellipse", ...(v.size ? { width: v.size, height: v.size, "font-size": 14, "font-weight": 700 } : {}) } })),
      { selector: "edge", style: { width: 2, "curve-style": "bezier", "target-arrow-shape": "triangle", "arrow-scale": 0.8, "line-color": "#adb5bd", "target-arrow-color": "#adb5bd",
        label: "data(label)", "font-size": 10, color: "#5f6b62", "text-rotation": "autorotate", "text-background-color": "#fffcf4", "text-background-opacity": 0.9, "text-background-padding": 1 } },
      { selector: "edge.ok", style: { "line-color": "#2f7a4b", "target-arrow-color": "#2f7a4b" } },
      { selector: "edge.gap", style: { "line-color": "#b8620f", "target-arrow-color": "#b8620f", "line-style": "dashed" } },
      { selector: "edge.block", style: { "line-color": "#a8392a", "target-arrow-color": "#a8392a", "line-style": "dashed", width: 3 } },
      { selector: "edge.plain", style: { label: "", width: 1, "line-color": "#c9bc9f", "target-arrow-color": "#c9bc9f" } },
      { selector: ".faded", style: { opacity: 0.15 } },
      { selector: "node:selected", style: { "border-color": "#c08a2b", "border-width": 4 } },
    ],
  });
  const cy = state.cy;
  if (state.full) cy.style().selector("node[kind != 'Person'][kind != 'Opportunity']").style({ label: "" }).selector("node.hover-label").style({ label: "data(label)" }).update();
  cy.on("mouseover", "node", (e) => e.target.addClass("hover-label"));
  cy.on("mouseout", "node", (e) => e.target.removeClass("hover-label"));
  cy.on("mouseover", "node", (e) => { const nb = e.target.closedNeighborhood(); cy.elements().not(nb).addClass("faded"); });
  cy.on("mouseout", "node", () => cy.elements().removeClass("faded"));
  cy.on("tap", "node", (e) => {
    const d = e.target.data(), k = KIND[d.kind] || { label: d.kind };
    const links = e.target.connectedEdges().map((x) => {
      const other = x.source().id() === d.id ? x.target() : x.source();
      return `${x.source().id() === d.id ? "" : other.data("label") + " "}${x.data("label")}${x.source().id() === d.id ? " " + other.data("label") : ""}`;
    });
    $("#node-info").hidden = false;
    $("#node-info").innerHTML = `<b>${esc(d.label)}</b> <span class="muted">· ${esc(k.label)}</span><br>` +
      (d.kind === "Opportunity" ? `${esc(d.props.summary || "")}<br>` : "") + `<span class="muted">Connections: ${esc(links.slice(0, 8).join("; "))}${links.length > 8 ? "…" : ""}</span>`;
  });
  cy.on("tap", (e) => { if (e.target === cy) $("#node-info").hidden = true; });
  $("#node-info").hidden = true;
  cy.fit(undefined, 24);
}

// --------------------------------------------------------- ask a question
function intentOf(text) {
  const t = text.toLowerCase();
  if (/what if|if i (learn|get|improve|speak|work)|suppose/.test(t)) return /work|year|hour|experience/.test(t) ? "whatif-hours" : "whatif-lang";
  if (/first|next|start|priorit|most important|should i do|to do|todo/.test(t)) return "next";
  if (/essay|statement|letter of motivation|motivation|reuse|write/.test(t)) return "essays";
  if (/due|deadline|when|soon|close|timeline|date/.test(t)) return "due";
  if (/together|both|conflict|combine|same time/.test(t)) return "conflicts";
  return "search";
}

const QUERIES = {
  next: `// Missing items ranked by how many open programmes you qualify for need them
MATCH (p:Person {id: $pid})-[:CITIZEN_OF]->(:Country)-[:MEMBER_OF]->(:CountryList)<-[:OPEN_TO]-(o:Opportunity)-[:REQUIRES_DOC]->(d:DocType)
WHERE o.deadline >= $today
  AND NOT EXISTS { MATCH (p)-[:HAS_DOC {status: 'ready'}]->(d) }
RETURN d.name AS item, count(DISTINCT o) AS programmes, collect(DISTINCT o.name) AS needed_by
ORDER BY programmes DESC`,
  essays: `// Essay topics shared by programmes that are still open
MATCH (o:Opportunity)-[:ASKS]->(pr:Prompt)-[:ON_THEME]->(t:Theme)
WHERE o.deadline >= $today
OPTIONAL MATCH (:Person {id: $pid})-[:WROTE]->(e:Essay)-[:COVERS]->(t)
RETURN t.name AS topic, count(DISTINCT o) AS programmes, collect(DISTINCT o.name) AS asked_by, collect(DISTINCT e.title) AS you_have
ORDER BY programmes DESC`,
  due: `// Upcoming dates for every programme
MATCH (o:Opportunity)-[:HAS_MILESTONE]->(m:Milestone)
WHERE m.date >= $today
RETURN m.date AS date, o.id AS id, o.name AS programme, m.label AS what
ORDER BY date`,
  conflicts: `MATCH (a:Opportunity)-[:EXCLUSIVE_WITH]->(b:Opportunity) RETURN a.name AS programme, b.name AS cannot_hold_with`,
  search: `// Full-text search (Relate FULLTEXT index over names, summaries and benefits)
MATCH (o:Opportunity)
SEARCH o IN (FULLTEXT INDEX opportunity_text FOR $text LIMIT 5) SCORE AS score
RETURN o.id AS id, o.name AS programme, o.summary AS summary, score ORDER BY score DESC`,
};

function answer(kind, text) {
  const P = { pid: state.pid, today: state.today, text: text || "" };
  const byId = new Map(state.list.map((a) => [a.id, a]));
  let html = "", cypher = QUERIES[kind] || "";
  if (kind === "next") {
    // Rank every to-do item (documents, essays, languages, hours) across reachable, still-open programmes.
    const counts = new Map();
    for (const a of state.list) if (!a.blocked && a.window !== "closed") for (const t of a.todo) {
      const key = t.t.replace(/ \(×\d\)/, "");
      if (!counts.has(key)) counts.set(key, []);
      counts.get(key).push(a.name);
    }
    const ranked = [...counts.entries()].sort((x, y) => y[1].length - x[1].length).slice(0, 6);
    html = ranked.length ? `<h4>Do these first: each one moves several applications forward</h4><ol>${ranked.map(([k, v]) =>
      `<li><b>${esc(k)}</b> <span class="sub">· needed by ${v.length}: ${esc(v.join(", "))}</span></li>`).join("")}</ol>`
      : `<h4>Nothing left to do for the programmes you qualify for. Time to apply!</h4>`;
  } else if (kind === "essays") {
    const rows = q(QUERIES.essays, P).map((r) => ({ ...r, asked_by: r.asked_by.filter((n) => { const a = state.list.find((x) => x.name === n); return a && !a.blocked; }) })).filter((r) => r.asked_by.length);
    html = `<h4>Write one essay per topic and adapt it. These topics come up again and again:</h4><ul>${rows.map((r) =>
      `<li><b>${esc(r.topic)}</b>: asked by ${r.asked_by.length} programme${r.asked_by.length > 1 ? "s" : ""} <span class="sub">(${esc(r.asked_by.join(", "))})</span>${r.you_have.length ? ` · <span style="color:var(--ok)">you already have one ✓</span>` : ""}</li>`).join("")}</ul>`;
  } else if (kind === "due") {
    const rows = q(QUERIES.due, P).filter((r) => byId.get(r.id) && !byId.get(r.id).blocked);
    html = `<h4>Coming up for programmes you qualify for</h4><ul>${rows.map((r) => {
      const d = Math.round((new Date(r.date) - new Date(state.today)) / 86400000);
      return `<li><b>${fmtD(r.date)}</b> (${d === 0 ? "today" : "in " + d + " days"}): ${esc(r.programme)} <span class="sub">· ${esc(r.what)}</span></li>`; }).join("")}</ul>`;
  } else if (kind === "conflicts") {
    const rows = q(QUERIES.conflicts);
    html = `<h4>You can apply to both, but you can't accept both</h4><ul>${rows.filter((r, i) => i % 2 === 0).map((r) => `<li>${esc(r.programme)} and ${esc(r.cannot_hold_with)}: both are UK government funded.</li>`).join("")}</ul>`;
  } else if (kind === "whatif-lang" || kind === "whatif-hours") {
    const t = (text || "").toLowerCase();
    const lang = /german/.test(t) ? "German" : /spanish/.test(t) ? "Spanish" : "French";
    const base = readProfile(state.pid);
    const hypo = structuredClone(base); hypo.id = "__whatif";
    let what;
    if (kind === "whatif-hours") { hypo.hours += 1700; what = "one more year of full-time work (+1,700 hours)"; }
    else { hypo.lang2 = lang; hypo.lang2level = "A2"; hypo.docs = [...new Set([...hypo.docs, "Second language certificate"])]; what = `${lang} at A2, with a certificate`; }
    writeProfile(hypo);
    const after = new Map(assessAll("__whatif").map((a) => [a.id, a]));
    q("MATCH (p:Person {id: '__whatif'}) OPTIONAL MATCH (p)-[:HOLDS|HAS_EXPERIENCE|WROTE|CAN_ASK]->(x) DETACH DELETE x, p");
    const changes = state.list.map((b) => ({ b, a: after.get(b.id) })).filter(({ b, a }) => b.blocked !== a.blocked || b.todo.length !== a.todo.length);
    html = `<h4>If you had ${esc(what)}:</h4>` + (changes.length ? `<ul>${changes.map(({ b, a }) => `<li><b>${esc(b.name)}</b>: ${
      b.blocked && !a.blocked ? "you would become eligible" : `${b.todo.length} → ${a.todo.length} things to do`}</li>`).join("")}</ul>`
      : `<p>Nothing would change for any programme.</p>`) + `<p class="sub">Simulated by adding a temporary copy of you to the graph, re-running every check, then removing it.</p>`;
    cypher = `// What-if: a temporary applicant '__whatif' is written with the change, assessed with the same queries, then deleted
MATCH (p:Person {id: '__whatif'}), (l:Language {name: '${lang}'})
CREATE (p)-[:SPEAKS {level: 'A2', rank: 2}]->(l)
// ...then every eligibility query runs for '__whatif' and the verdicts are compared`;
  } else {
    let rows = [];
    try { rows = q(QUERIES.search, P); } catch (e) { rows = []; }
    html = rows.length ? `<h4>Programmes matching "${esc(text)}"</h4><ul>${rows.map((r) => {
      const a = byId.get(r.id); return `<li><a href="#" data-open="${r.id}"><b>${esc(r.programme)}</b></a>${a ? ` · ${a.blocked ? "not eligible" : "you qualify"}` : ""}<br><span class="sub">${esc(r.summary)}</span></li>`; }).join("")}</ul>`
      : `<h4>I couldn't match that to a programme.</h4><p>Try one of the buttons above, or search for a subject, country or benefit, like "robotics", "Sweden" or "stipend".</p>`;
  }
  $("#answer").hidden = false;
  $("#answer-body").innerHTML = html;
  $$("#answer-body [data-open]").forEach((l) => (l.onclick = (e) => { e.preventDefault(); select(l.dataset.open); $("#detail").scrollIntoView({ behavior: "smooth" }); }));
  $("#cypher").value = cypher;
  $("#result").innerHTML = ""; $("#timing").textContent = "";
  $("#answer").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function runConsole() {
  const t0 = performance.now();
  try {
    const rows = q($("#cypher").value, { pid: state.pid, today: state.today, text: $("#ask-input").value || "scholarship" });
    $("#timing").textContent = `${rows.length} rows in ${(performance.now() - t0).toFixed(1)} ms, run by Relate in your browser`;
    if (!rows.length) { $("#result").innerHTML = `<p class="muted">No rows.</p>`; return; }
    const cols = Object.keys(rows[0]);
    const fmt = (v) => (v === null || v === undefined ? "" : Array.isArray(v) ? v.map(fmt).join(", ") : typeof v === "object" ? (v.properties ? (v.properties.name || v.properties.title || v.properties.id) : JSON.stringify(v)) : String(v));
    $("#result").innerHTML = `<table><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>${rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(fmt(r[c]))}</td>`).join("")}</tr>`).join("")}</table>`;
  } catch (e) { $("#timing").textContent = ""; $("#result").innerHTML = `<div class="err">${esc(e.message || e)}</div>`; }
}

boot().catch((e) => { $("#cta-note").innerHTML = `<span class="err">Could not start the graph engine: ${esc(e)}</span>`; console.error(e); });


// ------------------------------------------------------------- AI chat
// The model (via the proxy in worker/) only decides which graph tools to call.
// Every tool below runs here, in the browser, as Cypher on the Relate graph, and
// the conversation (with tool results) is kept so follow-up questions work.
const chat = { on: false, messages: [], busy: false };
const CHAT_KEY = "opportunity-graph-chat-v1";

function chatInit() {
  chat.on = !!CHAT_URL && params.get("ai") !== "off";
  document.body.classList.toggle("ai-on", chat.on);
  if (!chat.on) return;
  try { chat.messages = JSON.parse(sessionStorage.getItem(CHAT_KEY) || "[]"); } catch { chat.messages = []; }
  renderChat();
}
function chatReset() { chat.messages = []; sessionStorage.removeItem(CHAT_KEY); renderChat(); }
function chatSave() { try { sessionStorage.setItem(CHAT_KEY, JSON.stringify(chat.messages.slice(-60))); } catch {} }

function md(s) {
  const lines = esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>").split("\n");
  let html = "", list = null;
  for (const l of lines) {
    const m = l.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)/);
    if (m) { const tag = /^\s*\d/.test(l) ? "ol" : "ul"; if (list !== tag) { if (list) html += `</${list}>`; html += `<${tag}>`; list = tag; } html += `<li>${m[1]}</li>`; continue; }
    if (list) { html += `</${list}>`; list = null; }
    if (l.trim()) html += `<p>${l.replace(/^#+\s*/, "")}</p>`;
  }
  return html + (list ? `</${list}>` : "");
}

function renderChat() {
  const log = $("#chat-log");
  const out = [];
  let trace = [];
  for (const m of chat.messages) {
    if (m.role === "user") out.push(`<div class="msg user">${esc(m.content.replace(/^\[Context:[^\]]*\]\s*/, ""))}</div>`);
    else if (m.role === "assistant" && m.tool_calls) trace.push(...m.tool_calls);
    else if (m.role === "tool") { const c = trace.find((t) => t.id === m.tool_call_id); if (c) c._result = m.content; }
    else if (m.role === "assistant") {
      const tr = trace.length ? `<details class="trace"><summary>Checked the graph ${trace.length} time${trace.length > 1 ? "s" : ""}: ${esc([...new Set(trace.map((t) => t.function.name))].join(", "))}</summary>${
        trace.map((t) => `<div class="call"><code>${esc(t.function.name)}(${esc(t.function.arguments)})</code><pre>${esc((t._result || "").slice(0, 1500))}</pre></div>`).join("")}</details>` : "";
      out.push(`<div class="msg bot">${tr}${md(m.content || "")}</div>`);
      trace = [];
    }
  }
  if (chat.busy) out.push(`<div class="msg bot typing"><span></span><span></span><span></span> ${esc(chat.busy === true ? "Thinking…" : chat.busy)}</div>`);
  log.innerHTML = out.join("") || `<p class="muted chat-empty">Ask anything about these results in your own words. I answer only from the graph, and I remember the conversation, so you can ask follow-ups like "why?" or "and for Kwame?".</p>`;
  log.scrollTop = log.scrollHeight;
}

async function chatSend(text) {
  if (chat.busy) return;
  const who = state.pid === ME ? "the visitor ('me')" : `example applicant '${state.pid}'`;
  const sel = state.list.find((x) => x.id === state.selected);
  chat.messages.push({ role: "user", content: `[Context: applicant on screen: ${state.pid === ME ? "'me' (the visitor)" : `'${state.pid}' (an example)`}; ${sel && /\bthis (one|programme|program|scholarship|internship)\b/i.test(text) ? `"this one" = ${sel.id} (open on screen)` : `"that one"/"it" = the last programme named in this conversation`}; today ${state.today}. Tips: "what should I do first" → best_next_actions (across all programmes); when explaining a programme, say if its round is open, upcoming or closed and give its full to-do list] ${text}` });
  chat.busy = true; renderChat();
  try {
    for (let round = 0; round < 6; round++) {
      const data = await askModel(compactHistory(chat.messages));
      const m = data.message;
      if (m.tool_calls && m.tool_calls.length) {
        chat.messages.push({ role: "assistant", content: m.content || "", tool_calls: m.tool_calls });
        for (const c of m.tool_calls) {
          chat.busy = `Checking the graph: ${c.function.name.replace(/_/g, " ")}…`; renderChat();
          let result;
          try { result = runTool(c.function.name, JSON.parse(c.function.arguments || "{}")); } catch (e) { result = { error: String(e.message || e) }; }
          chat.messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(result).slice(0, 6000) });
        }
        continue;
      }
      chat.messages.push({ role: "assistant", content: m.content || "(no answer)" });
      break;
    }
  } catch (e) {
    chat.messages.push({ role: "assistant", content: `Sorry, ${e.message} You can still use the buttons above; they don't need the assistant.` });
  }
  chat.busy = false; chatSave(); renderChat();
}

// Earlier turns are sent as question + final answer only (their tool calls and
// results are dropped), which keeps follow-ups cheap while the answers carry the memory.
function compactHistory(msgs) {
  const last = msgs.map((m) => m.role).lastIndexOf("user");
  return msgs.map((m, i) => ({ m, i }))
    .filter(({ m, i }) => i >= last || m.role === "user" || (m.role === "assistant" && !m.tool_calls))
    .map(({ m, i }) => (i < last && m.role === "user" ? { role: "user", content: m.content.replace(/^\[Context:[^\]]*\]\s*/, "") } : m));
}

async function askModel(messages) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(CHAT_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }) });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if (res.status === 429 && attempt < 3) {
      const wait = Math.min(20, Number((String(data.error || "").match(/try again in ([\d.]+)s/) || [])[1] || 4) + 1);
      chat.busy = `The free AI service is busy, retrying in ${Math.ceil(wait)} s…`; renderChat();
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    throw new Error(res.status === 429 ? "the free AI service is busy right now. Please try again in a minute." : "the assistant is unavailable right now.");
  }
}

// ---- tools: each one is Cypher over the in-browser Relate graph
function personId(p) {
  const id = String(p || state.pid || "amina").toLowerCase().trim();
  const rows = q("MATCH (p:Person) WHERE p.id <> '__whatif' RETURN p.id AS id, toLower(p.name) AS name");
  const hit = rows.find((r) => r.id === id) || rows.find((r) => r.name.includes(id)) || (/(^|\b)(me|you|i)\b/.test(id) && rows.find((r) => r.id === ME));
  if (!hit) throw new Error(`No applicant '${p}'. Known: ${rows.map((r) => r.id).join(", ")}`);
  return hit.id;
}
function oppId(o) {
  const t = String(o || "").toLowerCase().trim();
  const rows = q("MATCH (o:Opportunity) RETURN o.id AS id, toLower(o.name) AS name");
  const hit = rows.find((r) => r.id === t) || rows.find((r) => r.name.includes(t)) || rows.find((r) => t.split(/\s+/).every((w) => r.name.includes(w) || r.id.includes(w)));
  if (!hit) throw new Error(`No programme matching '${o}'. Known ids: ${rows.map((r) => r.id).join(", ")}`);
  return hit.id;
}
const brief = (a) => ({ id: a.id, name: a.name, verdict: a.blocked ? "not eligible" : a.todo.length ? "eligible, with to-dos" : "eligible and ready",
  to_do_count: a.blocked ? undefined : a.todo.length, blockers: a.blocked ? a.checks.filter((c) => c.k === "block").map((c) => c.t) : undefined,
  window: a.window, deadline: a.deadline, opens: a.window === "upcoming" ? a.opens : undefined, days_left: a.window === "closed" ? undefined : a.days,
  next_cycle: a.window === "closed" ? a.next_cycle : undefined, country: a.country });

function simulate(pid, ch) {
  const hypo = structuredClone(readProfile(pid)); hypo.id = "__whatif";
  const did = [];
  if (ch.language) {
    const lang = q("MATCH (l:Language) WHERE toLower(l.name) = toLower($n) RETURN l.name AS n", { n: ch.language })[0]?.n;
    if (!lang) throw new Error(`Unknown language ${ch.language}`);
    const lv = String(ch.level || "A2").toUpperCase();
    if (lang === "English") hypo.english = lv; else { hypo.lang2 = lang; hypo.lang2level = lv; }
    did.push(`${lang} at ${lv}`);
  }
  if (ch.add_work_hours) { hypo.hours += Number(ch.add_work_hours); did.push(`+${ch.add_work_hours} work hours`); }
  if (ch.add_documents) { hypo.docs = [...new Set([...hypo.docs, ...ch.add_documents])]; did.push(`documents ready: ${ch.add_documents.join(", ")}`); }
  if (ch.degree_class) { hypo.class = ch.degree_class; did.push(`degree class ${ch.degree_class}`); }
  const before = new Map(assessAll(pid).map((a) => [a.id, a]));
  try { writeProfile(hypo); var after = assessAll("__whatif"); }
  finally { q("MATCH (p:Person {id: '__whatif'}) OPTIONAL MATCH (p)-[:HOLDS|HAS_EXPERIENCE|WROTE|CAN_ASK]->(x) DETACH DELETE x, p"); }
  const changes = after.map((a) => ({ a, b: before.get(a.id) })).filter(({ a, b }) => a.blocked !== b.blocked || a.todo.length !== b.todo.length)
    .map(({ a, b }) => ({ programme: a.name, before: b.blocked ? "not eligible" : `${b.todo.length} to-dos`, after: a.blocked ? "not eligible" : `${a.todo.length} to-dos` }));
  return { simulated: did, changes, note: "A temporary copy was written to the graph, checked, and deleted. The real profile is unchanged." };
}

function runTool(name, args) {
  if (name === "list_people") return q("MATCH (p:Person) WHERE p.id <> '__whatif' RETURN p.id AS id, p.name AS name");
  if (name === "search_opportunities") {
    const text = String(args.text || "");
    let rows = [];
    try { rows = q(QUERIES.search, { text }).map((r) => ({ id: r.id, name: r.programme, summary: r.summary })); } catch {}
    // Also match on country and funder, with crude stemming ("Swedish" ~ "Sweden", "Korean" ~ "Korea").
    const stems = text.toLowerCase().split(/[^a-zà-ÿıİ]+/).filter((w) => w.length > 3 && !/^(scholar|program|intern|apply|study|master|degree|fund|grant|which|what|that|this|with|there)/.test(w)).map((w) => w.slice(0, Math.max(4, w.length - 3)));
    const more = q(`MATCH (o:Opportunity) OPTIONAL MATCH (o)-[:STUDY_IN]->(c:Country) OPTIONAL MATCH (o)-[:FUNDED_BY]->(f)
                    RETURN o.id AS id, o.name AS name, o.summary AS summary, toLower(o.name + ' ' + o.summary + ' ' + coalesce(c.name, '') + ' ' + coalesce(f.name, '')) AS hay`)
      .filter((r) => stems.some((s) => r.hay.includes(s)) && !rows.some((x) => x.id === r.id)).map(({ id, name, summary }) => ({ id, name, summary }));
    return [...rows, ...more].slice(0, 8);
  }
  if (name === "read_cypher") {
    const query = String(args.query || "");
    if (/\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD|CALL|FOREACH)\b/i.test(query)) throw new Error("read_cypher is read-only");
    const rows = q(query, { pid: state.pid, today: state.today });
    const simple = (v) => (v && typeof v === "object" && v.properties ? { labels: v.labels, ...v.properties } : Array.isArray(v) ? v.map(simple) : v);
    return { rows: rows.slice(0, 40).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, simple(v)]))), truncated: rows.length > 40 };
  }
  const pid = personId(args.person);
  const list = assessAll(pid);
  if (name === "match_opportunities") return { person: pid, today: state.today, programmes: list.map(brief) };
  if (name === "explain_opportunity") {
    const a = list.find((x) => x.id === oppId(args.opportunity));
    return { ...brief(a), url: a.url, summary: a.summary, benefits: a.benefits,
      checks: a.checks.filter((c) => !c.doc).map((c) => ({ result: { ok: "pass", gap: "to do", block: "BLOCKER" }[c.k], detail: c.t, note: c.s })),
      documents_ready: a.checks.filter((c) => c.doc).map((c) => c.t.replace(": ready", "")),
      to_do: a.blocked ? [] : a.todo.map((t) => t.t + (t.s ? ` (${t.s})` : "")),
      essays_to_reuse: (a.prompts || []).filter((p) => p.have.filter(Boolean).length).map((p) => `${p.title} ← ${p.have.filter(Boolean)[0]}`) };
  }
  if (name === "best_next_actions") {
    const counts = new Map();
    for (const a of list) if (!a.blocked && a.window !== "closed") for (const t of a.todo) {
      const k = t.t.replace(/ \(×\d\)/, ""); if (!counts.has(k)) counts.set(k, []); counts.get(k).push(a.name);
    }
    return [...counts.entries()].sort((x, y) => y[1].length - x[1].length).slice(0, 8).map(([item, by]) => ({ item, moves_forward: by.length, programmes: by.map((n) => n.replace(/ 20\d\d.*$/, "")) }));
  }
  if (name === "essay_reuse_plan") {
    const ok = new Set(list.filter((a) => !a.blocked).map((a) => a.name));
    return q(QUERIES.essays, { pid, today: state.today }).map((r) => ({ topic: r.topic, asked_by: r.asked_by.filter((n) => ok.has(n)), already_written: r.you_have })).filter((r) => r.asked_by.length);
  }
  if (name === "deadline_timeline") {
    const ok = new Set(list.filter((a) => !a.blocked).map((a) => a.id));
    return q(QUERIES.due, { today: state.today }).filter((r) => ok.has(r.id)).map((r) => ({ date: r.date, programme: r.programme, what: r.what }));
  }
  if (name === "simulate_what_if") return simulate(pid, args);
  throw new Error(`Unknown tool ${name}`);
}
window.opportunityGraphTool = runTool; // handy for testing from the console
