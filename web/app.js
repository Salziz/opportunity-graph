// Opportunity Graph in the browser: Relate (WASM) + a small SVG graph view.
import init, { RelateDb } from "./vendor/relate-wasm/relate.js";

const $ = (s) => document.querySelector(s);
const state = { db: null, pid: null, today: null, selected: null, assessments: new Map() };

// ---------------------------------------------------------------- Relate
function q(cypher, params) {
  const env = JSON.parse(state.db.execute(cypher, params ? JSON.stringify(params) : null));
  if (env.error) throw new Error(env.error.message || JSON.stringify(env.error));
  return env.rows;
}

async function boot() {
  const slow = setTimeout(() => { $("#status").textContent += " Still loading on a slow connection, please wait."; }, 8000);
  await init();
  clearTimeout(slow);
  $("#status").textContent = "Relate is running. Building the graph…";
  state.db = new RelateDb();
  const seed = await (await fetch("seed.cypher")).text();
  const t0 = performance.now();
  const envs = state.db.executeScript(seed);
  const ms = Math.round(performance.now() - t0);
  const counts = q("MATCH (n) RETURN count(n) AS nodes")[0].nodes;
  const rels = q("MATCH ()-[r]->() RETURN count(r) AS rels")[0].rels;
  $("#status").textContent = `Relate built the graph in ${ms} ms: ${envs.length} statements, ${counts} nodes, ${rels} relationships.`;

  const people = q("MATCH (p:Person) RETURN p.id AS id, p.name AS name ORDER BY id");
  $("#person").innerHTML = people.map((p) => `<option value="${p.id}">${p.name}</option>`).join("");
  state.pid = people[0].id;
  const today = new URLSearchParams(location.search).get("today") || new Date().toISOString().slice(0, 10);
  $("#today").value = today;
  state.today = today;
  $("#person").onchange = (e) => { state.pid = e.target.value; refresh(); };
  $("#today").onchange = (e) => { state.today = e.target.value; refresh(); };
  setupConsole();
  refresh();
}

// ------------------------------------------------------------ assessment
const CHECKS = {
  citizenship: `
    MATCH (p:Person {id: $pid})-[:CITIZEN_OF]->(c:Country)
    MATCH (o:Opportunity)-[:OPEN_TO]->(l:CountryList)
    OPTIONAL MATCH (c)-[m:MEMBER_OF]->(l)
    RETURN o.id AS id, m IS NOT NULL AS ok, c.name + CASE WHEN m IS NULL THEN ' is not on ' ELSE ' is on ' END + 'the ' + l.name + ' list' AS detail`,
  field: `
    MATCH (p:Person {id: $pid})-[:HOLDS]->(:Degree)-[:IN_FIELD]->(f:Field)
    MATCH (o:Opportunity)
    OPTIONAL MATCH path = (f)-[:PART_OF|COUNTS_AS*0..6]->(:Field)<-[:ACCEPTS_FIELD]-(o)
    WITH o, f, path ORDER BY length(path)
    WITH o, f, collect(path)[0] AS best
    RETURN o.id AS id, best IS NOT NULL AS ok,
      CASE WHEN best IS NULL THEN f.name + ' is not an accepted field'
           ELSE f.name + ' counts via ' + reduce(s = '', n IN nodes(best)[0..-1] | s + CASE WHEN s = '' THEN '' ELSE ' > ' END + n.name) END AS detail`,
  degree: `
    MATCH (o:Opportunity)-[:REQUIRES_DEGREE]->(rl:DegreeLevel)
    OPTIONAL MATCH (:Person {id: $pid})-[:HOLDS]->(:Degree)-[:AT_LEVEL]->(pl:DegreeLevel)
    WITH o, rl, max(pl.rank) AS have
    RETURN o.id AS id, coalesce(have, 0) >= rl.rank AS ok, 'needs a ' + rl.name + ' degree' AS detail`,
  degree_class: `
    MATCH (o:Opportunity)-[:REQUIRES_CLASS]->(rc:DegreeClass)
    OPTIONAL MATCH (:Person {id: $pid})-[:HOLDS]->(:Degree)-[:WITH_CLASS]->(pc:DegreeClass)
    RETURN o.id AS id, coalesce(pc.rank, 0) >= rc.rank AS ok,
      'needs at least ' + rc.name + '; you have ' + coalesce(pc.name, 'none') AS detail`,
  degree_age: `
    MATCH (o:Opportunity) WHERE o.max_years_since_degree IS NOT NULL
    MATCH (:Person {id: $pid})-[:HOLDS]->(d:Degree)
    WITH o, $year - max(d.year) AS age
    RETURN o.id AS id, age <= o.max_years_since_degree AS ok,
      'degree must be at most ' + toString(o.max_years_since_degree) + ' years old; yours is ' + toString(age) AS detail`,
  work: `
    MATCH (o:Opportunity) WHERE o.min_work_hours > 0
    OPTIONAL MATCH (:Person {id: $pid})-[:HAS_EXPERIENCE]->(e:Experience)
    WITH o, sum(CASE WHEN e.after_degree THEN e.hours ELSE 0 END) AS have
    RETURN o.id AS id, have >= o.min_work_hours AS ok,
      'needs ' + toString(o.min_work_hours) + ' work hours after the degree; you have ' + toString(have) AS detail`,
  leadership: `
    MATCH (o:Opportunity) WHERE o.needs_leadership
    OPTIONAL MATCH (:Person {id: $pid})-[:HAS_EXPERIENCE]->(e:Experience) WHERE e.leadership
    RETURN o.id AS id, count(e) > 0 AS ok, 'needs demonstrated leadership' AS detail`,
  language: `
    MATCH (o:Opportunity)-[r:REQUIRES_LANGUAGE]->(l:Language)
    OPTIONAL MATCH (:Person {id: $pid})-[s:SPEAKS]->(l)
    RETURN o.id AS id, coalesce(s.rank, 0) >= r.rank AS ok,
      'needs ' + l.name + ' ' + r.level + '; you have ' + coalesce(s.level, 'none') AS detail`,
  language_any: `
    MATCH (o:Opportunity)-[r:ACCEPTS_LANGUAGE]->(l:Language)
    OPTIONAL MATCH (:Person {id: $pid})-[s:SPEAKS]->(l)
    WITH o, r.level AS level, collect(l.name) AS langs, max(CASE WHEN s.rank >= r.rank THEN 1 ELSE 0 END) AS hit
    RETURN o.id AS id, hit = 1 AS ok, 'needs one of ' + reduce(s = '', x IN langs | s + CASE WHEN s = '' THEN '' ELSE ', ' END + x) + ' at ' + level AS detail`,
  referees: `
    MATCH (o:Opportunity) WHERE o.references > 0
    OPTIONAL MATCH (:Person {id: $pid})-[:CAN_ASK]->(r:Referee)
    WITH o, count(r) AS have
    RETURN o.id AS id, have >= o.references AS ok,
      'needs ' + toString(o.references) + ' referees; you can ask ' + toString(have) AS detail`,
  documents: `
    MATCH (o:Opportunity)-[:REQUIRES_DOC]->(d:DocType)
    OPTIONAL MATCH (:Person {id: $pid})-[h:HAS_DOC]->(d)
    WITH o, [x IN collect(CASE WHEN h IS NULL OR h.status <> 'ready' THEN d.name END) WHERE x IS NOT NULL] AS missing
    RETURN o.id AS id, size(missing) = 0 AS ok, size(missing) AS n,
      CASE WHEN size(missing) = 0 THEN 'all documents ready' ELSE 'to prepare: ' + reduce(s = '', x IN missing | s + CASE WHEN s = '' THEN '' ELSE ', ' END + x) END AS detail`,
  essays: `
    MATCH (o:Opportunity)-[:ASKS]->(pr:Prompt)
    OPTIONAL MATCH (pr)-[:ON_THEME]->(:Theme)<-[:COVERS]-(e:Essay)<-[:WROTE]-(:Person {id: $pid})
    WITH o, pr, count(e) AS reusable
    WITH o, count(pr) AS total, [x IN collect(CASE WHEN reusable = 0 THEN pr.title END) WHERE x IS NOT NULL] AS fresh
    RETURN o.id AS id, size(fresh) = 0 AS ok, size(fresh) AS n,
      toString(total - size(fresh)) + ' of ' + toString(total) + ' essay prompts covered by essays you already wrote' AS detail`,
};
const BLOCKERS = new Set(["citizenship", "field", "degree", "degree_class", "degree_age"]);

function assessAll() {
  const opps = q(`MATCH (o:Opportunity) RETURN o.id AS id, o.name AS name, o.deadline AS deadline,
                  o.opens AS opens, o.next_cycle AS next_cycle, o.url AS url, o.kind AS kind`);
  const map = new Map(opps.map((o) => [o.id, { ...o, checks: [] }]));
  for (const [name, cypher] of Object.entries(CHECKS)) {
    for (const r of q(cypher, { pid: state.pid, year: Number(state.today.slice(0, 4)) })) {
      map.get(r.id)?.checks.push({ name, ok: r.ok, detail: r.detail, blocker: BLOCKERS.has(name), n: r.n });
    }
  }
  const today = new Date(state.today);
  for (const a of map.values()) {
    a.days = Math.round((new Date(a.deadline) - today) / 86400000);
    a.window = a.days < 0 ? "closed" : a.opens && new Date(a.opens) > today ? "upcoming" : "open";
    a.blocked = a.checks.some((c) => c.blocker && !c.ok);
    a.todo = a.checks.filter((c) => !c.blocker && !c.ok).reduce((s, c) => s + (c.n || 1), 0);
  }
  const order = { open: 0, upcoming: 1, closed: 2 };
  return [...map.values()].sort((x, y) => (x.blocked - y.blocked) || (order[x.window] - order[y.window]) || (x.days - y.days));
}

function refresh() {
  const list = assessAll();
  state.assessments = new Map(list.map((a) => [a.id, a]));
  $("#opps").innerHTML = list.map((a) => {
    const verdict = a.blocked ? `<span class="pill block">not eligible</span>`
      : a.todo ? `<span class="pill gap">eligible · ${a.todo} to do</span>` : `<span class="pill ok">ready</span>`;
    const when = a.window === "closed" ? `<span class="pill closed">closed</span>`
      : `<span class="pill">${a.window === "upcoming" ? "opens " + a.opens + " · " : ""}${a.days} days left</span>`;
    return `<li data-id="${a.id}"><div class="opp-name">${a.name}</div><div class="opp-meta">${verdict}${when}<span>${a.deadline}</span></div></li>`;
  }).join("");
  document.querySelectorAll("#opps li").forEach((li) => (li.onclick = () => select(li.dataset.id)));
  select(state.selected && state.assessments.has(state.selected) ? state.selected : list[0].id);
}

// ------------------------------------------------------------- why-graph
function select(id) {
  state.selected = id;
  document.querySelectorAll("#opps li").forEach((li) => li.classList.toggle("sel", li.dataset.id === id));
  const a = state.assessments.get(id);
  $("#graph-title").innerHTML = `Why? <a href="${a.url}" target="_blank" rel="noopener">${a.name}</a>`;
  $("#checks").innerHTML = a.checks.map((c) => {
    const cls = c.ok ? "ok" : c.blocker ? "block" : "gap";
    return `<li><span class="mark ${cls}">${c.ok ? "PASS" : c.blocker ? "BLOCK" : "TO DO"}</span>${c.detail}</li>`;
  }).join("") + (a.window === "closed" && a.next_cycle ? `<li><span class="mark">NEXT</span>${a.next_cycle}</li>` : "");
  drawWhy(a);
}

function whySubgraph(a) {
  const P = { pid: state.pid, oid: a.id };
  const nodes = new Map(), edges = [];
  const node = (n, kind) => {
    const key = String(n.id);
    if (!nodes.has(key)) nodes.set(key, { key, label: n.properties.name || n.properties.title || n.properties.id, kind: kind || n.labels[0] });
    return key;
  };
  const addPath = (path, cls) => {
    for (const el of path) if (el.kind === "node") node(el);
    for (const el of path) if (el.kind === "relationship") edges.push({ s: String(el.start_node), t: String(el.end_node), label: el.type, cls });
  };
  const status = (name) => { const c = a.checks.find((c) => c.name === name); return !c ? "ok" : c.ok ? "ok" : c.blocker ? "block" : "gap"; };

  // citizenship: a full path if it exists, otherwise the person, country and the list it is missing from
  const cit = q(`MATCH (p:Person {id: $pid})-[r1:CITIZEN_OF]->(c)-[r2:MEMBER_OF]->(l)<-[r3:OPEN_TO]-(o:Opportunity {id: $oid})
                 RETURN p, c, l, o, r1, r2, r3`, P);
  if (cit.length) {
    const r = cit[0];
    [r.p, r.c, r.l, r.o].forEach((n) => node(n));
    [r.r1, r.r2, r.r3].forEach((x) => edges.push({ s: String(x.start_node), t: String(x.end_node), label: x.type, cls: "ok" }));
  } else {
    const r = q(`MATCH (p:Person {id: $pid})-[:CITIZEN_OF]->(c), (o:Opportunity {id: $oid})-[:OPEN_TO]->(l) RETURN p, c, l, o`, P)[0];
    [r.p, r.c, r.l, r.o].forEach((n) => node(n));
    edges.push({ s: String(r.p.id), t: String(r.c.id), label: "CITIZEN_OF", cls: "ok" });
    edges.push({ s: String(r.c.id), t: String(r.l.id), label: "NOT MEMBER_OF", cls: "block" });
    edges.push({ s: String(r.o.id), t: String(r.l.id), label: "OPEN_TO", cls: "ok" });
  }
  // field: shortest accepted path, or the gap to every accepted field
  const fp = q(`MATCH path = (:Person {id: $pid})-[:HOLDS]->(:Degree)-[:IN_FIELD]->(:Field)-[:PART_OF|COUNTS_AS*0..6]->(:Field)<-[:ACCEPTS_FIELD]-(:Opportunity {id: $oid})
                RETURN path ORDER BY length(path) LIMIT 1`, P);
  if (fp.length) addPath(fp[0].path, "ok");
  else for (const r of q(`MATCH (:Person {id: $pid})-[:HOLDS]->(d:Degree)-[:IN_FIELD]->(f:Field), (o:Opportunity {id: $oid})-[:ACCEPTS_FIELD]->(af) RETURN d, f, af, o`, P)) {
    [r.d, r.f, r.af, r.o].forEach((n) => node(n));
    edges.push({ s: String(r.d.id), t: String(r.f.id), label: "IN_FIELD", cls: "ok" });
    edges.push({ s: String(r.f.id), t: String(r.af.id), label: "NOT A KIND OF", cls: "block" });
    edges.push({ s: String(r.o.id), t: String(r.af.id), label: "ACCEPTS_FIELD", cls: "ok" });
  }
  // languages
  for (const r of q(`MATCH (o:Opportunity {id: $oid})-[req:REQUIRES_LANGUAGE|ACCEPTS_LANGUAGE]->(l:Language)
                     OPTIONAL MATCH (p:Person {id: $pid})-[s:SPEAKS]->(l)
                     RETURN o, l, type(req) AS t, req.level AS need, req.rank AS needRank, s.level AS have, s.rank AS haveRank`, P)) {
    node(r.o); node(r.l);
    const ok = (r.haveRank || 0) >= r.needRank;
    edges.push({ s: String(r.o.id), t: String(r.l.id), label: `${r.t === "ACCEPTS_LANGUAGE" ? "ANY OF" : "NEEDS"} ${r.need}`, cls: ok ? "ok" : "gap" });
    if (r.have) edges.push({ s: nodeKeyPerson(), t: String(r.l.id), label: `SPEAKS ${r.have}`, cls: ok ? "ok" : "gap" });
  }
  // documents
  for (const r of q(`MATCH (o:Opportunity {id: $oid})-[:REQUIRES_DOC]->(d:DocType)
                     OPTIONAL MATCH (:Person {id: $pid})-[h:HAS_DOC]->(d) RETURN o, d, h.status AS st`, P)) {
    node(r.o); node(r.d, r.st === "ready" ? "DocReady" : "DocMissing");
    edges.push({ s: String(r.o.id), t: String(r.d.id), label: "REQUIRES_DOC", cls: r.st === "ready" ? "ok" : "gap" });
    if (r.st) edges.push({ s: nodeKeyPerson(), t: String(r.d.id), label: r.st === "ready" ? "HAS_DOC" : "DRAFT", cls: r.st === "ready" ? "ok" : "gap" });
  }
  // essays: prompt -> theme <- essay you already wrote
  for (const r of q(`MATCH (o:Opportunity {id: $oid})-[:ASKS]->(pr:Prompt)-[:ON_THEME]->(t:Theme)
                     OPTIONAL MATCH (:Person {id: $pid})-[:WROTE]->(e:Essay)-[:COVERS]->(t) RETURN o, pr, t, e`, P)) {
    node(r.o); node(r.pr); node(r.t);
    edges.push({ s: String(r.o.id), t: String(r.pr.id), label: "ASKS", cls: "ok" });
    edges.push({ s: String(r.pr.id), t: String(r.t.id), label: "ON_THEME", cls: r.e ? "ok" : "gap" });
    if (r.e) { node(r.e); edges.push({ s: String(r.e.id), t: String(r.t.id), label: "COVERS", cls: "ok" }); }
  }
  const seen = new Set();
  const uniq = edges.filter((e) => { const k = e.s + ">" + e.t + e.label; if (seen.has(k)) return false; seen.add(k); return true; });
  return { nodes: [...nodes.values()], edges: uniq };

  function nodeKeyPerson() {
    const p = q(`MATCH (p:Person {id: $pid}) RETURN p`, P)[0].p;
    return node(p);
  }
}

const COLORS = { Person: "#7aa2f7", Opportunity: "#bb9af7", Country: "#7dcfff", CountryList: "#2ac3de", Field: "#9ece6a",
  Degree: "#73daca", DegreeLevel: "#73daca", DegreeClass: "#73daca", Language: "#e0af68", DocReady: "#3fb950",
  DocMissing: "#d29922", Prompt: "#c0caf5", Theme: "#ff9e64", Essay: "#3fb950" };

function drawWhy(a) {
  const { nodes, edges } = whySubgraph(a);
  const svg = $("#graph");
  const W = svg.clientWidth || 800, H = svg.clientHeight || 420;
  const idx = new Map(nodes.map((n, i) => [n.key, i]));
  // Layered layout: applicant on the left, programme on the right, reasons in between.
  const COL = { Person: 0, Country: 1, Degree: 1, Essay: 1, CountryList: 2, Field: 2, Language: 2, DocReady: 2,
    DocMissing: 2, DegreeLevel: 2, DegreeClass: 2, Theme: 2, Prompt: 3, Opportunity: 4 };
  const ROW = { Country: 0, CountryList: 0, Degree: 1, Field: 1, DegreeLevel: 1, DegreeClass: 1, Language: 2,
    DocReady: 3, DocMissing: 4, Essay: 5, Theme: 5, Prompt: 5 };
  const xs = [0.07, 0.27, 0.52, 0.76, 0.93];
  const cols = [[], [], [], [], []];
  nodes.forEach((n) => cols[COL[n.kind] ?? 2].push(n));
  cols.forEach((col, c) => {
    col.sort((a, b) => (ROW[a.kind] ?? 9) - (ROW[b.kind] ?? 9));
    col.forEach((n, i) => {
      n.x = W * xs[c] + (c === 2 ? (i % 2 ? 40 : -40) : 0);
      n.y = col.length === 1 ? H / 2 : 24 + (H - 48) * (i / (col.length - 1));
      n.fixed = c === 0 || c === 4;
    });
  });
  const hideLabel = new Set(["REQUIRES_DOC", "HAS_DOC", "ON_THEME", "ASKS"]);
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const short = (s) => (s.length > 34 ? s.slice(0, 32) + "…" : s);
  svg.innerHTML = `<defs><marker id="arr" viewBox="0 0 10 10" refX="16" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#6b7280"/></marker></defs>` +
    edges.map((e) => {
      const A = nodes[idx.get(e.s)], B = nodes[idx.get(e.t)];
      if (!A || !B) return "";
      return `<line class="edge ${e.cls}" x1="${A.x}" y1="${A.y}" x2="${B.x}" y2="${B.y}" marker-end="url(#arr)"/>
              ${hideLabel.has(e.label) ? "" : `<text class="elabel" x="${(A.x + B.x) / 2}" y="${(A.y + B.y) / 2 - 3}" text-anchor="middle">${esc(e.label)}</text>`}`;
    }).join("") +
    nodes.map((n) => `<g><circle cx="${n.x}" cy="${n.y}" r="${n.fixed ? 11 : 7}" fill="${COLORS[n.kind] || "#888"}"><title>${esc(n.kind)}: ${esc(n.label)}</title></circle>
      <text x="${n.x + (n.fixed ? 0 : 11)}" y="${n.y + (n.fixed ? 25 : 4)}" text-anchor="${n.fixed ? "middle" : "start"}">${esc(short(n.label))}</text></g>`).join("");
}

// --------------------------------------------------------------- console
const PRESETS = {
  "Why is this field accepted?": `// Shortest chain from the applicant's degree to each programme's accepted field
MATCH path = (p:Person {id: $pid})-[:HOLDS]->(:Degree)-[:IN_FIELD]->(:Field)
             -[:PART_OF|COUNTS_AS*0..6]->(f:Field)<-[:ACCEPTS_FIELD]-(o:Opportunity)
WITH o, path ORDER BY length(path)
WITH o, collect(path)[0] AS best
RETURN o.name AS programme, [n IN nodes(best) WHERE n:Field | n.name] AS field_chain`,
  "Which document unlocks the most?": `// Documents you do not have ready, ranked by how many open programmes ask for them
MATCH (o:Opportunity)-[:REQUIRES_DOC]->(d:DocType)
WHERE o.deadline >= $today
  AND NOT EXISTS { MATCH (:Person {id: $pid})-[:HAS_DOC {status: 'ready'}]->(d) }
RETURN d.name AS document, count(o) AS programmes, collect(o.name) AS needed_by
ORDER BY programmes DESC`,
  "Write once, reuse": `// Essay themes shared by programmes that are still open
MATCH (o:Opportunity)-[:ASKS]->(:Prompt)-[:ON_THEME]->(t:Theme)
WHERE o.deadline >= $today
OPTIONAL MATCH (:Person {id: $pid})-[:WROTE]->(e:Essay)-[:COVERS]->(t)
RETURN t.name AS theme, count(DISTINCT o) AS programmes, collect(DISTINCT e.title) AS essays_you_have
ORDER BY programmes DESC`,
  "Country list paths": `// Eligibility often hides behind a named list of countries
MATCH (c:Country)-[:MEMBER_OF]->(l:CountryList)<-[:OPEN_TO]-(o:Opportunity)
WHERE c.code = 'NG'
RETURN l.name AS list, collect(o.name) AS programmes`,
  "Cannot hold together": `MATCH (a:Opportunity)-[:EXCLUSIVE_WITH]->(b:Opportunity) RETURN a.name AS programme, b.name AS exclusive_with`,
  "Full-text search": `// Relate FULLTEXT index over names, summaries and benefits
MATCH (o:Opportunity)
SEARCH o IN (FULLTEXT INDEX opportunity_text FOR 'robotics sensors' LIMIT 5) SCORE AS score
RETURN o.name AS programme, score`,
  "Schema": `CALL db.schema.visualization()`,
};

function setupConsole() {
  $("#presets").innerHTML = Object.keys(PRESETS).map((k) => `<button data-k="${k}">${k}</button>`).join("");
  document.querySelectorAll("#presets button").forEach((b) => (b.onclick = () => { $("#cypher").value = PRESETS[b.dataset.k]; run(); }));
  $("#cypher").value = PRESETS["Which document unlocks the most?"];
  $("#run").onclick = run;
  $("#cypher").addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") run(); });
}

function fmt(v) {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(fmt).join(", ");
  if (typeof v === "object") return v.properties ? (v.properties.name || v.properties.title || v.properties.id || JSON.stringify(v.properties)) : JSON.stringify(v);
  return String(v);
}

function run() {
  const text = $("#cypher").value;
  const t0 = performance.now();
  try {
    const rows = q(text, { pid: state.pid, today: state.today });
    $("#timing").textContent = `${rows.length} rows in ${(performance.now() - t0).toFixed(1)} ms (in-browser Relate, params: $pid, $today)`;
    if (!rows.length) { $("#result").innerHTML = `<p class="muted">No rows.</p>`; return; }
    const cols = Object.keys(rows[0]);
    $("#result").innerHTML = `<table><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr>` +
      rows.map((r) => `<tr>${cols.map((c) => `<td>${fmt(r[c]).replace(/</g, "&lt;")}</td>`).join("")}</tr>`).join("") + `</table>`;
  } catch (err) {
    $("#timing").textContent = "";
    $("#result").innerHTML = `<div class="err">${String(err.message || err).replace(/</g, "&lt;")}</div>`;
  }
}

boot().catch((e) => { $("#status").innerHTML = `<span class="err">Could not start Relate: ${e}</span>`; console.error(e); });
