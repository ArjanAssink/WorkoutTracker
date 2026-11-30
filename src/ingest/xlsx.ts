import { inflateRawSync } from "node:zlib";
import sax from "sax";

/**
 * A minimal `.xlsx` reader: enough to turn each sheet into rows of cell values.
 *
 * An .xlsx is a zip of XML parts. Rather than add a spreadsheet library for one importer,
 * this walks the zip's central directory by hand (the format is small and stable), inflates
 * each part with `node:zlib`, and parses the sheet XML with `sax`, which is already a
 * dependency. Supports shared strings, inline strings, numbers, booleans, error cells
 * (returned as null) and date-formatted numbers (returned as `YYYY-MM-DD`).
 */

export type Cell = string | number | boolean | null;

/** `cellRef(11, 6)` → `G12`: zero-based row and column as Excel writes them. */
export function cellRef(row: number, col: number): string {
  let letters = "";
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return `${letters}${row + 1}`;
}

/** `'4x wk6-20'!G12`, quoting the sheet name the way Excel does when it needs it. */
export function sheetRef(sheet: string, ref: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheet) ? `${sheet}!${ref}` : `'${sheet.replace(/'/g, "''")}'!${ref}`;
}

interface ZipEntry {
  name: string;
  offset: number;
  compressedSize: number;
  method: number;
}

export function readZip(buffer: Buffer): Map<string, Buffer> {
  // End-of-central-directory record: signature 0x06054b50, scanned from the tail.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a zip file (no end-of-central-directory record)");
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error("Corrupt zip central directory");
    const method = buffer.readUInt16LE(p + 10);
    const compressedSize = buffer.readUInt32LE(p + 20);
    const nameLen = buffer.readUInt16LE(p + 28), extraLen = buffer.readUInt16LE(p + 30), commentLen = buffer.readUInt16LE(p + 32);
    const offset = buffer.readUInt32LE(p + 42);
    const name = buffer.toString("utf8", p + 46, p + 46 + nameLen);
    entries.push({ name, offset, compressedSize, method });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const parts = new Map<string, Buffer>();
  for (const e of entries) {
    // Local header: skip its variable-length name and extra fields to reach the data.
    const nameLen = buffer.readUInt16LE(e.offset + 26), extraLen = buffer.readUInt16LE(e.offset + 28);
    const start = e.offset + 30 + nameLen + extraLen;
    const data = buffer.subarray(start, start + e.compressedSize);
    parts.set(e.name, e.method === 8 ? inflateRawSync(data) : e.method === 0 ? Buffer.from(data) : (() => { throw new Error(`Unsupported zip method ${e.method} for ${e.name}`); })());
  }
  return parts;
}

/** Collects the text of every `<t>` inside each `<si>` — shared strings, rich-text runs included. */
function readSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const out: string[] = [];
  let current: string | undefined;
  let inT = false;
  const parser = sax.parser(true);
  parser.onopentag = (t) => { if (t.name === "si") current = ""; else if (t.name === "t") inT = true; };
  parser.ontext = (text) => { if (inT && current !== undefined) current += text; };
  parser.onclosetag = (name) => { if (name === "t") inT = false; else if (name === "si" && current !== undefined) { out.push(current); current = undefined; } };
  parser.write(xml).close();
  return out;
}

/** Which cell styles are date formats, by index into `cellXfs`. */
function readDateStyles(xml: string | undefined): boolean[] {
  if (!xml) return [];
  const custom = new Map<string, string>();
  const xfs: boolean[] = [];
  let inCellXfs = false;
  const parser = sax.parser(true);
  parser.onopentag = (t) => {
    const a = t.attributes as Record<string, string>;
    if (t.name === "numFmt") custom.set(a["numFmtId"]!, a["formatCode"] ?? "");
    if (t.name === "cellXfs") inCellXfs = true;
    if (t.name === "xf" && inCellXfs) {
      const id = a["numFmtId"] ?? "0";
      const builtInDate = Number(id) >= 14 && Number(id) <= 22;
      const code = (custom.get(id) ?? "").toLowerCase().replace(/\[[^\]]*]/g, "");
      xfs.push(builtInDate || (/[dmy]/.test(code) && !/[#0]/.test(code)));
    }
  };
  parser.onclosetag = (name) => { if (name === "cellXfs") inCellXfs = false; };
  parser.write(xml).close();
  return xfs;
}

function excelDate(serial: number): string {
  const ms = Math.round((serial - 25569) * 86_400_000); // 25569 = 1970-01-01 in Excel's 1900 epoch
  return new Date(ms).toISOString().slice(0, 10);
}

function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) { if (ch < "A" || ch > "Z") break; n = n * 26 + ch.charCodeAt(0) - 64; }
  return n - 1;
}

function readSheet(xml: string, shared: string[], dateStyles: boolean[]): Cell[][] {
  const rows: Cell[][] = [];
  let row: Map<number, Cell> | undefined;
  let cell: { col: number; type: string | undefined; style: number } | undefined;
  let text = "";
  let inValue = false;
  const parser = sax.parser(true);
  parser.onopentag = (t) => {
    const a = t.attributes as Record<string, string>;
    if (t.name === "row") {
      row = new Map();
      // Excel leaves empty rows out of the XML; pad so index i is always sheet row i + 1,
      // which keeps every cell reference (`cellRef`) pointing at the cell as Excel shows it.
      const r = Number(a["r"]);
      while (Number.isInteger(r) && r > 0 && rows.length < r - 1) rows.push([]);
    }
    else if (t.name === "c") { cell = { col: columnIndex(a["r"] ?? "A1"), type: a["t"], style: Number(a["s"] ?? 0) }; text = ""; }
    else if (t.name === "v" || t.name === "t") { inValue = true; text = ""; }
  };
  parser.ontext = (s) => { if (inValue) text += s; };
  parser.onclosetag = (name) => {
    if ((name === "v" || name === "t") && cell && row) {
      inValue = false;
      let value: Cell;
      switch (cell.type) {
        case "s": value = shared[Number(text)] ?? ""; break;
        case "inlineStr": case "str": value = text; break;
        case "b": value = text === "1"; break;
        case "e": value = null; break; // #N/A and friends
        default: {
          const n = Number(text);
          value = Number.isFinite(n) ? (dateStyles[cell.style] && n > 20_000 && n < 80_000 ? excelDate(n) : n) : text;
        }
      }
      row.set(cell.col, value);
    } else if (name === "row" && row) {
      const width = row.size ? Math.max(...row.keys()) + 1 : 0;
      rows.push(Array.from({ length: width }, (_, i) => row!.get(i) ?? null));
      row = undefined;
    }
  };
  parser.write(xml).close();
  return rows;
}

/** Each sheet's name and the part it is stored in, in workbook order. */
function sheetParts(text: (name: string) => string | undefined): Array<{ name: string; path: string }> {
  const rels = new Map<string, string>();
  const relParser = sax.parser(true);
  relParser.onopentag = (t) => { const a = t.attributes as Record<string, string>; if (t.name === "Relationship") rels.set(a["Id"]!, a["Target"]!); };
  relParser.write(text("xl/_rels/workbook.xml.rels") ?? "").close();

  const out: Array<{ name: string; path: string }> = [];
  const wbParser = sax.parser(true);
  wbParser.onopentag = (t) => {
    if (t.name !== "sheet") return;
    const a = t.attributes as Record<string, string>;
    const target = rels.get(a["r:id"]!) ?? "";
    out.push({ name: a["name"]!, path: target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target}` });
  };
  wbParser.write(text("xl/workbook.xml") ?? "").close();
  return out;
}

export function readWorkbook(buffer: Buffer): Map<string, Cell[][]> {
  const parts = readZip(buffer);
  const text = (name: string) => parts.get(name)?.toString("utf8");
  const shared = readSharedStrings(text("xl/sharedStrings.xml"));
  const dateStyles = readDateStyles(text("xl/styles.xml"));
  const sheets = new Map<string, Cell[][]>();
  for (const { name, path } of sheetParts(text)) {
    const xml = text(path);
    if (xml) sheets.set(name, readSheet(xml, shared, dateStyles));
  }
  return sheets;
}

/** Which sides of a cell carry a border line. */
export interface CellBorder { left: boolean; right: boolean; top: boolean; bottom: boolean }

/**
 * The bordered cells of every sheet, by reference (`S641`). Formatting is data in a
 * hand-kept log: a box drawn around a few result cells is how a superset was marked.
 * Cells with no border line are left out.
 */
export function readBorders(buffer: Buffer): Map<string, Map<string, CellBorder>> {
  const parts = readZip(buffer);
  const text = (name: string) => parts.get(name)?.toString("utf8");
  // styles.xml: the <borders> list, then <cellXfs>, whose index is a cell's `s` and which names a borderId.
  const borders: CellBorder[] = [];
  const xfBorder: number[] = [];
  let current: CellBorder | undefined, side: keyof CellBorder | undefined, inCellXfs = false;
  const styleParser = sax.parser(true);
  styleParser.onopentag = (t) => {
    const a = t.attributes as Record<string, string>;
    if (t.name === "border") current = { left: false, right: false, top: false, bottom: false };
    else if (current && (t.name === "left" || t.name === "right" || t.name === "top" || t.name === "bottom")) {
      side = t.name; if (a["style"] && a["style"] !== "none") current[side] = true;
    }
    else if (t.name === "cellXfs") inCellXfs = true;
    else if (t.name === "xf" && inCellXfs) xfBorder.push(Number(a["borderId"] ?? 0));
  };
  styleParser.onclosetag = (name) => {
    if (name === "border" && current) { borders.push(current); current = undefined; }
    if (name === "cellXfs") inCellXfs = false;
    if (name === side) side = undefined;
  };
  styleParser.write(text("xl/styles.xml") ?? "").close();

  const out = new Map<string, Map<string, CellBorder>>();
  for (const { name, path } of sheetParts(text)) {
    const cells = new Map<string, CellBorder>();
    const parser = sax.parser(true);
    parser.onopentag = (t) => {
      if (t.name !== "c") return;
      const a = t.attributes as Record<string, string>;
      const b = borders[xfBorder[Number(a["s"] ?? 0)] ?? 0];
      if (b && (b.left || b.right || b.top || b.bottom) && a["r"]) cells.set(a["r"], b);
    };
    parser.write(text(path) ?? "").close();
    out.set(name, cells);
  }
  return out;
}
