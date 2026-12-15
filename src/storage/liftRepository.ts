import { TableClient, odata } from "@azure/data-tables";
import type { Lift, LiftFamily } from "../domain/strength.js";

/**
 * Strength records. Four kinds share one table, told apart by partition:
 *
 *   me|pr                 a dated top set — RowKey `<date>|<lift>`
 *   me|repmax             the rep-max board — RowKey `<lift>|<reps>` (one current best each)
 *   me|tm|<program>       a training max per week of a block — RowKey `<date>|<lift>`
 *   me|set                every logged exercise row of the weekly log — RowKey `<date>|<lift>|<exercise>[|<repeat>]`
 *
 * Each kind is a few hundred rows at most, so a kind is one partition scan.
 */

/**
 * Where a record came from, so any number can be traced back to the cell it was typed in.
 * `sourceCells` lists Excel references with their role: `'4x wk6-20'!A12 exercise · '4x wk6-20'!G12 result`.
 */
export interface Provenance {
  /** The workbook's file name, without its folder. */
  sourceFile?: string;
  sourceCells?: string;
}

export interface PrRecord extends Provenance {
  kind: "pr";
  date: string;
  lift: string;
  family: LiftFamily;
  label: string;
  reps: number;
  kg: number;
  program?: string;
  /** From the sheet when it had one; the bodyweight table is the better source. */
  bodyweightKg?: number;
  source: string;
  recordedAt: string;
}

export interface RepMaxRecord extends Provenance {
  kind: "repmax";
  lift: string;
  family: LiftFamily;
  label: string;
  reps: number;
  kg: number;
  asOf: string;
  recordedAt: string;
}

export interface TrainingMaxRecord extends Provenance {
  kind: "tm";
  program: string;
  programStart: string;
  week: number;
  date: string;
  lift: string;
  family: LiftFamily;
  label: string;
  kg: number;
  recordedAt: string;
}

/** One exercise row of the weekly log: all its sets, as written, plus what the row said about intent. */
export interface SetRecord extends Provenance {
  kind: "set";
  date: string;
  program: string;
  session: string;
  /** The row's name as written ("Slow Chinups (palms in)"); `lift` is what it resolved to. */
  exercise: string;
  /** The `N.` prefix of the name — a bench notch, say — so variants of one lift can be grouped. */
  variant?: string;
  lift: string;
  family: LiftFamily;
  label: string;
  rowKg?: number;
  /** Reps in reserve the row was taken to, when the log said. */
  rir?: number;
  /** The superset ("A", "B", …) the exercise was done in, from the box drawn in the log. */
  superset?: string;
  /** 2, 3, …: the same exercise again later in the session; part of the key, so both are kept. */
  repeat?: number;
  /** JSON-encoded `LoggedSet[]` — Table Storage has no array type. */
  sets: string;
  notes?: string;
  source: string;
  recordedAt: string;
}

export type LiftRecord = PrRecord | RepMaxRecord | TrainingMaxRecord | SetRecord;

export function liftOf(record: { lift: string; family: LiftFamily; label: string }): Lift {
  return { slug: record.lift, family: record.family, label: record.label };
}

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** The rows every lift page is built from, as of one version of the table. */
export interface LiftSnapshot {
  readonly version: string;
  readonly sets: readonly SetRecord[];
  readonly prs: readonly PrRecord[];
  readonly repMaxes: readonly RepMaxRecord[];
}

/** A snapshot is re-read at least this often, so an edit made outside this class still shows. */
export const SNAPSHOT_MAX_AGE_MS = 60 * 60_000;

export class LiftRepository {
  /** The last snapshot read by this process; reused while the table's version marker is unchanged. */
  private cached: { version: string; loadedAt: number; data: Promise<LiftSnapshot> } | undefined;

  constructor(
    private readonly client: TableClient,
    private readonly userId: string,
  ) {}

  static fromConnectionString(connectionString: string, userId: string, tableName = "lifts"): LiftRepository {
    return new LiftRepository(TableClient.fromConnectionString(connectionString, tableName), userId);
  }

  async ensureTable(): Promise<void> {
    await this.client.createTable();
  }

  keys(r: LiftRecord): { partitionKey: string; rowKey: string } {
    switch (r.kind) {
      case "pr": return { partitionKey: `${this.userId}|pr`, rowKey: `${r.date}|${r.lift}` };
      case "repmax": return { partitionKey: `${this.userId}|repmax`, rowKey: `${r.lift}|${String(r.reps).padStart(2, "0")}` };
      case "tm": return { partitionKey: `${this.userId}|tm|${slugify(r.program)}`, rowKey: `${r.date}|${r.lift}` };
      case "set": return { partitionKey: `${this.userId}|set`, rowKey: `${r.date}|${r.lift}|${slugify(r.exercise)}${r.repeat ? `|${r.repeat}` : ""}` };
    }
  }

  async upsertMany(records: LiftRecord[]): Promise<number> {
    const byPartition = new Map<string, LiftRecord[]>();
    for (const r of records) {
      const { partitionKey } = this.keys(r);
      (byPartition.get(partitionKey) ?? byPartition.set(partitionKey, []).get(partitionKey)!).push(r);
    }
    let written = 0;
    for (const bucket of byPartition.values()) {
      const unique = new Map(bucket.map((r) => [this.keys(r).rowKey, r]));
      const rows = [...unique.values()];
      for (let i = 0; i < rows.length; i += 100) {
        const chunk = rows.slice(i, i + 100);
        await this.client.submitTransaction(
          chunk.map((r) => ["upsert", { ...this.keys(r), ...r }, "Replace"] as const) as Parameters<TableClient["submitTransaction"]>[0],
        );
        written += chunk.length;
      }
    }
    if (written) await this.touch();
    return written;
  }

  private get versionKey() { return { partitionKey: `${this.userId}|meta`, rowKey: "version" }; }

  /**
   * Marks the table changed. Every write here calls it, the importers included, so each
   * instance's cached snapshot is dropped on its next read — whichever process wrote.
   */
  private async touch(): Promise<void> {
    const version = `${new Date().toISOString()}|${Math.random().toString(36).slice(2, 10)}`;
    await this.client.upsertEntity({ ...this.versionKey, version }, "Replace");
    this.cached = undefined;
  }

  /** The table's version marker: one point read. "none" until the first write that sets it. */
  async version(): Promise<string> {
    try {
      const e = await this.client.getEntity<{ version?: string }>(this.versionKey.partitionKey, this.versionKey.rowKey);
      return e.version ?? "none";
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return "none";
      throw error;
    }
  }

  /**
   * Sets, PRs and rep maxes as one snapshot, read from the table only when its version marker
   * has moved (or the snapshot is an hour old). Concurrent callers share one read. Callers must
   * not mutate what it returns.
   */
  async snapshot(): Promise<LiftSnapshot> {
    const version = await this.version();
    const c = this.cached;
    if (c && c.version === version && Date.now() - c.loadedAt < SNAPSHOT_MAX_AGE_MS) return c.data;
    const data = Promise.all([this.readSets(), this.readPrs(), this.readRepMaxes()])
      .then(([sets, prs, repMaxes]) => Object.freeze({ version, sets, prs, repMaxes }));
    const entry = { version, loadedAt: Date.now(), data };
    this.cached = entry;
    data.catch(() => { if (this.cached === entry) this.cached = undefined; });
    return data;
  }

  /** Deletes `set` rows by their keys; the block importer's `--prune` passes the rows the workbook no longer produces. */
  async deleteSets(records: SetRecord[]): Promise<number> {
    const keys = [...new Map(records.map((r) => { const k = this.keys(r); return [k.rowKey, k] as const; })).values()];
    for (let i = 0; i < keys.length; i += 100) {
      await this.client.submitTransaction(keys.slice(i, i + 100).map((k) => ["delete", k] as const));
    }
    if (keys.length) await this.touch();
    return keys.length;
  }

  private async scan<T extends LiftRecord>(partitionKey: string): Promise<T[]> {
    const out: T[] = [];
    const filter = odata`PartitionKey eq ${partitionKey}`;
    for await (const e of this.client.listEntities({ queryOptions: { filter } })) {
      const { partitionKey: _p, rowKey: _r, etag: _e, timestamp: _t, ...rest } = e as Record<string, unknown>;
      out.push(rest as unknown as T);
    }
    return out;
  }

  async prs(): Promise<PrRecord[]> { return [...(await this.snapshot()).prs]; }
  async repMaxes(): Promise<RepMaxRecord[]> { return [...(await this.snapshot()).repMaxes]; }
  async sets(): Promise<SetRecord[]> { return [...(await this.snapshot()).sets]; }

  private async readPrs(): Promise<PrRecord[]> {
    return (await this.scan<PrRecord>(`${this.userId}|pr`)).sort((a, b) => a.date.localeCompare(b.date));
  }

  private async readRepMaxes(): Promise<RepMaxRecord[]> {
    return (await this.scan<RepMaxRecord>(`${this.userId}|repmax`)).sort((a, b) => a.lift.localeCompare(b.lift) || a.reps - b.reps);
  }

  private async readSets(): Promise<SetRecord[]> {
    return (await this.scan<SetRecord>(`${this.userId}|set`)).sort((a, b) => a.date.localeCompare(b.date) || a.lift.localeCompare(b.lift));
  }

  /** All blocks: partitions are discovered by prefix, since Table Storage cannot list them. */
  async trainingMaxes(): Promise<TrainingMaxRecord[]> {
    const out: TrainingMaxRecord[] = [];
    const prefix = `${this.userId}|tm|`;
    // Range query over the partition key prefix: ge prefix and lt prefix + '~'.
    const filter = odata`PartitionKey ge ${prefix} and PartitionKey lt ${`${prefix}~`}`;
    for await (const e of this.client.listEntities({ queryOptions: { filter } })) {
      const { partitionKey: _p, rowKey: _r, etag: _e, timestamp: _t, ...rest } = e as Record<string, unknown>;
      out.push(rest as unknown as TrainingMaxRecord);
    }
    return out.sort((a, b) => a.program.localeCompare(b.program) || a.week - b.week || a.lift.localeCompare(b.lift));
  }
}
