import { describe, expect, it } from "vitest";
import type { TableClient } from "@azure/data-tables";
import { LiftRepository, type SetRecord } from "../src/storage/liftRepository.js";

/** An in-memory stand-in for the few TableClient calls the repository makes, counting scans. */
function fakeTable() {
  const rows = new Map<string, Record<string, unknown>>();
  const key = (pk: string, rk: string) => `${pk}\u0000${rk}`;
  const stats = { scans: 0 };
  const client = {
    async upsertEntity(e: Record<string, unknown>) { rows.set(key(e.partitionKey as string, e.rowKey as string), { ...e }); },
    async getEntity(pk: string, rk: string) {
      const e = rows.get(key(pk, rk));
      if (!e) throw Object.assign(new Error("not found"), { statusCode: 404 });
      return e;
    },
    async submitTransaction(actions: Array<[string, Record<string, unknown>]>) {
      for (const [op, e] of actions) {
        if (op === "delete") rows.delete(key(e.partitionKey as string, e.rowKey as string));
        else rows.set(key(e.partitionKey as string, e.rowKey as string), { ...e });
      }
    },
    async *listEntities(options: { queryOptions: { filter: string } }) {
      stats.scans++;
      const pk = /PartitionKey eq '([^']+)'/.exec(options.queryOptions.filter)?.[1];
      for (const e of rows.values()) if (e.partitionKey === pk) yield { ...e };
    },
  };
  return { client: client as unknown as TableClient, stats };
}

const set = (date: string, reps: number): SetRecord => ({
  kind: "set", date, lift: "squat", family: "squat", label: "Squat", exercise: "Squat", program: "Test", sets: JSON.stringify([{ kg: 100, reps }]),
} as unknown as SetRecord);

describe("LiftRepository snapshot", () => {
  it("reads the table once while nothing is written, and again after any write", async () => {
    const { client, stats } = fakeTable();
    const writer = new LiftRepository(client, "me");
    const reader = new LiftRepository(client, "me");   // another instance, as on a second worker
    await writer.upsertMany([set("2030-01-01", 5)]);

    const first = await reader.snapshot();
    expect(first.sets).toHaveLength(1);
    const scansAfterFirst = stats.scans;
    expect(await reader.snapshot()).toBe(first);
    expect(await reader.sets()).toHaveLength(1);
    expect(stats.scans).toBe(scansAfterFirst);

    await writer.upsertMany([set("2030-01-02", 6)]);
    const second = await reader.snapshot();
    expect(second).not.toBe(first);
    expect(second.sets.map((s) => s.date)).toEqual(["2030-01-01", "2030-01-02"]);

    await writer.deleteSets([set("2030-01-01", 5)]);
    expect((await reader.snapshot()).sets.map((s) => s.date)).toEqual(["2030-01-02"]);
  });

  it("works on a table that has never been marked", async () => {
    const { client } = fakeTable();
    const repo = new LiftRepository(client, "me");
    expect(await repo.version()).toBe("none");
    expect((await repo.snapshot()).sets).toEqual([]);
  });

  it("hands out copies, so a caller sorting its list cannot reorder the cache", async () => {
    const { client } = fakeTable();
    const repo = new LiftRepository(client, "me");
    await repo.upsertMany([set("2030-01-01", 5), set("2030-01-02", 6)]);
    (await repo.sets()).reverse();
    expect((await repo.sets()).map((s) => s.date)).toEqual(["2030-01-01", "2030-01-02"]);
  });
});
