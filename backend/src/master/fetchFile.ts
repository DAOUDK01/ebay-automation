/** Download a vendor's sheet from a link: public https addresses only, size-capped, Google Sheets / Dropbox links fixed up. */
import dns from "node:dns/promises";
import net from "node:net";

export const MAX_FILE_BYTES = 40 * 1024 * 1024;

/** Google Sheets "edit" links -> the whole workbook as .xlsx; Dropbox "?dl=0" -> the file itself. */
export function directLink(raw: string): string {
  const url = new URL(raw.trim());
  const g = /^\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(url.pathname);
  if (url.hostname === "docs.google.com" && g && !url.pathname.includes("/export")) {
    return `https://docs.google.com/spreadsheets/d/${g[1]}/export?format=xlsx`;
  }
  if (/(^|\.)dropbox\.com$/.test(url.hostname)) url.searchParams.set("dl", "1");
  return url.toString();
}

function privateAddress(ip: string): boolean {
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (net.isIPv4(v4)) {
    const [a, b] = v4.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  return v6 === "::" || v6 === "::1" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80");
}

async function assertPublic(url: URL) {
  if (url.protocol !== "https:") throw new Error("The link must start with https://");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!ips.length || ips.some(privateAddress)) throw new Error("That link points to a private address");
}

/** Swappable in tests. */
export const fetchDeps = { fetch: (url: string, init: RequestInit) => fetch(url, init), assertPublic };

export async function downloadFile(raw: string): Promise<{ name: string; buf: Buffer; url: string }> {
  let url = new URL(directLink(raw));
  for (let hop = 0; hop < 6; hop++) {
    await fetchDeps.assertPublic(url);
    const res = await fetchDeps.fetch(url.toString(), { redirect: "manual", signal: AbortSignal.timeout(120_000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url);
      continue;
    }
    if (!res.ok) throw new Error(`The link answered ${res.status}${res.status === 401 || res.status === 403 ? " - is it shared publicly?" : ""}`);
    const type = res.headers.get("content-type") ?? "";
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_FILE_BYTES) throw new Error("The file is larger than 40 MB");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of res.body as any as AsyncIterable<Uint8Array>) {
      size += c.length;
      if (size > MAX_FILE_BYTES) throw new Error("The file is larger than 40 MB");
      chunks.push(Buffer.from(c));
    }
    const buf = Buffer.concat(chunks);
    if (/text\/html/i.test(type) || /^\s*<(!doctype|html)/i.test(buf.subarray(0, 200).toString("utf8"))) {
      throw new Error("The link opened a web page, not a file. For a Google Sheet, share it as \"Anyone with the link\".");
    }
    const disp = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(res.headers.get("content-disposition") ?? "")?.[1];
    const fromPath = decodeURIComponent(url.pathname.split("/").pop() || "");
    let name = disp ? decodeURIComponent(disp) : fromPath;
    if (!/\.(csv|xlsx|txt|tsv)$/i.test(name)) name = /spreadsheetml|excel/i.test(type) || url.search.includes("format=xlsx") ? "sheet.xlsx" : "sheet.csv";
    return { name, buf, url: url.toString() };
  }
  throw new Error("The link redirected too many times");
}
