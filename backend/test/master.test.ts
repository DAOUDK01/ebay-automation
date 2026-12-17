/** Master Inventory: sheets + mapping, the eBay listing index, vendor imports, part search, vehicle check, research. */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "true";
process.env.MASTER_CLAUDE_BUDGET_USD = "1";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import { strToU8, zipSync } from "fflate";
import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { encrypt } from "../src/lib/crypto";
import type { EbayItem } from "../src/lib/ebay/types";
import { syncCatalog } from "../src/master/catalog";
import { directLink, fetchDeps } from "../src/master/fetchFile";
import { parseVehicle, rowFits, textFits } from "../src/master/fitmentCheck";
import { refreshDueFeeds } from "../src/master/imports";
import { ListingPart, MasterUsage, PartResearch, Vendor, VendorItem, VendorSheet } from "../src/master/models";
import { isLetterCode, normPn, splitPartNumbers } from "../src/master/partNumbers";
import { researchDeps } from "../src/master/research";
import { detectHeaderRow, guessMapping, headersOf, mapRow, parseCsv, parseMoney, parseQuantity, readTables } from "../src/master/sheets";
import { DEFAULT_SETTINGS, Store, type StoreDocument } from "../src/models/Store";
import { InventoryItem } from "../src/modules/inventory/model";
import { searchDeps } from "../src/master/search";
import { vinDeps } from "../src/master/vin";

// ---------------------------------------------------------------- pure helpers

test("part numbers: normalized, split per cell, words and years left out", () => {
  assert.equal(normPn(" 90919-02240 "), "9091902240");
  assert.deepEqual(splitPartNumbers("90919-02240, 90919-02239; 1234567"), ["90919-02240", "90919-02239", "1234567"]);
  assert.deepEqual(splitPartNumbers("90919 02240"), ["90919 02240"], "one number written with a space");
  assert.deepEqual(splitPartNumbers("90919-02240 90919-02239"), ["90919-02240", "90919-02239"]);
  assert.deepEqual(splitPartNumbers("33100-TBA-A01/33100-TBA-A11"), ["33100-TBA-A01", "33100-TBA-A11"]);
  assert.deepEqual(splitPartNumbers("N/A"), []);
  assert.deepEqual(splitPartNumbers("2016-2018"), []);
  assert.deepEqual(splitPartNumbers("Headlight"), []);
});

test("CSV: separator detected, quoted commas/quotes/line breaks, BOM", () => {
  const t = parseCsv('﻿Part;Desc;Qty\r\n"123-45";"Lamp; left ""LH""";3\n"999-1";"two\nlines";\n');
  assert.deepEqual(t, [["Part", "Desc", "Qty"], ["123-45", 'Lamp; left "LH"', "3"], ["999-1", "two\nlines", ""]]);
});

test("header row found below a title block; mapping guessed from names and values", () => {
  const rows = parseCsv(
    "ACME PARTS STOCK LIST,,,,,\nUpdated 12/1,,,,,\n,,,,,\nItem #,OEM Number,Interchange,Description,On Hand,Dealer Price\n" +
      "A1,33100-TBA-A01,33100-TBA-A11,Headlight LH,4,$120.00\nA2,90919-02240,,Ignition coil,yes,\"1,045.50\"\n",
  );
  const h = detectHeaderRow(rows);
  assert.equal(h, 3);
  const headers = headersOf(rows, h);
  const m = guessMapping(headers, rows.slice(h + 1));
  assert.equal(m.partNumber, 1);
  assert.deepEqual(m.altPartNumbers, [2]);
  assert.equal(m.title, 3);
  assert.equal(m.quantity, 4);
  assert.equal(m.cost, 5);
  assert.equal(m.vendorSku, 0);
  const r = mapRow(rows[5], m, headers)!;
  assert.equal(r.partNumber, "90919-02240");
  assert.equal(r.inStock, true);
  assert.equal(r.quantity, null);
  assert.equal(r.cost, 1045.5);
  assert.equal(mapRow(["A3", "", "", "No number", "1", ""], m, headers), null);
});

test("part number column: a maker's letter code (FEBEST KSB-PICF) is kept, words are not", () => {
  assert.ok(isLetterCode("KSB-PICF") && isLetterCode("HB-FK"));
  assert.ok(!isLetterCode("Headlight") && !isLetterCode("Front-Left") && !isLetterCode("N-A") && !isLetterCode("FRONT"));
  const headers = ["Reference", "OEM numbers", "Description"];
  const m = { partNumber: 0, altPartNumbers: [1], title: 2 };
  const r = mapRow(["KSB-PICF", "54812-07100", "front stabilizer bar bush"], m, headers)!;
  assert.equal(r.partNumber, "KSB-PICF");
  assert.deepEqual(r.partNumbers, ["KSBPICF", "5481207100"]);
  assert.equal(mapRow(["Front bumper", "", "no code"], m, headers), null);
});

test("quantities and money in vendor formats", () => {
  assert.deepEqual(parseQuantity("10+"), { quantity: 10, inStock: true });
  assert.deepEqual(parseQuantity(">5"), { quantity: 5, inStock: true });
  assert.deepEqual(parseQuantity("Out of stock"), { quantity: 0, inStock: false });
  assert.deepEqual(parseQuantity("call"), { quantity: null, inStock: null });
  assert.equal(parseMoney("$1,234.50"), 1234.5);
  assert.equal(parseMoney("12,5"), 12.5);
  assert.equal(parseMoney("n/a"), null);
});

test("vehicle check: eBay rows by year + model (+ make if named); free text by year spans", () => {
  const v = parseVehicle("2016 Honda Civic EX")!;
  assert.equal(v.year, 2016);
  assert.ok(rowFits({ Year: "2016", Make: "Honda", Model: "Civic", Trim: "EX" }, v));
  assert.ok(!rowFits({ Year: "2015", Make: "Honda", Model: "Civic" }, v));
  assert.ok(!rowFits({ Year: "2016", Make: "Honda", Model: "Accord" }, v));
  assert.ok(rowFits({ Year: "2016", Make: "Honda", Model: "Civic" }, parseVehicle("2016 civic")!));
  assert.ok(!rowFits({ Year: "2016", Make: "Acura", Model: "Civic" }, parseVehicle("2016 Honda Civic")!));
  assert.ok(rowFits({ Year: "2019", Make: "Ford", Model: "F-150" }, parseVehicle("19 ford f150")!));
  assert.ok(textFits("2014-2017 Honda Civic; 2017 Acura ILX", v));
  assert.ok(!textFits("2012-2015 Honda Civic", v));
  assert.ok(!textFits("2016 Toyota Corolla", v));
});

test("links: Google Sheets edit link -> whole workbook as xlsx, Dropbox -> direct download", () => {
  assert.equal(
    directLink("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0"),
    "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/export?format=xlsx",
  );
  assert.match(directLink("https://www.dropbox.com/s/abc/stock.csv?dl=0"), /dl=1/);
});

/** a real (minimal) .xlsx with two sheets, shared + inline strings, numbers */
function xlsx(sheets: Record<string, (string | number)[][]>): Buffer {
  const names = Object.keys(sheets);
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheetXml = (rows: (string | number)[][]) =>
    `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => (typeof v === "number" ? `<c r="${col(j)}${i + 1}"><v>${v}</v></c>` : `<c r="${col(j)}${i + 1}" t="inlineStr"><is><t>${v}</t></is></c>`)).join("")}</row>`).join("") +
    `</sheetData></worksheet>`;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
        `</Types>`,
    ),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
        names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
        `</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
        `</Relationships>`,
    ),
  };
  names.forEach((n, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheets[n]))));
  return Buffer.from(zipSync(files));
}

test("Excel: every sheet read as text; old .xls refused", async () => {
  const t = await readTables("stock.xlsx", xlsx({ Notes: [["read me"]], Stock: [["Part Number", "Qty"], ["12345-AB", 7]] }));
  assert.deepEqual(t.map((s) => s.name), ["Notes", "Stock"]);
  assert.deepEqual(t[1].rows, [["Part Number", "Qty"], ["12345-AB", "7"]]);
  await assert.rejects(readTables("old.xls", Buffer.from([0xd0, 0xcf, 0x11, 0xe0])), /\.xlsx or \.csv/);
});

// ---------------------------------------------------------------- API + database

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let otherCookie = "";
let userId = "";
let store: StoreDocument;

const call = async (path: string, method = "GET", body?: unknown, as = cookie) => {
  const res = await fetch(base + path, {
    method,
    headers: { cookie: as, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as any };
};
const upload = async (vendorId: string, name: string, data: Buffer | string, sheetId?: string) => {
  const res = await fetch(`${base}/master/vendors/${vendorId}/upload?name=${encodeURIComponent(name)}${sheetId ? `&sheetId=${sheetId}` : ""}`, {
    method: "POST",
    headers: { cookie, "Content-Type": "application/octet-stream" },
    body: typeof data === "string" ? data : new Uint8Array(data),
  });
  return { status: res.status, json: (await res.json()) as any };
};
const register = async (email: string) => {
  const res = await fetch(`${base}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "password-123" }) });
  return { cookie: res.headers.get("set-cookie")!.split(";")[0], id: ((await res.json()) as any).user.id };
};

const ITEM = (id: string, over: Partial<EbayItem> = {}): EbayItem =>
  ({
    itemId: id, title: "", itemSpecifics: {}, condition: "Used", compatibilityAll: [], compatibilitySample: [],
    ...over,
  }) as EbayItem;

before(async () => {
  // no eBay or NHTSA calls from tests unless a test turns them on
  searchDeps.onDemand = false;
  vinDeps.fetch = (async () => {
    throw new Error("offline");
  }) as any;
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const me = await register("parts@example.test");
  cookie = me.cookie;
  userId = me.id;
  otherCookie = (await register("other@example.test")).cookie;
  store = (await Store.create({
    userId, ebayUserId: "superior_parts", name: "Superior Parts", auth: { refreshTokenEnc: encrypt("rt"), scopes: [] },
    settings: structuredClone(DEFAULT_SETTINGS),
  })) as StoreDocument;
  await InventoryItem.insertMany([
    { storeId: store._id, itemId: "111", title: "2016-2018 Honda Civic Front Left Headlight OEM 33100-TBA-A01", sku: "HL-1", price: 189, quantityAvailable: 2, status: "active" },
    { storeId: store._id, itemId: "222", title: "Toyota Ignition Coil OEM Used", sku: "90919-02240", price: 25, quantityAvailable: 0, status: "active" },
    { storeId: store._id, itemId: "333", title: "Honda Civic Headlight Right 33150-TBA-A01", sku: "", price: 175, quantityAvailable: 1, status: "ended" },
  ]);
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("catalog: indexes every listing by title/SKU numbers, then reads a few in full for specifics + fitment", async () => {
  const reads: string[] = [];
  const trading = {
    getItem: async (id: string) => {
      reads.push(id);
      if (id === "111") {
        return ITEM(id, {
          title: "2016-2018 Honda Civic Front Left Headlight OEM 33100-TBA-A01",
          itemSpecifics: { Brand: ["Honda"], "Manufacturer Part Number": ["33100-TBA-A01"], "Interchange Part Number": ["33100-TBA-A11, HO2502165"] },
          compatibilityAll: [
            { Year: "2016", Make: "Honda", Model: "Civic", Trim: "EX Sedan 4-Door", Engine: "2.0L" },
            { Year: "2017", Make: "Honda", Model: "Civic", Trim: "LX" },
            { Year: "2018", Make: "Honda", Model: "Civic" },
          ],
        });
      }
      throw new Error("eBay says no");
    },
  };
  const r = await syncCatalog({ store, clients: { trading } as any, cursor: null, lastSuccessAt: null, log: () => {} }, 5);
  assert.match(r.summary!, /3 listings indexed/);
  assert.deepEqual(reads.sort(), ["111", "222"], "only active listings are read in full");
  const hl: any = await ListingPart.findOne({ itemId: "111" }).lean();
  assert.deepEqual(hl.partNumbers.slice(0, 3), ["33100TBAA01", "33100TBAA11", "HO2502165"]);
  assert.equal(hl.compatCount, 3);
  assert.equal(hl.quantity, 2);
  const coil: any = await ListingPart.findOne({ itemId: "222" }).lean();
  assert.equal(coil.skuNorm, "9091902240", "SKU that looks like a part number is searchable");
  assert.match(coil.detailsError, /eBay says no/);

  // second run: nothing changed -> no eBay reads (the failed one waits a day)
  reads.length = 0;
  await syncCatalog({ store, clients: { trading } as any, cursor: null, lastSuccessAt: null, log: () => {} }, 5);
  assert.deepEqual(reads, []);
  // a new title is read again
  await InventoryItem.updateOne({ itemId: "111" }, { $set: { title: "2016-2018 Honda Civic Headlight LH 33100-TBA-A01" } });
  await syncCatalog({ store, clients: { trading } as any, cursor: null, lastSuccessAt: null, log: () => {} }, 5);
  assert.deepEqual(reads, ["111"]);
});

let vendorId = "";

test("vendor sheet: upload, preview with guessed mapping, import, saved mapping reused", async () => {
  const v = await call("/master/vendors", "POST", { name: "LKQ North", leadTimeDays: 3 });
  assert.equal(v.status, 201);
  vendorId = v.json.vendor.id;
  const csv = "Part Number,Alt Numbers,Description,Cond,Stock,Cost,Fits\n" +
    "33100TBAA01,,Headlight LH,Used,3,$95,2016-2018 Honda Civic\n" +
    "HO2502165,33100-TBA-A01,Aftermarket headlight LH,New,0,40,\n" +
    "90919-02240,,Coil,New,12,18.5,Toyota Camry 2012-2017\n" +
    ",,No number row,New,1,1,\n";
  const p = await upload(vendorId, "lkq.csv", csv);
  assert.equal(p.status, 201, JSON.stringify(p.json));
  assert.equal(p.json.headerRow, 0);
  assert.equal(p.json.dataRowCount, 4);
  assert.equal(p.json.mapping.partNumber, 0);
  assert.deepEqual(p.json.mapping.altPartNumbers, [1]);
  assert.equal(p.json.mapping.quantity, 4);
  assert.deepEqual(p.json.mapping.fitment, [6]);

  const applied = await call(`/master/imports/${p.json.fileId}/apply`, "POST", { sheet: p.json.sheet, headerRow: 0, mapping: p.json.mapping, mode: "replace" });
  assert.equal(applied.status, 200, JSON.stringify(applied.json));
  assert.deepEqual({ ...applied.json.result, skippedSamples: undefined }, { rows: 4, items: 3, skipped: 1, removed: 0, skippedSamples: undefined });
  assert.deepEqual(applied.json.result.skippedSamples, [5]);
  assert.equal(applied.json.vendor.itemCount, 3);
  assert.equal(applied.json.sheet.name, "lkq", "the file became the vendor's first sheet");
  const sheetId = applied.json.sheet.id;
  assert.deepEqual(applied.json.vendor.sheets.map((x: any) => x.id), [sheetId]);

  // the next version of that sheet maps itself; replace removes what's gone from it
  const p2 = await upload(vendorId, "lkq-dec.csv", "Part Number,Alt Numbers,Description,Cond,Stock,Cost,Fits\n90919-02240,,Coil,New,10,18.5,Toyota Camry 2012-2017\n", sheetId);
  assert.equal(p2.json.mappingFrom, "saved");
  assert.deepEqual(p2.json.target, { id: sheetId, name: "lkq" });
  const a2 = await call(`/master/imports/${p2.json.fileId}/apply`, "POST", { sheet: p2.json.sheet, headerRow: 0, mapping: p2.json.mapping, mode: "replace" });
  assert.equal(a2.json.result.removed, 3, "every old row is replaced by the new list");
  assert.equal(await VendorItem.countDocuments({ vendorId }), 1);

  // merge keeps the rest
  const p3 = await upload(vendorId, "lkq-add.csv", csv, sheetId);
  await call(`/master/imports/${p3.json.fileId}/apply`, "POST", { sheet: p3.json.sheet, headerRow: 0, mapping: p3.json.mapping, mode: "merge" });
  assert.equal(await VendorItem.countDocuments({ vendorId }), 3);
  const coil: any = await VendorItem.findOne({ vendorId, partNumber: "90919-02240" }).lean();
  assert.equal(coil.quantity, 12, "merge updated the existing row");
  // a part listed twice in one file: one row, the last one wins
  // (the fitment stays as before: the vehicle-check test below relies on it)
  const p3b = await upload(vendorId, "lkq-twice.csv", "Part Number,Alt Numbers,Description,Cond,Stock,Cost,Fits\n90919-02240,,Coil,New,5,18.5,Toyota Camry 2012-2017\n90919-02240,,Coil,New,12,18.5,Toyota Camry 2012-2017\n", sheetId);
  await call(`/master/imports/${p3b.json.fileId}/apply`, "POST", { sheet: p3b.json.sheet, headerRow: 0, mapping: p3b.json.mapping, mode: "merge" });
  assert.equal(await VendorItem.countDocuments({ vendorId }), 3);
  assert.equal(((await VendorItem.findOne({ vendorId, partNumber: "90919-02240" }).lean()) as any).quantity, 12, "the last row won");

  // a second file becomes a second sheet: same layout maps itself, and replacing it leaves the first sheet alone
  const w2 = await upload(vendorId, "warehouse-2.csv", "Part Number,Alt Numbers,Description,Cond,Stock,Cost,Fits\n12345-AB,,Mirror,Used,2,30,\n");
  assert.equal(w2.json.target, null);
  assert.equal(w2.json.mappingFrom, "saved");
  assert.equal(w2.json.mappingSheet, "lkq");
  const aw2 = await call(`/master/imports/${w2.json.fileId}/apply`, "POST", { sheet: w2.json.sheet, headerRow: 0, mapping: w2.json.mapping, mode: "replace", name: "Warehouse 2" });
  assert.equal(aw2.status, 200, JSON.stringify(aw2.json));
  assert.equal(aw2.json.result.removed, 0, "the first sheet's parts are not touched");
  assert.deepEqual(aw2.json.vendor.sheets.map((x: any) => [x.name, x.itemCount]), [["lkq", 3], ["Warehouse 2", 1]]);
  assert.equal(aw2.json.vendor.itemCount, 4);
  const only2 = await call(`/master/vendors/${vendorId}/items?sheetId=${aw2.json.sheet.id}`);
  assert.deepEqual(only2.json.items.map((i: any) => i.partNumber), ["12345-AB"]);

  // deleting a sheet removes only its parts
  const ds = await call(`/master/sheets/${aw2.json.sheet.id}`, "DELETE");
  assert.equal(ds.json.removed, 1);
  assert.equal((await call(`/master/vendors/${vendorId}`)).json.vendor.itemCount, 3);
  // a failed import into a new sheet leaves no empty sheet behind
  const bad = await upload(vendorId, "empty-numbers.csv", "Part Number,Qty\n,1\n");
  assert.equal((await call(`/master/imports/${bad.json.fileId}/apply`, "POST", { sheet: bad.json.sheet, headerRow: 0, mapping: bad.json.mapping, mode: "replace" })).status, 400);
  assert.equal((await call(`/master/vendors/${vendorId}`)).json.vendor.sheets.length, 1);

  // another user can't see or use it
  assert.equal((await call(`/master/vendors/${vendorId}`, "GET", undefined, otherCookie)).status, 404);
  assert.equal((await call(`/master/imports/${p3.json.fileId}`, "GET", undefined, otherCookie)).status, 404);
});

test("Excel upload: pick the sheet, header row below a title", async () => {
  const file = xlsx({ Info: [["Prices valid in December"]], Stock: [["ACME"], [], ["OEM #", "Description", "Qty"], ["12345-AB", "Mirror", 2]] });
  const p = await upload(vendorId, "acme.xlsx", file);
  assert.equal(p.status, 201, JSON.stringify(p.json));
  const again = await call(`/master/imports/${p.json.fileId}?sheet=Stock`);
  assert.equal(again.json.sheet, "Stock");
  assert.equal(again.json.headerRow, 2);
  assert.equal(again.json.mapping.partNumber, 0);
  assert.equal((await upload(vendorId, "x.pdf", Buffer.from([0, 1, 2, 3]))).status, 400);
});

test("search: any spelling of a number finds our listings + vendors + the same part under other numbers", async () => {
  const r = await call(`/master/search?q=${encodeURIComponent("33100 tba a01")}`);
  assert.equal(r.status, 200);
  const d = r.json;
  assert.equal(d.kind, "part_number");
  const listing = d.listings.find((l: any) => l.itemId === "111");
  assert.equal(listing.match, "exact");
  assert.equal(listing.storeName, "Superior Parts");
  // the aftermarket headlight row lists 33100-TBA-A01 as its other number: exact
  const after = d.vendorItems.find((v: any) => v.partNumber === "HO2502165");
  assert.equal(after.match, "exact");
  assert.equal(d.availability.ebayQuantity, 2);
  assert.equal(d.availability.vendorQuantity, 3);
  assert.equal(d.availability.vendors, 1);
  assert.deepEqual(d.compatibility.vehicles, [{ vehicle: "Honda Civic", years: "2016-2018", count: 3 }]);

  // the interchange number alone finds the OEM listing as the same part
  const alt = (await call(`/master/search?q=HO2502165`)).json;
  assert.equal(alt.listings[0].itemId, "111");
  assert.equal(alt.listings[0].match, "exact", "the listing names HO2502165 in its specifics");

  // SKU = part number; out of stock on eBay but at the vendor
  const coil = (await call(`/master/search?q=9091902240`)).json;
  assert.equal(coil.listings[0].itemId, "222");
  assert.equal(coil.availability.ebayQuantity, 0);
  assert.equal(coil.availability.vendorQuantity, 12);

  // keywords
  const kw = (await call(`/master/search?q=${encodeURIComponent("civic headlight")}`)).json;
  assert.equal(kw.kind, "keywords");
  assert.ok(kw.listings.length >= 2);
  // other user sees nothing of ours
  const other = (await call(`/master/search?q=33100TBAA01`, "GET", undefined, otherCookie)).json;
  assert.equal(other.listings.length + other.vendorItems.length, 0);
});

test("vehicle check: yes from eBay fitment, likely from vendor text, no when it isn't listed", async () => {
  const yes = (await call(`/master/search?q=33100TBAA01&vehicle=${encodeURIComponent("2017 Honda Civic LX")}`)).json;
  assert.equal(yes.vehicle.fits, "yes");
  assert.equal(yes.listings.find((l: any) => l.itemId === "111").fits, true);
  const no = (await call(`/master/search?q=33100TBAA01&vehicle=${encodeURIComponent("2019 Honda Civic")}`)).json;
  assert.equal(no.vehicle.fits, "no");
  const likely = (await call(`/master/search?q=90919-02240&vehicle=${encodeURIComponent("2014 Toyota Camry")}`)).json;
  assert.equal(likely.vehicle.fits, "likely");
  const unknown = (await call(`/master/search?q=12345-AB&vehicle=${encodeURIComponent("2014 Toyota Camry")}`)).json;
  assert.equal(unknown.vehicle.fits, "unknown");
});

test("research: other eBay listings + Claude; cached; interchange numbers widen the search; budget enforced", async () => {
  let asked = 0;
  let payload: any = null;
  researchDeps.ebayFor = async () => ({
    store,
    fit: {
      searchByPartNumber: async () => [{ itemId: "900", title: "Coil 90919-02240 Toyota", url: "https://ebay.test/900" }, { itemId: "901", title: "90919-02240 coil pack", url: "https://ebay.test/901" }],
      getItemCompatibility: async (id: string) => ({ itemId: id, title: "", rows: [{ Year: "2012", Make: "Toyota", Model: "Camry" }, { Year: "2013", Make: "Toyota", Model: "Camry" }], specifics: {} }),
    },
  });
  researchDeps.ask = (async (opts: any) => {
    asked++;
    payload = opts.payload;
    return {
      costUsd: 0.4,
      data: {
        part_name: "Ignition coil", part_type: "Ignition", brand: "Denso", origin: "oem",
        interchange_numbers: [{ number: "673-1306", brand: "Denso", source: "knowledge", confidence: "medium" }],
        fitment: [{ years: "2012-2013", make: "Toyota", model: "Camry", notes: "", source: "ebay_listings", confidence: "high" }],
        customer_answer: "This coil fits 2012-2013 Camry.", caution: "", confidence: "high",
      },
    };
  }) as any;
  await VendorItem.create({ userId, vendorId, key: "pn:6731306|", partNumber: "673-1306", partNumbers: ["6731306"], title: "Denso coil", quantity: 4 });

  const r = await call("/master/research", "POST", { partNumber: "90919-02240" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.research.references.length, 2);
  assert.equal(payload.vehicles_from_other_listings.length, 2, "Claude sees what the other listings' tables agree on");
  assert.ok(payload.our_listings.length && payload.vendor_rows.length, "and our own data");
  await call("/master/research", "POST", { partNumber: "9091902240" });
  assert.equal(asked, 1, "cached");

  const s = (await call(`/master/search?q=90919-02240`)).json;
  const denso = s.vendorItems.find((v: any) => v.partNumber === "673-1306");
  // Claude named this number from its own knowledge: shown, but not counted as the same part until seen elsewhere
  assert.equal(denso.match, "possible", "found through the researched interchange number, marked unverified");
  assert.equal(s.research.result.part_name, "Ignition coil");

  // $0.40 + $0.40 + $0.40 > $1 budget: the third is refused
  await call("/master/research", "POST", { partNumber: "33100-TBA-A01" });
  await call("/master/research", "POST", { partNumber: "12345-AB" });
  const over = await call("/master/research", "POST", { partNumber: "HO2502165" });
  assert.equal(over.status, 402);
  assert.equal(asked, 3);
  assert.equal((await MasterUsage.findOne({ userId }).lean())!.usd.toFixed(2), "1.20");
  assert.equal(await PartResearch.countDocuments({ userId }), 3);
});

test("vendor link: downloaded, mapped once, then refreshed by the worker on schedule", async () => {
  let body = "SKU,Part #,Qty\nX1,55555-AA,2\n";
  fetchDeps.assertPublic = async () => {};
  fetchDeps.fetch = (async () => new Response(body, { status: 200, headers: { "content-type": "text/csv" } })) as any;
  const v = (await call("/master/vendors", "POST", { name: "Feed Vendor" })).json.vendor;
  const p = await call(`/master/vendors/${v.id}/link`, "POST", { url: "https://vendor.test/stock.csv" });
  assert.equal(p.status, 201, JSON.stringify(p.json));
  const applied = await call(`/master/imports/${p.json.fileId}/apply`, "POST", { sheet: p.json.sheet, headerRow: 0, mapping: p.json.mapping, mode: "replace" });
  const sheet = applied.json.sheet;
  assert.equal(sheet.feed.url, "https://vendor.test/stock.csv", "the new sheet remembers its link");
  await call(`/master/sheets/${sheet.id}`, "PATCH", { feed: { url: "https://vendor.test/stock.csv", refreshHours: 6 } });
  await VendorSheet.updateOne({ _id: sheet.id }, { $set: { "feed.nextAt": new Date(Date.now() - 1000) } });
  body = "SKU,Part #,Qty\nX1,55555-AA,9\nX2,66666-BB,1\n";
  await refreshDueFeeds();
  assert.equal(await VendorItem.countDocuments({ vendorId: v.id }), 2);
  const after: any = await VendorSheet.findById(sheet.id).lean();
  assert.ok(after.feed.nextAt > new Date(Date.now() + 5 * 3600_000));
  // columns renamed: refuses rather than importing garbage
  body = "Code,Number,Count\nX1,55555-AA,9\n";
  const bad = await call(`/master/sheets/${sheet.id}/refresh`, "POST", {});
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /columns changed/);
  assert.equal(await VendorItem.countDocuments({ vendorId: v.id }), 2);
  // a web page instead of a file (Google Sheet not shared)
  fetchDeps.fetch = (async () => new Response("<!doctype html><html>Sign in</html>", { status: 200, headers: { "content-type": "text/html" } })) as any;
  const page = await call(`/master/vendors/${v.id}/link`, "POST", { url: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit" });
  assert.equal(page.status, 400);
  assert.match(page.json.error, /Anyone with the link/);
});

test("vendor from before sheets: its list, mapping and link become its first sheet", async () => {
  const v = await Vendor.create({
    userId: new Types.ObjectId(userId), name: "Old Vendor", mapping: { partNumber: "Part" }, headerRow: 0,
    feed: { url: "https://old.test/s.csv", refreshHours: 24 }, lastImport: { at: new Date(), fileName: "old.csv", mode: "replace", rows: 1, items: 1 }, itemCount: 1,
  });
  await VendorItem.create({ userId: v.userId, vendorId: v._id, key: "pn:1", partNumber: "11111-AA", partNumbers: ["11111AA"] });
  const got = await call(`/master/vendors/${v._id}`);
  assert.equal(got.status, 200);
  assert.deepEqual(got.json.vendor.sheets.map((x: any) => [x.name, x.itemCount, x.feed.url, x.hasMapping]), [["old.csv", 1, "https://old.test/s.csv", true]]);
  assert.equal(await VendorItem.countDocuments({ vendorId: v._id, sheetId: got.json.vendor.sheets[0].id }), 1);
  assert.equal((await call(`/master/vendors/${v._id}`)).json.vendor.sheets.length, 1, "only once");
});

test("deleting the eBay account removes its index rows; deleting a vendor removes its parts", async () => {
  const del = await call(`/stores/${store._id}`, "DELETE");
  assert.equal(del.status, 200);
  assert.equal(await ListingPart.countDocuments({ storeId: store._id }), 0);
  const dv = await call(`/master/vendors/${vendorId}`, "DELETE");
  assert.equal(dv.status, 200);
  assert.equal(await VendorItem.countDocuments({ vendorId }), 0);
  assert.equal(await VendorSheet.countDocuments({ vendorId }), 0);
});
