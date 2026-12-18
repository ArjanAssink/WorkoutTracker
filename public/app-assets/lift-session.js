/*
 * One lifting session, rendered the same way wherever it appears: the lifting log opens it in its
 * list, the Workouts page under a strength workout, the dashboard shows its evaluation in a card.
 *
 *   LiftSession.render(session, options)   facts, notes, the "Evaluate workout" button, every exercise
 *   LiftSession.evaluateControl(id, key)   the button and the panel it opens (fetched on first open)
 *   LiftSession.evaluation(ev)             the panel itself, from /api/lifts/evaluation
 *   LiftSession.card(ev, href)             the dashboard's short form
 *
 * Standalone, no build: it reads the page's colour roles (--series-1, --status-*) and scopes its
 * own rules under `.ls`, so it cannot restyle the page around it. Labels go in with textContent.
 */
(() => {
  "use strict";
  const CSS = `
.ls .facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px 20px; margin: 0 0 14px; }
.ls .facts dt { font-size: 11px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; font-weight: 600; }
.ls .facts dd { margin: 2px 0 0; font-variant-numeric: tabular-nums; } .ls .facts dd small { color: var(--text-muted); font-size: 12px; margin-left: 4px; } .ls .facts dd a { color: var(--series-1); }
.ls .sess-notes { white-space: pre-wrap; margin: 0 0 14px; padding: 8px 10px; border-left: 2px solid var(--axis); color: var(--text-secondary); font-size: 13px; }
.ls .ex-list { list-style: none; margin: 0; padding: 0; }
.ls .ss-group { list-style: none; border: 1px solid var(--axis); border-radius: 8px; margin: 8px 0; padding: 0 4px 2px; }
.ls .ss-group > .ex-list > .ex:first-child { border-top: 0; }
.ls .ss-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); padding: 8px 6px 0; }
.ls .ex-list > .ss-group + .ex { border-top: 0; }
.ls .ex { display: grid; grid-template-columns: 26px minmax(0, 1.3fr) minmax(0, 1.6fr) minmax(0, 1.1fr); gap: 4px 16px; padding: 10px 6px; border-top: 1px solid var(--border); border-radius: 6px; }
.ls .ex.target { background: var(--hover-wash); box-shadow: inset 3px 0 0 var(--series-1); }
.ls .ex .n { color: var(--text-muted); font-size: 12px; font-variant-numeric: tabular-nums; padding-top: 1px; }
.ls .ex .name { font-weight: 500; } .ls .ex .name small { display: block; font-weight: 400; color: var(--text-muted); font-size: 12px; }
.ls .ex .name a { color: inherit; text-decoration: none; } .ls .ex .name a:hover { color: var(--series-1); text-decoration: underline; }
.ls .sets { display: flex; flex-wrap: wrap; gap: 4px; align-content: flex-start; }
.ls .set { font-size: 12px; font-variant-numeric: tabular-nums; border: 1px solid var(--border); background: var(--surface-1); border-radius: 6px; padding: 2px 7px; white-space: nowrap; }
.ls .set.top { border-color: var(--series-1); }
.ls .set.assumed { color: var(--text-muted); border-style: dashed; }
.ls .set.sub { color: var(--text-secondary); background: var(--hover-wash); }
.ls .set sup { font-size: 9px; color: var(--text-muted); margin-left: 2px; }
.ls .ex .meta { font-size: 12px; color: var(--text-secondary); display: flex; flex-direction: column; gap: 2px; }
.ls .k { color: var(--text-muted); }
.ls .up { color: var(--status-good); } .ls .down { color: var(--status-bad); }
.ls .ex .ex-notes { grid-column: 2 / -1; font-size: 12px; color: var(--text-secondary); display: flex; flex-direction: column; gap: 2px; }
.ls .legend-line { margin-top: 12px; font-size: 12px; color: var(--text-muted); display: flex; gap: 6px 16px; flex-wrap: wrap; align-items: center; }
.ls .legend-line .set { font-size: 11px; }
.ls .sess-foot { margin-top: 12px; font-size: 12px; color: var(--text-muted); }
.ls .eval-btn { font: inherit; font-size: 13px; font-weight: 500; color: var(--series-1); background: var(--surface-1); border: 1px solid var(--series-1); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
.ls .eval-btn:hover { background: var(--hover-wash); } .ls .eval-btn:focus-visible { outline: 2px solid var(--series-1); outline-offset: 2px; }
.ls .eval-btn[aria-expanded="true"] { background: var(--series-1); color: #fff; }
.ls .eval-ctl { margin: 0 0 14px; }
.ls .eval { margin-top: 10px; border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; background: var(--surface-1); }
.ls .eval .loading, .ls .eval .err { font-size: 13px; color: var(--text-muted); } .ls .eval .err { color: var(--status-bad); }
.ls .eval-top { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; }
.ls .rating { display: inline-flex; align-items: baseline; gap: 8px; }
.ls .rating b { font-size: 22px; font-weight: 600; letter-spacing: -0.01em; }
.ls .rating .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; background: var(--text-muted); align-self: center; }
.ls .rating[data-r="excellent"] .dot, .ls .rating[data-r="good"] .dot { background: var(--status-good); }
.ls .rating[data-r="average"] .dot { background: var(--axis); }
.ls .rating[data-r="below"] .dot { background: var(--status-warn); } .ls .rating[data-r="poor"] .dot { background: var(--status-bad); }
.ls .counts { font-size: 12px; color: var(--text-secondary); } .ls .counts b { font-weight: 600; color: var(--text-primary); font-variant-numeric: tabular-nums; }
.ls .diag { margin: 10px 0 0; padding: 8px 10px; border-left: 3px solid var(--axis); font-size: 13px; }
.ls .diag[data-tone="good"] { border-left-color: var(--status-good); } .ls .diag[data-tone="caution"] { border-left-color: var(--status-warn); }
.ls .diag .why { display: block; color: var(--text-muted); font-size: 12px; margin-top: 2px; }
.ls .ctx { display: grid; grid-template-columns: repeat(auto-fit, minmax(115px, 1fr)); gap: 10px 20px; margin: 12px 0 0; }
.ls .ctx dt { font-size: 11px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; font-weight: 600; }
.ls .ctx dd { margin: 2px 0 0; font-variant-numeric: tabular-nums; } .ls .ctx dd small { display: block; color: var(--text-muted); font-size: 12px; }
.ls .eval h3 { font-size: 12px; font-weight: 600; color: var(--text-secondary); margin: 16px 0 6px; }
.ls .standouts { margin: 0; padding: 0 0 0 18px; font-size: 13px; } .ls .standouts li { margin: 2px 0; }
.ls .standouts li::marker { color: var(--text-muted); } .ls .standouts li.good::marker { color: var(--status-good); } .ls .standouts li.caution::marker { color: var(--status-bad); }
.ls .eval .scroll { overflow-x: auto; }
.ls .eval table { width: 100%; border-collapse: collapse; font-size: 12px; }
.ls .eval th, .ls .eval td { text-align: left; padding: 6px 12px 6px 0; border-bottom: 1px solid var(--border); vertical-align: top; }
.ls .eval th { font-size: 11px; font-weight: 600; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap; }
.ls .eval tbody tr:last-child td { border-bottom: 0; }
.ls .eval td.w { white-space: nowrap; font-variant-numeric: tabular-nums; } .ls .eval td.w small { display: block; color: var(--text-muted); }
.ls .eval td .lines { display: block; color: var(--text-secondary); margin-top: 3px; white-space: normal; max-width: 46ch; }
.ls .eval td .lines span { display: block; }
.ls .tag { display: inline-block; font-size: 11px; font-weight: 600; border-radius: 999px; padding: 1px 8px; border: 1px solid var(--border); white-space: nowrap; }
.ls .tag[data-o="record"], .ls .tag[data-o="up"] { color: var(--status-good); border-color: currentColor; }
.ls .tag[data-o="down"] { color: var(--status-bad); border-color: currentColor; }
.ls .tag[data-o="held"], .ls .tag[data-o="first"] { color: var(--text-secondary); }
.ls .eval .narrow { display: none; }
.ls .eval td.w .heavier { display: block; margin-top: 4px; color: var(--status-bad); }
.ls .blocks { font-size: 12px; color: var(--text-secondary); display: flex; flex-direction: column; gap: 2px; }
.ls .blocks .t { font-variant-numeric: tabular-nums; color: var(--text-primary); display: inline-block; min-width: 8.5em; }
/* The year's sessions as a dot plot: one dot per session, stacked in score bins, bands behind. */
.ls .dist { margin: 14px 0 0; container-type: inline-size; }
.ls .dist .plot { position: relative; margin: 0 6px; }
.ls .dist .band { position: absolute; top: 0; bottom: 0; border-left: 1px dashed var(--grid); }
.ls .dist .band:first-child { border-left: 0; }
.ls .dist .band.here { background: var(--hover-wash); }
.ls .dist .band-label { position: absolute; top: 2px; left: 4px; right: 0; font-size: 11px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ls .dist .band.here .band-label { color: var(--text-primary); font-weight: 600; }
.ls .dist .d { position: absolute; width: 14px; height: 14px; margin: 0 0 -3px -7px; display: flex; align-items: center; justify-content: center; border-radius: 50%; }
.ls .dist .d::after { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); }
.ls .dist a.d:hover::after, .ls .dist a.d:focus-visible::after { background: var(--text-primary); }
.ls .dist a.d:focus-visible { outline: 2px solid var(--series-1); outline-offset: 0; }
.ls .dist .d.me { z-index: 1; } .ls .dist .d.me::after { width: 11px; height: 11px; background: var(--series-1); box-shadow: 0 0 0 2px var(--surface-1); }
.ls .dist .axis { position: relative; height: 16px; margin: 0 6px; border-top: 1px solid var(--axis); }
.ls .dist .axis span { position: absolute; top: 2px; transform: translateX(-50%); font-size: 10px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.ls .dist .key { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--text-secondary); margin-top: 4px; }
.ls .dist .key i { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); margin-right: 5px; }
.ls .dist .key i.me { background: var(--series-1); width: 10px; height: 10px; vertical-align: -1px; }
.ls .dist .dist-tip { position: absolute; z-index: 2; pointer-events: none; transform: translate(-50%, calc(-100% - 6px)); background: var(--surface-1); border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; font-size: 12px; color: var(--text-primary); white-space: nowrap; box-shadow: 0 2px 8px rgba(0,0,0,.12); }
.ls .dist details { margin-top: 6px; font-size: 12px; } .ls .dist summary { cursor: pointer; color: var(--text-secondary); }
.ls .dist details table { width: auto; margin-top: 6px; }
.ls .dist .band-label .short { display: none; }
@container (max-width: 560px) { .ls .dist .band-label { left: 2px; font-size: 10px; letter-spacing: -0.01em; text-overflow: clip; } .ls .dist .band-label .full { display: none; } .ls .dist .band-label .short { display: inline; } }
.ls .eval-foot { margin-top: 10px; font-size: 12px; color: var(--text-muted); }
.ls.card-eval { display: flex; flex-direction: column; gap: 6px; }
.ls.card-eval .standouts { font-size: 12px; }
.ls.card-eval a.more { font-size: 12px; color: var(--series-1); }
@media (max-width: 760px) {
  .ls .ex { grid-template-columns: 22px minmax(0, 1fr); }
  .ls .ex .sets, .ls .ex .meta, .ls .ex .ex-notes { grid-column: 2; }
  .ls .ex .meta { flex-direction: row; flex-wrap: wrap; gap: 2px 12px; }
  .ls .eval .wide { display: none; }
  .ls .eval .narrow { display: inline; }
  /* One card per lift: the name and today's sets across, the four windows as a labelled 2×2 grid. */
  .ls .eval table, .ls .eval tbody, .ls .eval td { display: block; }
  .ls .eval thead { display: none; }
  .ls .eval tbody tr { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px 14px; padding: 10px 0; border-bottom: 1px solid var(--border); }
  .ls .eval tbody tr:last-child { border-bottom: 0; }
  .ls .eval td { padding: 0; border: 0; min-width: 0; overflow-wrap: anywhere; }
  .ls .eval td:first-child { grid-column: 1 / -1; }
  .ls .eval td.w { white-space: normal; }
  .ls .eval td.w::before { content: attr(data-label); display: block; font-size: 10px; font-weight: 600; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 1px; }
  .ls .eval td .lines { max-width: none; }
}`;
  function ensureStyle() {
    if (document.getElementById("lift-session-css")) return;
    const s = document.createElement("style"); s.id = "lift-session-css"; s.textContent = CSS; document.head.append(s);
  }

  function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (v === undefined || v === null || v === false) continue; if (k === "class") e.className = v; else if (k === "text") e.textContent = v; else e.setAttribute(k, v === true ? "" : v); }
    for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
    return e;
  }
  const fmtDate = (iso, opts) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: "UTC" });
  const monthYear = (iso) => fmtDate(iso, { month: "short", year: "numeric" });
  const kg = (v) => (v === "bw" ? "BW" : v === undefined ? "" : `${Math.round(v * 100) / 100}`);
  // The load carries its unit so "5 kg × 20" can never be read as five reps of twenty; BW stands alone.
  const loadText = (v) => (v === "bw" ? "BW" : `${kg(v)} kg`);
  const setText = (s) => (s.kg === undefined ? `${s.reps}` : `${loadText(s.kg)} × ${s.reps}`);
  /* Evaluation sets carry 0 for "no load": they read as reps alone. */
  const plainText = (s) => (s.kg ? `${loadText(s.kg)} × ${s.reps}` : `${s.reps} reps`);
  const tonnes = (v) => (v >= 10000 ? `${(v / 1000).toFixed(0)} t` : v >= 1000 ? `${(v / 1000).toFixed(1)} t` : `${Math.round(v)} kg`);
  function duration(seconds) { const total = Math.round(seconds / 60), h = Math.floor(total / 60), m = total % 60; return h === 0 ? `${m} min` : `${h}h ${String(m).padStart(2, "0")}`; }
  const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
  const loadOf = (t) => (t ? (t.kg === "bw" ? 0 : t.kg) : undefined);
  const signed = (n) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n)}`;

  /* ---- the session ---- */
  function render(s, opts = {}) {
    ensureStyle();
    const { recordings = [], lastTime, targetLift, apiKey, evaluateOpen = false, historyLinks = true } = opts;
    const wrap = el("div", { class: "ls" });
    const facts = el("dl", { class: "facts" });
    const fact = (k, v, small) => facts.append(el("div", {}, el("dt", { text: k }), el("dd", {}, v, small ? el("small", { text: small }) : null)));
    fact("Exercises", `${s.totals.exercises}`); fact("Working sets", `${s.totals.sets}`, `${s.totals.reps} reps`);
    if (s.totals.volumeKg) fact("Volume", tonnes(s.totals.volumeKg), "external load");
    for (const rec of recordings) {
      const d = duration(rec.durationSeconds);
      const v = historyLinks ? el("a", { href: `/api/history#${encodeURIComponent(rec.id)}`, text: d }) : d;
      fact("Watch recording", v, `${new Date(rec.startedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}${rec.averageHeartRate ? ` · avg ${Math.round(rec.averageHeartRate)} bpm` : ""}${rec.effort ? ` · effort ${rec.effort}` : ""}`);
    }
    wrap.append(facts);
    if (s.notes.length) wrap.append(el("p", { class: "sess-notes", text: s.notes.join("\n") }));
    if (apiKey) wrap.append(evaluateControl(s.id, apiKey, { open: evaluateOpen }));

    const ol = el("ol", { class: "ex-list" });
    s.exercises.forEach((e, i) => {
      const top = e.top, last = lastTime ? lastTime(s, e) : undefined, lastTop = last?.top;
      const isTarget = targetLift && e.lift.slug === targetLift;
      // Main lifts link to their chart on the Strength page; accessories are not charted there.
      const name = el("div", { class: "name", title: [e.sourceFile, e.sourceCells].filter(Boolean).join(" — ") },
        e.lift.family !== "other" && e.lift.slug !== "assisted-pull-up" ? el("a", { href: `/api/strength?lift=${encodeURIComponent(e.lift.slug)}`, title: `${e.lift.label} on the Strength page`, text: e.exercise }) : e.exercise);
      const sub = [e.lift.label !== e.exercise ? e.lift.label : "", e.variant ? `notch ${e.variant}` : ""].filter(Boolean).join(" · ");
      if (sub) name.append(el("small", { text: sub }));
      // Sets as chips, the top set outlined; prescribed-only sets dashed, flags as superscripts.
      const sets = el("div", { class: "sets", "aria-label": "Sets" });
      let topMarked = false;
      for (const x of e.sets) {
        const flags = [x.restPause ? "rp" : "", x.myo ? "myo" : "", x.uncertain ? "?" : ""].filter(Boolean).join(" ");
        const isTop = !topMarked && top && !x.assumed && x.kg === top.kg && x.reps === top.reps;
        if (isTop) topMarked = true;
        const chip = el("span", { class: `set${isTop ? " top" : ""}${x.assumed ? " assumed" : ""}${x.restPause || x.myo ? " sub" : ""}`, title: x.assumed ? "Prescribed by the program, not written down" : x.restPause ? "Rest-pause mini-set" : x.myo ? "Myo-rep match set" : x.uncertain ? "Written with ~ or ? — not sure" : isTop ? "Top set" : null }, setText(x));
        if (flags) chip.append(el("sup", { text: flags }));
        sets.append(chip);
      }
      if (!e.sets.length) sets.append(el("span", { class: "set assumed", text: e.written ?? "no sets written" }));
      const meta = el("div", { class: "meta" });
      const line = (k, v, cls) => meta.append(el("span", {}, el("span", { class: "k", text: `${k} ` }), el("span", { class: cls, text: v })));
      // The top set is the one implying the highest 1RM, as on the Strength page; a bodyweight lift's is added load.
      if (top?.e1rm !== undefined) {
        const added = top.loadKg !== undefined;
        const value = `${added ? (top.e1rm < 0 ? "−" : "+") : ""}${Math.abs(top.e1rm).toFixed(1)} kg`;
        const how = top.estimator === "personal" ? "your rep curve" : "Wendler";
        meta.append(el("span", { title: `From ${setText(top)}${e.rir ? ` read as ${top.reps + e.rir} reps (${e.rir} RIR)` : ""}, ${how}${added ? "; added load, body excluded" : ""}` },
          el("span", { class: "k", text: "e1RM " }), el("span", { text: value }), el("span", { class: "k", text: ` · ${how}` })));
      }
      if (e.rir !== undefined) line("RIR", `${e.rir}`);
      if (e.volumeKg) line("Volume", `${Math.round(e.volumeKg)} kg`);
      if (last) {
        // Compared on the estimated 1RM where both have one: more reps at a little less weight can be progress.
        const both = top?.e1rm !== undefined && lastTop?.e1rm !== undefined;
        const a = both ? top.e1rm : loadOf(top), b = both ? lastTop.e1rm : loadOf(lastTop);
        let cls = "", arrow = "";
        if (a !== undefined && b !== undefined) { const d = Math.round((a - b) * 10) / 10; if (d > 0 || (d === 0 && !both && top.reps > lastTop.reps)) { cls = "up"; arrow = " ▲"; } else if (d < 0 || (d === 0 && !both && top.reps < lastTop.reps)) { cls = "down"; arrow = " ▼"; } else arrow = " ="; }
        line("Last time", `${lastTop ? setText(lastTop) : last.sets.map(setText).join(", ")}${arrow}`, cls);
      }
      const notes = el("div", { class: "ex-notes" });
      const note = (k, v) => notes.append(el("span", {}, k ? el("span", { class: "k", text: `${k}: ` }) : null, v));
      if (e.replaced) note("Instead of", e.replaced);
      if (e.goal) note("Goal", e.goal);
      for (const n of e.notes) note("", n);
      if (e.written) note("As written", e.written);
      const item = el("li", { class: `ex${isTarget ? " target" : ""}`, "data-lift": e.lift.slug },
        el("span", { class: "n", text: `${i + 1}` }), name, sets, meta, notes.childElementCount ? notes : null);
      // A superset is boxed as the log boxes it: consecutive exercises sharing a letter, one frame.
      const prevE = s.exercises[i - 1];
      if (e.superset && prevE?.superset === e.superset) ol.lastElementChild.querySelector("ol").append(item);
      else if (e.superset) {
        const members = s.exercises.filter((x) => x.superset === e.superset).length;
        ol.append(el("li", { class: "ss-group", "aria-label": `Superset ${e.superset}` },
          el("div", { class: "ss-label", text: `Superset ${e.superset} · ${members} exercises, done back to back` }), el("ol", { class: "ex-list" }, item)));
      } else ol.append(item);
    });
    wrap.append(ol);
    wrap.append(el("div", { class: "legend-line" },
      el("span", { class: "set top", text: "100 kg × 5" }), "top set — the highest estimated 1RM",
      el("span", { class: "set assumed", text: "100 kg × 5" }), "prescribed, not written",
      el("span", { class: "set sub" }, "40 kg × 5", el("sup", { text: "rp" })), "rest-pause / myo",
      lastTime ? el("span", { text: "▲ ▼ the top set's e1RM against the previous session of the same name" }) : null));
    if (s.sourceFile) wrap.append(el("div", { class: "sess-foot", text: `From ${s.sourceFile} — hover an exercise for its cells.` }));
    return wrap;
  }

  /* ---- the evaluation ---- */
  const cache = new Map();
  function fetchEvaluation(id, apiKey) {
    const key = id ?? "";
    if (!cache.has(key)) {
      cache.set(key, fetch(`/api/lifts/evaluation${id ? `?session=${encodeURIComponent(id)}` : ""}`, { headers: { "x-api-key": apiKey } })
        .then(async (r) => { if (!r.ok) throw new Error(r.status === 404 ? "No such session" : `${r.status} ${r.statusText}`); return r.json(); })
        .catch((e) => { cache.delete(key); throw e; }));
    }
    return cache.get(key);
  }

  function evaluateControl(id, apiKey, { open = false } = {}) {
    ensureStyle();
    const host = el("div", { class: "eval-ctl" });
    const panelId = `eval-${id.replace(/[^a-z0-9-]/gi, "")}-${Math.random().toString(36).slice(2, 7)}`;
    const btn = el("button", { class: "eval-btn", type: "button", "aria-expanded": "false", "aria-controls": panelId, text: "Evaluate workout" });
    const panel = el("div", { class: "eval", id: panelId, role: "region", "aria-label": "Evaluation of this session", hidden: true });
    let loaded = false;
    const show = async () => {
      btn.setAttribute("aria-expanded", "true"); panel.hidden = false;
      if (loaded) return;
      panel.replaceChildren(el("div", { class: "loading", text: "Comparing with every earlier session…" }));
      try { const ev = await fetchEvaluation(id, apiKey); panel.replaceChildren(...evaluation(ev).childNodes); loaded = true; }
      catch (e) { panel.replaceChildren(el("div", { class: "err", text: `Could not evaluate: ${e.message}` })); }
    };
    btn.onclick = () => { if (btn.getAttribute("aria-expanded") === "true") { btn.setAttribute("aria-expanded", "false"); panel.hidden = true; } else show(); };
    host.append(btn, panel);
    if (open) show();
    return host;
  }

  const OUTCOME = { record: "Record", up: "Up", held: "Held", down: "Down", first: "First time" };
  const WINDOW = { "6m": "6 months", "12m": "12 months", all: "all time" };
  function outcomeTag(e) {
    const text = e.record ? (e.record === "all" ? "All-time record" : `Best in ${WINDOW[e.record]}`) : e.matchedBest ? "Matched best" : e.nearBest ? "Near best" : OUTCOME[e.outcome];
    return el("span", { class: "tag", "data-o": e.outcome, text });
  }
  function rating(ev) {
    if (!ev.rating) return el("span", { class: "rating", "data-r": "none" }, el("b", { text: "No rating" }));
    const r = ev.rating;
    const how = r.percentile !== undefined ? `Better than ${r.percentile}% of your ${r.against} sessions in the year before` : "Too few earlier sessions to compare with: read from the score itself";
    return el("span", { class: "rating", "data-r": r.key, title: `${how}. Score ${r.score} on a −2 … +2 scale (the mean of the per-lift outcomes).` }, el("span", { class: "dot", "aria-hidden": "true" }), el("b", { text: r.label }),
      r.percentile !== undefined ? el("span", { class: "counts", text: `better than ${r.percentile}% of the year before` }) : null);
  }
  function counts(ev) {
    const c = ev.rating?.counts; if (!c) return null;
    const span = el("span", { class: "counts" });
    const parts = [["record", c.record === 1 ? "record" : "records"], ["up", "up"], ["held", "held"], ["down", "down"], ["first", "first time"]].filter(([k]) => c[k]);
    parts.forEach(([k, w], i) => { if (i) span.append(" · "); span.append(el("b", { text: `${c[k]}` }), ` ${w}`); });
    return span;
  }
  function diagnosis(ev) {
    const d = ev.diagnosis;
    return el("p", { class: "diag", "data-tone": d.tone }, d.headline, d.because.length ? el("span", { class: "why", text: d.because.join(" · ") }) : null);
  }

  /* A window's cell: the best at today's weight with its date and the gap, or the nearest weight and what it predicts. */
  const SHORT = { "6m": "6 m", "12m": "12 m" };
  /* The other way round: a heavier weight done for at least today's reps. */
  function heavierLine(td, w) {
    const h = w.heavierForReps; if (!h) return;
    td.append(el("span", { class: "heavier", title: `Heavier than today (+${kg(h.kgDelta)} kg) for at least as many reps`, text: `▲ ${plainText(h)}` }));
    td.append(el("small", { text: `heavier · ${monthYear(h.date)}` }));
  }
  const bestOf = (w) => w.bestReps ?? w.nearest;
  const WINDOW_LABEL = { last: "Last time", "6m": "Best · 6 m", "12m": "Best · 12 m", all: "Best · all time" };
  function windowCell(e, w, narrower) {
    const td = el("td", { class: "w", "data-label": WINDOW_LABEL[w.window] });
    if (!w.times) { td.append(el("span", { class: "k", text: "—" })); return td; }
    // A wider window whose best is the narrower one's says nothing new.
    const a = bestOf(w), b = narrower && bestOf(narrower);
    const same = (x, y) => (!x && !y) || (x && y && x.date === y.date && x.kg === y.kg && x.reps === y.reps);
    if (a && b && same(a, b) && same(w.heavierForReps, narrower.heavierForReps)) { td.append(el("span", { class: "k", text: `same as ${SHORT[narrower.window]}` })); return td; }
    if (w.window === "last") {
      const atWeight = (w.sets ?? []).filter((s) => Math.abs(s.kg - e.workingKg) < 0.01);
      const shown = atWeight.length ? atWeight : w.sets ?? [];
      td.append(shown.map(plainText).join(", "));
      const delta = w.repDelta !== undefined ? w.repDelta : undefined;
      if (delta !== undefined) td.append(" ", el("span", { class: delta > 0 ? "up" : delta < 0 ? "down" : "k", text: signed(delta) }));
      if (w.nearest?.expectedReps !== undefined) td.append(el("small", { text: `≈${Math.round(w.nearest.expectedReps)} expected at ${kg(e.workingKg)}` }));
      td.append(el("small", { text: fmtDate(w.date, { day: "numeric", month: "short", year: "numeric" }) }));
      heavierLine(td, w);
      return td;
    }
    if (w.bestReps) {
      td.append(plainText(w.bestReps), " ", el("span", { class: w.repDelta > 0 ? "up" : w.repDelta < 0 ? "down" : "k", text: signed(w.repDelta) }));
      td.append(el("small", { text: `${monthYear(w.bestReps.date)}${w.bestReps.source === "pr-log" ? " · PR log" : ""}` }));
    } else if (w.nearest) {
      td.append(plainText(w.nearest));
      td.append(el("small", { text: `nearest weight · ${monthYear(w.nearest.date)}` }));
      if (w.nearest.expectedReps !== undefined) td.append(el("small", { text: `≈${Math.round(w.nearest.expectedReps)} expected at ${kg(e.workingKg)}` }));
    }
    heavierLine(td, w);
    return td;
  }

  // Where this session sits among the year before: a dot plot of their scores, stacked in bins
  // of 0.1, over the rating bands, this session in the series colour. Every value is also in the
  // table under it; a dot opens that session.
  const SHORT_BAND = { poor: "Poor", below: "Below", average: "Avg", good: "Good", excellent: "Top" };
  const SCORE_MIN = -2, SCORE_MAX = 2, BIN = 0.1, STEP = 9;
  const scoreText = (x) => (x > 0 ? `+${x}` : x < 0 ? `−${Math.abs(x)}` : "0");
  function distribution(ev) {
    const d = ev.distribution, me = ev.rating.score;
    const lo = Math.min(SCORE_MIN, d.sessions[0].score, me), hi = Math.max(SCORE_MAX, d.sessions[d.sessions.length - 1].score, me);
    const pct = (x) => `${(((x - lo) / (hi - lo)) * 100).toFixed(2)}%`;
    const stacks = new Map();
    const place = (x) => { const b = Math.round(x / BIN); const n = stacks.get(b) ?? 0; stacks.set(b, n + 1); return { left: pct(Math.min(hi, Math.max(lo, b * BIN))), bottom: n * STEP }; };
    const bandOf = (x) => d.bands.find((b) => x >= b.from && x <= b.to) ?? (x < d.bands[0].from ? d.bands[0] : d.bands[d.bands.length - 1]);
    const here = bandOf(me);
    const describe = (s) => `${fmtDate(s.date, { weekday: "short", day: "numeric", month: "short", year: "numeric" })} · ${bandOf(s.score).label} · ${scoreText(s.score)}`;
    const href = (s) => `/api/log?session=${encodeURIComponent(s.id)}&evaluate=1`;

    const dots = d.sessions.map((s) => ({ s, at: place(s.score) }));
    const mine = place(me);
    const LABEL = 20, height = LABEL + Math.max(...stacks.values()) * STEP + 6;

    const plot = el("div", { class: "plot", style: `height:${height}px` });
    for (const b of d.bands) {
      const from = Math.max(lo, b.from), to = Math.min(hi, b.to);
      plot.append(el("div", { class: `band${b === here ? " here" : ""}`, style: `left:${pct(from)};width:calc(${pct(to)} - ${pct(from)})` },
        el("span", { class: "band-label", title: b.label }, el("span", { class: "full", text: b.label }), el("span", { class: "short", text: SHORT_BAND[b.key] }))));
    }
    const tip = el("div", { class: "dist-tip", hidden: true });
    const hover = (node, text) => {
      // Centred over the dot, kept inside the plot so it never runs off a phone's edge.
      const show = () => {
        tip.textContent = text; tip.hidden = false;
        const half = tip.offsetWidth / 2, centre = node.offsetLeft + node.offsetWidth / 2;
        tip.style.left = `${Math.min(Math.max(centre, half), plot.clientWidth - half)}px`; tip.style.top = `${node.offsetTop}px`;
      };
      node.addEventListener("pointerenter", show); node.addEventListener("focus", show);
      node.addEventListener("pointerleave", () => { tip.hidden = true; }); node.addEventListener("blur", () => { tip.hidden = true; });
    };
    for (const { s, at } of dots) {
      const a = el("a", { class: "d", href: href(s), style: `left:${at.left};bottom:${at.bottom}px`, "aria-label": describe(s) });
      hover(a, describe(s));
      plot.append(a);
    }
    const meText = `This session · ${ev.rating.label} · ${scoreText(me)}`;
    const meDot = el("span", { class: "d me", role: "img", "aria-label": meText, style: `left:${mine.left};bottom:${mine.bottom}px` });
    hover(meDot, meText);
    plot.append(meDot, tip);

    const axis = el("div", { class: "axis", "aria-hidden": "true" });
    for (let x = Math.ceil(lo); x <= Math.floor(hi); x++) axis.append(el("span", { style: `left:${pct(x)}`, text: scoreText(x) }));

    const key = el("div", { class: "key" },
      el("span", {}, el("i", { class: "me" }), `This session (${scoreText(me)})`),
      el("span", {}, el("i"), `${d.sessions.length} sessions of the year before; click one to open it`));

    const rows = [...d.sessions].sort((a, b) => b.date.localeCompare(a.date));
    const table = el("table", {},
      el("thead", {}, el("tr", {}, el("th", { text: "Date" }), el("th", { text: "Score" }), el("th", { text: "Rating" }))),
      el("tbody", {}, ...rows.map((s) => el("tr", {},
        el("td", {}, el("a", { href: href(s), text: fmtDate(s.date, { day: "numeric", month: "short", year: "numeric" }) })),
        el("td", { class: "w", text: scoreText(s.score) }), el("td", { text: bandOf(s.score).label })))));

    return el("div", { class: "dist" },
      el("h3", { text: "Against the year before" }),
      el("div", { role: "group", "aria-label": `Session scores of the year before on a −2 to +2 scale; this session ${scoreText(me)}, ${ev.rating.label}` }, plot, axis),
      key,
      el("details", {}, el("summary", { text: "Every session in the chart" }), table));
  }

  function evaluation(ev) {
    ensureStyle();
    const root = el("div");
    root.append(el("div", { class: "eval-top" }, rating(ev), counts(ev)));
    if (ev.distribution && ev.rating) root.append(distribution(ev));
    root.append(diagnosis(ev));

    // Context: what the watch and the notes say about how the session was done.
    const c = ev.context, t = c.typical;
    const ctx = el("dl", { class: "ctx" });
    const item = (k, v, small) => ctx.append(el("div", {}, el("dt", { text: k }), el("dd", {}, v, small ? el("small", { text: small }) : null)));
    if (c.durationSeconds) item("Duration", duration(c.durationSeconds), t?.durationSeconds ? `usual ${duration(t.durationSeconds)}` : null);
    else if (c.loggedSeconds) item("Duration (log)", duration(c.loggedSeconds), "last time stamp in the notes");
    if (c.averageHeartRate) item("Avg heart rate", `${Math.round(c.averageHeartRate)} bpm`, t?.averageHeartRate ? `usual ${t.averageHeartRate} bpm` : null);
    if (c.effort !== undefined) item("Effort", `${c.effort}`, t?.effort !== undefined ? `usual ${t.effort}` : null);
    if (c.recovery) item("Recovery that morning", { above: "Above usual", usual: "Usual", below: "Below usual" }[c.recovery]);
    if (ctx.childElementCount) root.append(ctx);
    if (t) root.append(el("div", { class: "eval-foot", text: `“Usual” is the median of ${t.sessions} recordings: ${t.basis}.` }));

    if (ev.standouts.length) {
      root.append(el("h3", { text: "Standouts" }));
      root.append(el("ul", { class: "standouts" }, ...ev.standouts.map((s) => el("li", { class: s.tone, text: `${s.exercise} — ${s.headline}` }))));
    }

    // Every lift, every window.
    root.append(el("h3", { text: "Every lift against its history" }));
    const thead = el("thead", {}, el("tr", {}, el("th", { text: "Exercise · today" }), el("th", { text: "Last time" }), el("th", { text: "Best · 6 m" }), el("th", { text: "Best · 12 m" }), el("th", { text: "Best · all time" }), el("th", { class: "wide", text: "Verdict" })));
    const body = el("tbody");
    for (const e of ev.exercises) {
      const first = el("td", {}, el("b", { text: e.exercise }), e.weight > 1 ? el("span", { class: "k", title: `Counts ${e.weight}× in the rating`, text: " · main lift" }) : null, e.variant ? el("span", { class: "k", text: ` · notch ${e.variant}` }) : null, el("span", { class: "narrow" }, " ", outcomeTag(e)));
      const atWeight = e.sets.filter((s) => Math.abs(s.kg - e.workingKg) < 0.01).map((s) => s.reps);
      first.append(el("span", { class: "lines" }, el("span", { text: `${e.workingKg ? `${kg(e.workingKg)} kg × ` : ""}${atWeight.join(", ")}${atWeight.length > 1 ? ` (${e.totalReps} reps)` : ""}${!e.workingKg ? " reps" : ""}` }),
        ...e.notes.map((n) => el("span", { class: "k", text: n })),
        e.blockSeconds !== undefined ? el("span", { class: "k", text: `Block took ${duration(e.blockSeconds)}${e.lastBlockSeconds !== undefined ? `, ${duration(e.lastBlockSeconds)} last time` : ""}` }) : null));
      const [last, six, twelve, all] = e.windows;
      body.append(el("tr", {}, first, windowCell(e, last), windowCell(e, six), windowCell(e, twelve, six), windowCell(e, all, twelve.times ? twelve : six), el("td", { class: "wide" }, outcomeTag(e))));
    }
    root.append(el("div", { class: "scroll" }, el("table", {}, thead, body)));

    // The session's blocks, from the elapsed-time stamps in the notes.
    const blocks = c.blocks.filter((b) => b.toSeconds !== undefined || c.durationSeconds);
    if (blocks.length) {
      root.append(el("h3", { text: "Time per block" }));
      root.append(el("div", { class: "blocks" }, ...blocks.map((b) => {
        const end = b.toSeconds ?? c.durationSeconds;
        return el("span", {}, el("span", { class: "t", text: `${clock(b.fromSeconds)}–${b.toSeconds !== undefined ? clock(end) : "end"}` }), `${duration(end - b.fromSeconds)}${b.toSeconds === undefined ? " (to the watch's end)" : ""} · ${b.exercises.join(", ")}`);
      })));
    }
    root.append(el("div", { class: "eval-foot", text: "Compared as done: reps at the same weight first, then the estimated 1RM from the written sets. Reps in reserve are mentioned, not added. Each notch is its own lift; accessories match by name. In the rating a main lift counts three times an accessory, and one within 3% of its 12-month best counts as up." }));
    return root;
  }

  /* The dashboard's short form: rating, diagnosis, standouts, a link to the full view. */
  function card(ev, href) {
    ensureStyle();
    const root = el("div", { class: "ls card-eval" });
    root.append(el("div", { class: "eval-top" }, rating(ev), counts(ev)));
    root.append(diagnosis(ev));
    if (ev.standouts.length) root.append(el("ul", { class: "standouts" }, ...ev.standouts.slice(0, 4).map((s) => el("li", { class: s.tone, text: `${s.exercise} — ${s.headline}` }))));
    if (href) root.append(el("a", { class: "more", href, text: "Every lift against its history →" }));
    return root;
  }

  window.LiftSession = { render, evaluateControl, evaluation: (ev) => { const w = el("div", { class: "ls" }, el("div", { class: "eval" })); w.firstChild.append(...evaluation(ev).childNodes); return w; }, card, fetchEvaluation };
})();
