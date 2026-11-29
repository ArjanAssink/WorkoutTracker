import { RestError, TableClient, odata } from "@azure/data-tables";
import { setbackKey, type Setback } from "../domain/setbacks.js";

/** Table Storage keys may not contain `/ \ # ?` — and two tracks are "wrist/hand" and "lat/tricep". */
export const setbackRowKey = (s: Pick<Setback, "start" | "track">): string => setbackKey(s).replace(/[/\\#?]/g, "+");

/**
 * Setback episodes: one partition `<userId>|setbacks`, RowKey `<start>|<track>` (a `/` in the
 * track becomes `+`). The episode's sources (file, cell, date, note) are a JSON string column — Table Storage has no arrays.
 * A hundred-odd rows; the Strength page reads the partition whole.
 */
export class SetbackRepository {
  constructor(
    private readonly client: TableClient,
    private readonly userId: string,
  ) {}

  static fromConnectionString(connectionString: string, userId: string, tableName = "setbacks"): SetbackRepository {
    return new SetbackRepository(TableClient.fromConnectionString(connectionString, tableName), userId);
  }

  async ensureTable(): Promise<void> {
    await this.client.createTable();
  }

  private get partitionKey(): string {
    return `${this.userId}|setbacks`;
  }

  async list(): Promise<Setback[]> {
    const out: Setback[] = [];
    const filter = odata`PartitionKey eq ${this.partitionKey}`;
    try {
      for await (const e of this.client.listEntities<Record<string, unknown>>({ queryOptions: { filter } })) {
        const { partitionKey: _p, rowKey: _r, etag: _e, timestamp: _t, sources, attributedTo, ...rest } = e as Record<string, unknown>;
        out.push({ ...rest, attributedTo: JSON.parse(String(attributedTo ?? "[]")), sources: JSON.parse(String(sources ?? "[]")) } as Setback);
      }
    } catch (error) {
      if (error instanceof RestError && error.statusCode === 404) return [];
      throw error;
    }
    return out.sort((a, b) => a.start.localeCompare(b.start) || a.track.localeCompare(b.track));
  }

  /**
   * Writes the episodes; with `replace`, first deletes every stored episode not in `setbacks`
   * — episodes are re-derived as a whole, so one that merged into another must disappear.
   */
  async save(setbacks: Setback[], replace: boolean): Promise<{ written: number; deleted: number }> {
    const rows = new Map(setbacks.map((s) => [setbackRowKey(s), s]));
    let deleted = 0;
    if (replace) {
      const stale = (await this.list()).filter((s) => !rows.has(setbackRowKey(s)));
      for (let i = 0; i < stale.length; i += 100) {
        await this.client.submitTransaction(stale.slice(i, i + 100).map((s) => ["delete", { partitionKey: this.partitionKey, rowKey: setbackRowKey(s) }] as const));
      }
      deleted = stale.length;
    }
    const list = [...rows.entries()];
    for (let i = 0; i < list.length; i += 100) {
      await this.client.submitTransaction(list.slice(i, i + 100).map(([rowKey, s]) => [
        "upsert",
        { partitionKey: this.partitionKey, rowKey, ...s, attributedTo: JSON.stringify(s.attributedTo), sources: JSON.stringify(s.sources) },
        "Replace",
      ] as const) as Parameters<TableClient["submitTransaction"]>[0]);
    }
    return { written: list.length, deleted };
  }
}
