import { topSet, type Estimator, type LiftFamily } from "./strength.js";

/**
 * Lifting sessions, rebuilt from the `set` rows. A row is one exercise of one session as it
 * was written in a workbook; a session is every row that shares a date, program and session
 * label. This is what the training log page lists and opens.
 *
 * A session's id is its date — one logged session per day so far — with the session label
 * appended only when two sessions share a day, so a link stays as short as `2026-01-31`
 * and still resolves if a second session ever lands on the same date.
 */

/** One logged set as the importers write it (`LoggedSet` in `ingest/blockLog.ts`). */
export interface SessionSet {
  kg?: number | "bw";
  reps: number;
  uncertain?: boolean;
  myo?: boolean;
  assumed?: boolean;
  restPause?: boolean;
}

/** The fields of a stored `set` row this module reads. */
export interface SetRow {
  date: string;
  program: string;
  session: string;
  exercise: string;
  variant?: string;
  lift: string;
  family: LiftFamily;
  label: string;
  rowKg?: number;
  rir?: number;
  superset?: string;
  /** JSON-encoded `SessionSet[]`. */
  sets: string;
  notes?: string;
  source: string;
  sourceFile?: string;
  sourceCells?: string;
}

export interface SessionExercise {
  /** The name as written in the sheet. */
  exercise: string;
  lift: { slug: string; family: LiftFamily; label: string };
  variant?: string;
  rir?: number;
  rowKg?: number;
  /** "A", "B", …: the exercises sharing a letter were done as a superset. */
  superset?: string;
  sets: SessionSet[];
  /**
   * The set that implies the highest one-rep max — five reps beat a slightly heavier warm-up single.
   * Counted as reps + the row's RIR, like the Strength page. `e1rm` is added load for a
   * bodyweight lift. Where the Strength page charts this lift and session, its numbers are
   * used (`applyStrengthPoints`); otherwise Wendler over the sets as written.
   */
  top?: SessionTop;
  /** Σ kg × reps over the written sets with a numeric load: external load only. */
  volumeKg: number;
  reps: number;
  /** What the sheet's result cell said, when the importer kept it ("written: 19,5,3"). */
  written?: string;
  /** The exercise this one replaced that day ("instead of: …"). */
  replaced?: string;
  goal?: string;
  notes: string[];
  sourceFile?: string;
  sourceCells?: string;
}

export interface SessionTop {
  kg: number | "bw";
  reps: number;
  e1rm?: number;
  estimator?: Estimator;
  /** Bodyweight lifts: body plus the added load the estimate was made on. */
  loadKg?: number;
}

export interface LiftSession {
  id: string;
  date: string;
  program: string;
  /** The session's name without its week: "Day 2", "Extra", or the name the sheet gives it. */
  title: string;
  /** The label as stored ("Week 3 · Day 2"). */
  label: string;
  /** The week of the program, from the sheet, or counted from the program's first session. */
  week?: number;
  weekDerived?: boolean;
  source: string;
  sourceFile?: string;
  exercises: SessionExercise[];
  /** Notes about the session as a whole, once each. */
  notes: string[];
  totals: { exercises: number; sets: number; reps: number; volumeKg: number };
}

const WEEK_LABEL = /^Week (\d+) · (.+)$/;

/** "Week 3 · Day 2" → week 3, "Day 2"; "Week 6 · extra 1" → "Extra"; a named session stays. */
export function splitSessionLabel(label: string): { title: string; week?: number } {
  const m = WEEK_LABEL.exec(label.trim());
  if (!m) return { title: label.trim() };
  const rest = m[2]!.trim();
  return { title: /^extra\b/i.test(rest) ? "Extra" : rest, week: Number(m[1]) };
}

/**
 * Excel stores a typed `24:30` as a fraction of a day (1.0208333…), and the block log's
 * note cells came through as that number. A leading decimal that is a whole number of
 * minutes as a day fraction is turned back into what was typed — every such note in the
 * log is (`1.25` is 30:00). Any other number is left alone.
 */
export function restoreExcelTime(text: string): string {
  return text.replace(/^(\d+\.\d+)(?=\s|$)/, (raw) => {
    const exact = Number(raw) * 24 * 60, minutes = Math.round(exact);
    if (Math.abs(exact - minutes) > 1e-6) return raw;
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
  });
}

/** The importers join what they know about a row with " | " and a prefix per kind. */
export function parseRowNotes(notes: string | undefined): { written?: string; replaced?: string; goal?: string; session: string[]; notes: string[] } {
  const out: { written?: string; replaced?: string; goal?: string; session: string[]; notes: string[] } = { session: [], notes: [] };
  if (!notes?.trim()) return out;
  for (const raw of notes.split(" | ")) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(written|instead of|goal|session):\s*(.*)$/i.exec(part);
    const kind = m?.[1]?.toLowerCase(), value = m?.[2]?.trim() ?? "";
    if (kind === "written") out.written = value;
    else if (kind === "instead of") out.replaced = value;
    else if (kind === "goal") out.goal = value;
    else if (kind === "session") { if (value) out.session.push(value); }
    else out.notes.push(restoreExcelTime(part));
  }
  return out;
}

/** The sheet row of the row's exercise cell (`Sheet1!B12 exercise` → 12), for ordering. */
function sheetRow(cells: string | undefined): number {
  const m = /![A-Z]+(\d+)(?::[A-Z]+\d+)? exercise\b/.exec(cells ?? "");
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

function parseSets(json: string): SessionSet[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? (value as SessionSet[]).filter((s) => s && typeof s.reps === "number") : [];
  } catch {
    return [];
  }
}

function weight(kg: number | "bw" | undefined): number {
  return typeof kg === "number" ? kg : kg === "bw" ? 0 : -1;
}

/**
 * The session's best set by estimated 1RM over what was written — not prescribed-only, not a
 * rest-pause or myo mini-set. Bodyweight sets have no load to estimate from, so a row of them
 * falls back to the most reps.
 */
export function bestSet(sets: readonly SessionSet[], rir: number | undefined): SessionTop | undefined {
  const done = sets.filter((s) => !s.assumed && !s.restPause && !s.myo);
  const loaded = done.filter((s): s is SessionSet & { kg: number } => typeof s.kg === "number" && s.kg > 0);
  const best = topSet(loaded, rir, undefined);
  if (best) return { kg: best.set.kg, reps: best.set.reps, e1rm: best.e1rm, estimator: best.estimator };
  let top: SessionSet | undefined;
  for (const s of done) {
    if (s.kg === undefined) continue;
    if (!top || weight(s.kg) > weight(top.kg) || (weight(s.kg) === weight(top.kg) && s.reps > top.reps)) top = s;
  }
  return top && top.kg !== undefined ? { kg: top.kg, reps: top.reps } : undefined;
}

function buildExercise(row: SetRow): { exercise: SessionExercise; sessionNotes: string[] } {
  const sets = parseSets(row.sets);
  const done = sets.filter((s) => !s.assumed);
  const top = bestSet(sets, row.rir);
  const notes = parseRowNotes(row.notes);
  const volume = done.reduce((n, s) => n + (typeof s.kg === "number" ? s.kg * s.reps : 0), 0);
  return {
    exercise: {
      exercise: row.exercise,
      lift: { slug: row.lift, family: row.family, label: row.label },
      ...(row.variant ? { variant: row.variant } : {}),
      ...(row.rir !== undefined ? { rir: row.rir } : {}),
      ...(row.rowKg !== undefined ? { rowKg: row.rowKg } : {}),
      ...(row.superset ? { superset: row.superset } : {}),
      sets,
      ...(top ? { top } : {}),
      volumeKg: Math.round(volume * 10) / 10,
      reps: done.reduce((n, s) => n + s.reps, 0),
      ...(notes.written ? { written: notes.written } : {}),
      ...(notes.replaced ? { replaced: notes.replaced } : {}),
      ...(notes.goal ? { goal: notes.goal } : {}),
      notes: notes.notes,
      ...(row.sourceFile ? { sourceFile: row.sourceFile } : {}),
      ...(row.sourceCells ? { sourceCells: row.sourceCells } : {}),
    },
    sessionNotes: notes.session,
  };
}

/** Monday of the ISO week a date falls in, as epoch days. */
function mondayOf(date: string): number {
  const t = Date.parse(`${date}T00:00:00Z`) / 86_400_000;
  const weekday = (new Date(t * 86_400_000).getUTCDay() + 6) % 7;
  return t - weekday;
}

/** Every session in the rows, newest first. */
export function buildSessions(rows: readonly SetRow[]): LiftSession[] {
  const groups = new Map<string, SetRow[]>();
  for (const r of rows) {
    const key = `${r.date}|${r.program}|${r.session}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
  }

  // For programs whose sheet names no week, count weeks from the program's first session.
  const firstMonday = new Map<string, number>();
  for (const r of rows) {
    const m = mondayOf(r.date);
    if (!firstMonday.has(r.program) || m < firstMonday.get(r.program)!) firstMonday.set(r.program, m);
  }

  const perDay = new Map<string, number>();
  for (const key of groups.keys()) { const d = key.slice(0, 10); perDay.set(d, (perDay.get(d) ?? 0) + 1); }

  const sessions: LiftSession[] = [];
  for (const list of groups.values()) {
    const first = list[0]!;
    const ordered = [...list].sort((a, b) => sheetRow(a.sourceCells) - sheetRow(b.sourceCells) || a.exercise.localeCompare(b.exercise));
    const built = ordered.map(buildExercise);
    const exercises = built.map((b) => b.exercise);
    const notes = [...new Set(built.flatMap((b) => b.sessionNotes))];
    const { title, week } = splitSessionLabel(first.session);
    const derivedWeek = week === undefined ? Math.floor((mondayOf(first.date) - firstMonday.get(first.program)!) / 7) + 1 : undefined;
    const files = [...new Set(list.map((r) => r.sourceFile).filter((f): f is string => !!f))];
    const shared = (perDay.get(first.date) ?? 0) > 1;
    sessions.push({
      id: shared ? `${first.date}~${slug(first.session)}` : first.date,
      date: first.date,
      program: first.program,
      title,
      label: first.session,
      ...(week !== undefined ? { week } : { week: derivedWeek!, weekDerived: true }),
      source: first.source,
      ...(files.length === 1 ? { sourceFile: files[0]! } : {}),
      exercises,
      notes,
      totals: {
        exercises: exercises.length,
        sets: exercises.reduce((n, e) => n + e.sets.filter((s) => !s.assumed).length, 0),
        reps: exercises.reduce((n, e) => n + e.reps, 0),
        volumeKg: Math.round(exercises.reduce((n, e) => n + e.volumeKg, 0)),
      },
    });
  }
  return sessions.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** A watch recording of the same day, so a session can show its duration and heart rate. */
export interface SessionRecording {
  id: string;
  startedAt: string;
  activityType: string;
  durationSeconds: number;
  averageHeartRate?: number;
  maxHeartRate?: number;
  effort?: number;
  activeEnergyKcal?: number;
}

const STRENGTH_TYPES = new Set(["strength", "functionalstrength", "hiit", "crosstraining", "coretraining"]);

/** The local calendar day of an instant. */
export function localDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/**
 * Strength-type workouts by the local day they started on. A session only has a date, so a
 * recording is joined by day; a day with several keeps them all, longest first.
 */
export function recordingsByDay(workouts: readonly SessionRecording[], timeZone: string): Map<string, SessionRecording[]> {
  const out = new Map<string, SessionRecording[]>();
  for (const w of workouts) {
    if (!STRENGTH_TYPES.has(w.activityType)) continue;
    const day = localDay(w.startedAt, timeZone);
    (out.get(day) ?? out.set(day, []).get(day)!).push(w);
  }
  for (const list of out.values()) list.sort((a, b) => b.durationSeconds - a.durationSeconds);
  return out;
}

export interface SessionFilter {
  from?: string;
  to?: string;
  program?: string;
  title?: string;
  /** A lift slug: sessions with at least one exercise that resolved to it. */
  lift?: string;
}

/** The query string's filters; anything malformed is dropped rather than rejected. */
export function parseSessionFilter(params: URLSearchParams): SessionFilter {
  const date = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const text = (v: string | null) => (v?.trim() ? v.trim() : undefined);
  const out: SessionFilter = {};
  const from = date(params.get("from")), to = date(params.get("to"));
  const program = text(params.get("program")), title = text(params.get("title")), lift = text(params.get("lift"));
  if (from) out.from = from;
  if (to) out.to = to;
  if (program) out.program = program;
  if (title) out.title = title;
  if (lift) out.lift = lift;
  return out;
}

export function filterSessions(sessions: readonly LiftSession[], f: SessionFilter): LiftSession[] {
  return sessions.filter((s) =>
    (!f.from || s.date >= f.from) && (!f.to || s.date <= f.to) &&
    (!f.program || s.program === f.program) && (!f.title || s.title === f.title) &&
    (!f.lift || s.exercises.some((e) => e.lift.slug === f.lift)));
}

/** Just enough to link to a session: the Workouts page's view of the log. */
export function sessionIndex(sessions: readonly LiftSession[]): Array<Pick<LiftSession, "id" | "date" | "program" | "title">> {
  return sessions.map(({ id, date, program, title }) => ({ id, date, program, title }));
}

/** A point of the Strength page's series: one session's top set of one lift and notch. */
export interface StrengthPoint {
  date: string;
  kg: number;
  reps: number;
  e1rm: number;
  estimator: Estimator;
  variant?: string;
  loadKg?: number;
  source?: string;
}

/**
 * Put the Strength page's own top set and estimate on each exercise it charts, so the two
 * pages never disagree: it knows the personal rep curve and, for a bodyweight lift, the
 * weigh-in. Accessories are not charted and keep the Wendler estimate from the sets.
 */
export function applyStrengthPoints(sessions: LiftSession[], series: ReadonlyArray<{ lift: { slug: string }; points: readonly StrengthPoint[] }>): void {
  const byKey = new Map<string, StrengthPoint>();
  for (const s of series) for (const p of s.points) if (p.source === "block-log") byKey.set(`${p.date}|${s.lift.slug}|${p.variant ?? ""}`, p);
  for (const session of sessions) {
    for (const e of session.exercises) {
      const p = byKey.get(`${session.date}|${e.lift.slug}|${e.variant ?? ""}`);
      if (!p) continue;
      // Two rows of one lift in a session share a point; it belongs to the row holding the set.
      if (!e.sets.some((x) => x.reps === p.reps && (x.kg === p.kg || (x.kg === "bw" && p.kg === 0)))) continue;
      e.top = { kg: p.kg, reps: p.reps, e1rm: p.e1rm, estimator: p.estimator, ...(p.loadKg !== undefined ? { loadKg: p.loadKg } : {}) };
    }
  }
}
