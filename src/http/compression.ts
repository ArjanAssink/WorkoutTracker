import { brotliCompress, constants, gzip } from "node:zlib";
import { promisify } from "node:util";
import type { HttpResponseInit } from "@azure/functions";

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Below this a compressed body saves less than the header costs. */
export const MIN_COMPRESS_BYTES = 1024;

/** Text types only: images are compressed already. */
const COMPRESSIBLE = /^(text\/|application\/(json|javascript|manifest\+json|xml)|image\/svg\+xml)/i;

/** The encoding to use for an Accept-Encoding header: brotli, then gzip, else none. */
export function chooseEncoding(acceptEncoding: string | null | undefined): "br" | "gzip" | undefined {
  const offered = new Map<string, number>();
  for (const part of (acceptEncoding ?? "").split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    offered.set(name, q ? Number(q.slice(2)) : 1);
  }
  const accepts = (name: string) => (offered.get(name) ?? offered.get("*") ?? 0) > 0;
  if (accepts("br")) return "br";
  if (accepts("gzip")) return "gzip";
  return undefined;
}

/**
 * The response compressed for the client, or unchanged when it cannot or need not be: no
 * accepted encoding, already encoded, a non-text type, or a small body. A `jsonBody` is
 * serialised here, since the runtime would otherwise do it after this point.
 */
export async function compressResponse(response: HttpResponseInit, acceptEncoding: string | null | undefined): Promise<HttpResponseInit> {
  const encoding = chooseEncoding(acceptEncoding);
  if (!encoding) return response;
  const headers = new Headers(response.headers as ConstructorParameters<typeof Headers>[0]);
  if (headers.has("content-encoding")) return response;

  let raw: Buffer;
  if (response.jsonBody !== undefined && response.body === undefined) {
    raw = Buffer.from(JSON.stringify(response.jsonBody));
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
  } else if (typeof response.body === "string") raw = Buffer.from(response.body);
  else if (response.body instanceof Uint8Array) raw = Buffer.from(response.body.buffer, response.body.byteOffset, response.body.byteLength);
  else return response;

  if (!COMPRESSIBLE.test(headers.get("content-type") ?? "") || raw.byteLength < MIN_COMPRESS_BYTES) return response;

  const body = encoding === "br"
    ? await brotli(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength } })
    : await gzipAsync(raw);
  headers.set("content-encoding", encoding);
  headers.delete("content-length");
  const vary = headers.get("vary");
  if (!vary?.toLowerCase().includes("accept-encoding")) headers.set("vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding");

  const { jsonBody: _json, ...rest } = response;
  return { ...rest, headers: Object.fromEntries(headers), body: new Uint8Array(body.buffer, body.byteOffset, body.byteLength) };
}
