import { TableClient, odata } from "@azure/data-tables";

/** A stored row as written: its keys, the service's timestamp, and every property. */
export type DumpedEntity = { partitionKey: string; rowKey: string; timestamp?: string } & Record<string, unknown>;

/**
 * Every row a user owns in one table, oldest partition first — the full export's raw read.
 *
 * Every table in this app partitions by `<userId>|…`, so the user's rows are the PartitionKey
 * range [`<userId>|`, `<userId>}`) (`}` is the character after `|`). That is a deliberate
 * multi-partition scan: the export is the one reader that wants everything. A table that
 * does not exist yet (nothing ever written) reads as empty.
 */
export async function dumpTable(connectionString: string, tableName: string, userId: string): Promise<DumpedEntity[]> {
  const client = TableClient.fromConnectionString(connectionString, tableName);
  const filter = odata`PartitionKey ge ${`${userId}|`} and PartitionKey lt ${`${userId}}`}`;
  const out: DumpedEntity[] = [];
  try {
    for await (const e of client.listEntities<Record<string, unknown>>({ queryOptions: { filter } })) {
      const { etag: _etag, "odata.metadata": _meta, ...rest } = e as Record<string, unknown>;
      out.push(rest as DumpedEntity);
    }
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 404) return [];
    throw error;
  }
  return out;
}
