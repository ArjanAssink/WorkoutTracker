import { describe, expect, it } from "vitest";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { chooseEncoding, compressResponse } from "../src/http/compression.js";

const big = { rows: Array.from({ length: 200 }, (_, i) => ({ id: i, name: "squat", kg: 100 })) };

describe("chooseEncoding", () => {
  it("prefers brotli, then gzip, and respects q=0", () => {
    expect(chooseEncoding("gzip, deflate, br")).toBe("br");
    expect(chooseEncoding("gzip")).toBe("gzip");
    expect(chooseEncoding("br;q=0, gzip;q=0.5")).toBe("gzip");
    expect(chooseEncoding("identity")).toBeUndefined();
    expect(chooseEncoding(null)).toBeUndefined();
  });
});

describe("compressResponse", () => {
  it("serialises and compresses a JSON body, adding the headers", async () => {
    const out = await compressResponse({ status: 200, jsonBody: big, headers: { "content-type": "application/json; charset=utf-8" } }, "br");
    const headers = out.headers as Record<string, string>;
    expect(headers["content-encoding"]).toBe("br");
    expect(headers.vary).toBe("Accept-Encoding");
    expect(out.jsonBody).toBeUndefined();
    expect(JSON.parse(brotliDecompressSync(out.body as Uint8Array).toString())).toEqual(big);
  });

  it("gzips an HTML page", async () => {
    const html = `<!DOCTYPE html>${"<p>row</p>".repeat(500)}`;
    const out = await compressResponse({ status: 200, body: html, headers: { "content-type": "text/html; charset=utf-8" } }, "gzip");
    expect(gunzipSync(out.body as Uint8Array).toString()).toBe(html);
    expect((out.body as Uint8Array).byteLength).toBeLessThan(html.length / 5);
  });

  it("leaves images, small bodies, encoded bodies and plain clients alone", async () => {
    const png = { status: 200, body: new Uint8Array(5000), headers: { "content-type": "image/png" } };
    expect(await compressResponse(png, "br")).toBe(png);
    const small = { status: 200, jsonBody: { ok: true }, headers: { "content-type": "application/json" } };
    expect(await compressResponse(small, "br")).toBe(small);
    const done = { status: 200, body: "x".repeat(5000), headers: { "content-type": "application/json", "content-encoding": "gzip" } };
    expect(await compressResponse(done, "br")).toBe(done);
    const plain = { status: 200, jsonBody: big };
    expect(await compressResponse(plain, undefined)).toBe(plain);
  });

  it("keeps the status and other headers", async () => {
    const out = await compressResponse({ status: 404, jsonBody: big, headers: { "content-type": "application/json", "cache-control": "no-cache", vary: "Origin" } }, "gzip");
    expect(out.status).toBe(404);
    expect(out.headers).toMatchObject({ "cache-control": "no-cache", vary: "Origin, Accept-Encoding" });
  });
});
