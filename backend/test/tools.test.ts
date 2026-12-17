/** Cross-compatibility (synonyms, makes, years, engines, interchange) + Master Inventory tools (vehicle, bulk, margins). */
process.env.JWT_SECRET = "test-secret";
process.env.ENCRYPTION_KEY = "test-key";
process.env.ALLOW_REGISTRATION = "true";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app";
import { encrypt } from "../src/lib/crypto";
import { parseVehicle, rowFits, rowFitsHow, textFits, textFitsHow, yearSpans } from "../src/master/fitmentCheck";
import { ListingPart, PartResearch, Vendor, VendorItem, VendorSheet } from "../src/master/models";
import { positionConflict, positionLabel, positionsOf } from "../src/master/position";
import { splitInterchange } from "../src/master/research";
import { carNames } from "../src/master/vehicles";
import { keywordConditions, searchDeps, vendorRowInStock } from "../src/master/search";
import { canonicalMake, partRegex, partVariants } from "../src/master/synonyms";
import { partFamily } from "../src/master/tools";
import { DEFAULT_SETTINGS, Store } from "../src/models/Store";
import { decodeVin, localDecode, vinDeps, vinMake, vinYear } from "../src/master/vin";

let mongo: MongoMemoryServer;
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base = "";
let cookie = "";
let userId = "";

const call = async (path: string, method = "GET", body?: unknown) => {
  const res = await fetch(base + path, {
    method,
    headers: { cookie, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as any };
};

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
  const res = await fetch(`${base}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "t@example.test", password: "password-123" }) });
  cookie = res.headers.get("set-cookie")!.split(";")[0];
  userId = ((await res.json()) as any).user.id;
  const store = await Store.create({ userId, ebayUserId: "s", name: "Main Store", auth: { refreshTokenEnc: encrypt("rt"), scopes: [] }, settings: structuredClone(DEFAULT_SETTINGS) });
  const L = (itemId: string, o: any) => ({ userId, storeId: store._id, itemId, status: "active", currency: "USD", ...o });
  await ListingPart.insertMany([
    L("1", { title: "2016-2018 Honda Civic Front Left Headlight OEM 33100-TBA-A01", price: 189, quantity: 2, partNumbers: ["33100TBAA01", "HO2502165"], partNumbersRaw: ["33100-TBA-A01"], compat: [{ Year: "2016", Make: "Honda", Model: "Civic" }, { Year: "2017", Make: "Honda", Model: "Civic", Engine: "2.0L L4" }], compatCount: 2 }),
    L("2", { title: "Chevrolet Silverado Tail Lamp Right", price: 80, quantity: 1, partNumbers: ["84196789"], compat: [] }),
    L("3", { title: "Toyota Camry Ignition Coil OEM", price: 25, quantity: 4, partNumbers: ["9091902240"], compat: [{ Year: "2015", Make: "Toyota", Model: "Camry" }], compatCount: 1 }),
    L("4", { title: "Honda Civic Headlight Right 2019+", price: 150, quantity: 1, partNumbers: ["33150TBAA02"], compat: [] }),
  ]);
  const blackline = await Vendor.create({ userId, name: "Blackline", noQuantityMeans: "in_stock" });
  const strict = await Vendor.create({ userId, name: "Strict Vendor", noQuantityMeans: "unknown", leadTimeDays: 5 });
  await VendorItem.insertMany([
    // donor-car row: no quantity, GM catalog wording
    { userId, vendorId: blackline._id, key: "a", partNumber: "84196789", partNumbers: ["84196789"], title: "Lamp, tail RH", fitment: "Chevrolet Silverado 2017 - 1GCVKREC0HZ000000" },
    { userId, vendorId: blackline._id, key: "b", partNumber: "HO2502165", partNumbers: ["HO2502165", "ABC12345"], title: "Lamp, head LH", fitment: "Honda Civic 2017" },
    { userId, vendorId: strict._id, key: "c", partNumber: "90919-02240", partNumbers: ["9091902240"], title: "Coil", cost: 18 },
    { userId, vendorId: strict._id, key: "d", partNumber: "33100-TBA-A01", partNumbers: ["33100TBAA01"], title: "Headlamp", cost: 210, quantity: 3 },
    // only connected to the Civic headlight through HO2502165 -> ABC12345 (two steps)
    { userId, vendorId: strict._id, key: "e", partNumber: "ABC12345", partNumbers: ["ABC12345"], title: "Head lamp aftermarket", cost: 60, quantity: 1 },
  ]);
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test("part names: one family for every way of writing a part", () => {
  assert.ok(partVariants("head lamp").includes("lamp, head"));
  const rx = partRegex(["headlight"])!;
  for (const t of ["Lamp, head LH", "HEADLAMP assy", "Front Head Lights", "head-light"]) assert.ok(rx.test(t), t);
  for (const t of ["Headrest", "Head gasket", "Lamp, tail"]) assert.ok(!rx.test(t), t);
  assert.ok(partRegex(["gearbox"])!.test("6 speed automatic transmission"));
  assert.ok(!partRegex(["gearbox"])!.test("transfer case"));
  assert.equal(partFamily("Lamp, tail RH"), "tail light");
});

test("makes, years and engines: aliases, open-ended years, engine size", () => {
  assert.equal(canonicalMake("chevy"), "Chevrolet");
  assert.equal(canonicalMake("VW"), "Volkswagen");
  assert.ok(rowFits({ Year: "2017", Make: "Chevrolet", Model: "Silverado" }, parseVehicle("2017 chevy silverado")!));
  assert.deepEqual(yearSpans("Honda Civic 2019+"), [[2019, new Date().getFullYear() + 1]]);
  assert.deepEqual(yearSpans("fits 2016-on Civic")[0], [2016, new Date().getFullYear() + 1]);
  assert.ok(textFits("Honda Civic 2019+", parseVehicle("2021 Honda Civic")!));
  assert.ok(rowFits({ Year: "2017", Make: "Honda", Model: "Civic", Engine: "2.0L L4" }, parseVehicle("2017 Honda Civic 2.0L")!));
  assert.ok(!rowFits({ Year: "2017", Make: "Honda", Model: "Civic", Engine: "2.0L L4" }, parseVehicle("2017 Honda Civic 1.5L")!), "other engine");
});

test("stock without a quantity: in stock at vendors whose sheet lists what they have", () => {
  assert.equal(vendorRowInStock({ quantity: null, inStock: null }, "in_stock"), true);
  assert.equal(vendorRowInStock({ quantity: null, inStock: null }, "unknown"), false);
  assert.equal(vendorRowInStock({ quantity: 0, inStock: null }, "in_stock"), false);
  assert.equal(vendorRowInStock({ quantity: null, inStock: false }, "in_stock"), false);
});

test("keyword search: part synonyms + make aliases, years ignored in the text", async () => {
  assert.equal(keywordConditions("2017 civic headlight").length, 2, "year left to the vehicle check");
  const r = await call(`/master/search?q=${encodeURIComponent("2017 civic headlight")}`);
  assert.equal(r.status, 200);
  assert.ok(r.json.listings.some((l: any) => l.itemId === "1"));
  assert.ok(r.json.vendorItems.some((v: any) => v.title === "Lamp, head LH"), "GM catalog wording found");
  const chevy = await call(`/master/search?q=${encodeURIComponent("chevy tail light")}`);
  assert.ok(chevy.json.listings.some((l: any) => l.itemId === "2"));
  assert.ok(chevy.json.vendorItems.some((v: any) => v.title === "Lamp, tail RH"));
  assert.equal(chevy.json.vendorItems.find((v: any) => v.title === "Lamp, tail RH").inStock, true, "donor-car row counts as in stock");
});

test("interchange: two steps away (A = B on a listing, B = C at a vendor)", async () => {
  const r = await call(`/master/search?q=33100-TBA-A01`);
  const titles = r.json.vendorItems.map((v: any) => v.title);
  assert.ok(titles.includes("Lamp, head LH"), "one step: HO2502165");
  assert.ok(titles.includes("Head lamp aftermarket"), "two steps: ABC12345");
  assert.equal(r.json.vendorItems.find((v: any) => v.title === "Head lamp aftermarket").match, "related");
});

test("parts for a vehicle: fitment table or title, year checked, grouped by part type", async () => {
  const r = await call(`/master/vehicle?year=2017&make=honda&model=civic`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const items = r.json.ebay.map((l: any) => [l.itemId, l.fits]);
  assert.deepEqual(items, [["1", "yes"]], "the 2019+ headlight is left out for a 2017");
  assert.ok(r.json.vendor.some((v: any) => v.title === "Lamp, head LH" && v.fits === "likely"));
  assert.deepEqual(r.json.families[0], { family: "headlight", count: 2 });
  const tails = await call(`/master/vehicle?make=chevy&model=silverado&part=tail%20light`);
  assert.deepEqual(tails.json.ebay.map((l: any) => l.itemId), ["2"]);
  assert.equal((await call(`/master/vehicle?make=honda`)).status, 400, "a make alone is too broad");
  const opts = await call(`/master/vehicle/options`);
  assert.deepEqual(opts.json.makes.sort(), ["Honda", "Toyota"]);
  assert.deepEqual((await call(`/master/vehicle/options?make=honda`)).json.models, ["Civic"]);
});

test("bulk lookup: one row per number, best vendor, margin; text in any layout", async () => {
  const r = await call("/master/bulk", "POST", { text: "33100-TBA-A01\n9091902240, 84196789\nNOPE-99999\n33100TBAA01" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const byIn = Object.fromEntries(r.json.rows.map((x: any) => [x.input, x]));
  assert.equal(r.json.rows.length, 4, "the same number twice is one row");
  assert.equal(byIn["33100-TBA-A01"].status, "in_stock");
  assert.equal(byIn["33100-TBA-A01"].ebayPrice, 189);
  assert.equal(byIn["33100-TBA-A01"].bestVendor, "Strict Vendor");
  assert.equal(byIn["33100-TBA-A01"].margin, -21);
  assert.equal(byIn["9091902240"].margin, 7);
  assert.equal(byIn["84196789"].vendorRows, 1);
  assert.equal(byIn["NOPE-99999"].status, "not_found");
  assert.equal((await call("/master/bulk", "POST", { text: "hello there" })).status, 400);
});

test("margins: listings below cost and thin margins flagged", async () => {
  const r = await call("/master/margins");
  assert.equal(r.status, 200);
  assert.equal(r.json.summary.withVendorCost, 2);
  assert.equal(r.json.summary.negative, 1);
  assert.deepEqual(r.json.rows.map((x: any) => [x.itemId, x.margin, x.marginPct]), [["1", -21, -11.1], ["3", 7, 28]]);
  const neg = await call("/master/margins?filter=negative");
  assert.deepEqual(neg.json.rows.map((x: any) => x.itemId), ["1"]);
});

test("suppliers inside a vendor: one sheet per supplier, named in every match with its own lead time", async () => {
  const strict = await Vendor.findOne({ name: "Strict Vendor" });
  const [gulf, fze] = await VendorSheet.create([
    { userId, vendorId: strict!._id, name: "Gulf Spares", leadTimeDays: 2 },
    { userId, vendorId: strict!._id, name: "AutoParts FZE" },
  ]);
  await VendorItem.updateMany({ vendorId: strict!._id, key: { $in: ["c", "d"] } }, { $set: { sheetId: gulf._id } });
  await VendorItem.updateMany({ vendorId: strict!._id, key: "e" }, { $set: { sheetId: fze._id } });

  const s = await call("/master/search?q=90919-02240");
  const coil = s.json.vendorItems.find((v: any) => v.partNumber === "90919-02240");
  assert.equal(coil.vendorName, "Strict Vendor");
  assert.equal(coil.supplier, "Gulf Spares");
  assert.equal(coil.leadTimeDays, 2, "the supplier's own lead time");
  const civic = await call("/master/search?q=33100-TBA-A01");
  const aftermarket = civic.json.vendorItems.find((v: any) => v.title === "Head lamp aftermarket");
  assert.equal(aftermarket.supplier, "AutoParts FZE");
  assert.equal(aftermarket.leadTimeDays, 5, "no own lead time: the vendor's");

  const bulk = await call("/master/bulk", "POST", { text: "33100-TBA-A01" });
  assert.equal(bulk.json.rows[0].bestVendor, "Strict Vendor → Gulf Spares");
  // a vendor's only sheet still names its supplier; an unnamed default sheet doesn't
  const blackline = await Vendor.findOne({ name: "Blackline" });
  const [single] = await VendorSheet.create([{ userId, vendorId: blackline!._id, name: "Stock sheet" }]);
  await VendorItem.updateMany({ vendorId: blackline!._id }, { $set: { sheetId: single._id } });
  const black = await call("/master/search?q=84196789");
  assert.equal(black.json.vendorItems.find((v: any) => v.title === "Lamp, tail RH").supplier, "");
  await VendorSheet.updateOne({ _id: single._id }, { $set: { name: "FEBEST Availability" } });
  const named = await call("/master/search?q=84196789");
  assert.equal(named.json.vendorItems.find((v: any) => v.title === "Lamp, tail RH").supplier, "FEBEST Availability");

  // only that supplier's parts on the vendor page
  const only = await call(`/master/vendors/${strict!._id}/items?sheetId=${gulf._id}`);
  assert.deepEqual(only.json.items.map((i: any) => i.partNumber).sort(), ["33100-TBA-A01", "90919-02240"]);
});

test("vendor stock list: stock / condition / cost filters, sorting, page sizes, conditions", async () => {
  const strict = await Vendor.findOne({ name: "Strict Vendor" });
  const base = `/master/vendors/${strict!._id}/items`;
  const all = await call(`${base}?pageSize=10`);
  assert.equal(all.json.pageSize, 10);
  assert.equal(all.json.total, 3);
  assert.equal((await call(`${base}?pageSize=7`)).json.pageSize, 50, "only the offered sizes");
  // Strict Vendor: rows without a quantity are "unknown" (the coil), the headlamp has 3, the aftermarket 1
  assert.deepEqual((await call(`${base}?show=in_stock`)).json.items.map((i: any) => i.partNumber).sort(), ["33100-TBA-A01", "ABC12345"]);
  assert.deepEqual((await call(`${base}?show=unknown`)).json.items.map((i: any) => i.partNumber), ["90919-02240"]);
  assert.deepEqual((await call(`${base}?minCost=50&maxCost=100`)).json.items.map((i: any) => i.partNumber), ["ABC12345"]);
  assert.deepEqual((await call(`${base}?sort=cost_desc`)).json.items.map((i: any) => i.cost), [210, 60, 18]);
  const p2 = await call(`${base}?pageSize=10&page=2`);
  assert.equal(p2.json.items.length, 0);
  const facets = await call(`/master/vendors/${strict!._id}/facets`);
  assert.equal(facets.status, 200);
  assert.ok(Array.isArray(facets.json.conditions));
  assert.equal(facets.json.sampled, false, "a small vendor: every row counted");
  assert.ok(facets.json.conditions.every((c: any) => typeof c.count === "number"));
});

// ---------------------------------------------------------------- stronger part finding: names, VIN, sides, trust, on-demand fitment

test("models: whole model only, GCC names find the US listing as 'probably fits'", () => {
  const fit = (v: string, row: any) => rowFitsHow(row, parseVehicle(v)!);
  assert.equal(fit("2016 Toyota Corolla", { Year: "2016", Make: "Toyota", Model: "Corolla" })?.how, "yes");
  assert.equal(fit("2022 Toyota Corolla Cross", { Year: "2022", Make: "Toyota", Model: "Corolla" }), null, "a Corolla Cross isn't a Corolla");
  assert.equal(fit("2022 Toyota Corolla", { Year: "2022", Make: "Toyota", Model: "Corolla Cross" }), null);
  assert.equal(fit("2015 Toyota Land Cruiser Prado", { Year: "2015", Make: "Toyota", Model: "Land Cruiser" }), null);
  assert.equal(fit("2020 Mazda CX-30", { Year: "2020", Make: "Mazda", Model: "3" }), null, "the 3 in CX-30 isn't a Mazda 3");
  assert.equal(fit("2016 Mazda 3", { Year: "2016", Make: "Mazda", Model: "3" })?.how, "yes");
  assert.equal(fit("2016 mazda6", { Year: "2016", Make: "Mazda", Model: "6" })?.how, "yes", "another spelling is a plain yes");
  const sunny = fit("2016 Nissan Sunny", { Year: "2016", Make: "Nissan", Model: "Versa" });
  assert.equal(sunny?.how, "likely");
  assert.match(sunny!.note, /Versa/);
  assert.equal(fit("2010 Nissan Sunny", { Year: "2010", Make: "Nissan", Model: "Versa" }), null, "older Sunnys aren't the Versa");
  assert.equal(fit("2018 kia cerato", { Year: "2018", Make: "Kia", Model: "Forte" })?.how, "likely");
  assert.equal(fit("2017 Mercedes C200", { Year: "2017", Make: "Mercedes-Benz", Model: "C300" })?.how, "likely");
  assert.equal(fit("2017 Mercedes C200", { Year: "2017", Make: "Mercedes-Benz", Model: "E300" }), null);
  assert.equal(fit("2017 chevy silverado", { Year: "2017", Make: "Chevrolet", Model: "Silverado 1500" })?.how, "likely");
  assert.equal(fit("2017 silverado 2500", { Year: "2017", Make: "Chevrolet", Model: "Silverado 1500" }), null);
  assert.equal(textFitsHow("Nissan Versa 2012-2019", parseVehicle("2016 Nissan Sunny")!)?.how, "likely");
  assert.equal(textFitsHow("Toyota Corolla Cross 2020-2023", parseVehicle("2021 Toyota Corolla")!), null);
  assert.deepEqual(carNames("Nissan", "Sunny", 2016).map((n) => n.model), ["Sunny", "Versa"]);
});

test("sides: read in English and Arabic; the other side is a conflict, a pair isn't", () => {
  assert.equal(positionLabel(positionsOf("2016-2018 Honda Civic Front Left Headlight")), "front left");
  assert.equal(positionLabel(positionsOf("Lamp, tail RH")), "right");
  assert.equal(positionLabel(positionsOf("فانوس يمين امامي")), "front right");
  assert.equal(positionLabel(positionsOf("Headlights pair LH & RH")), "left & right");
  assert.equal(positionLabel(positionsOf("Rear View Mirror")), "", "rear view isn't a position");
  assert.equal(positionLabel(positionsOf("Chevy Silverado LT tail light")), "", "LT is a trim");
  assert.equal(positionConflict(positionsOf("left headlight"), positionsOf("Headlight Right")), "asked for left, this is right");
  assert.equal(positionConflict(positionsOf("left headlight"), positionsOf("Headlights pair LH & RH")), "");
  assert.equal(positionConflict(positionsOf("left headlight"), positionsOf("Headlight")), "", "unknown side isn't a conflict");
});

test("interchange: only numbers seen on listings / our data count as the same part", () => {
  const r = splitInterchange(
    {
      interchange_numbers: [
        { number: "HO2502165", brand: "", source: "ebay_listings", confidence: "medium" },
        { number: "99999-ZZZ", brand: "", source: "knowledge", confidence: "medium" },
        { number: "LOW-12345", brand: "", source: "our_data", confidence: "low" },
      ],
    },
    "33100TBAA01",
  );
  assert.deepEqual(r.trusted, ["HO2502165"]);
  assert.deepEqual(r.unverified.sort(), ["99999ZZZ", "LOW12345"]);
});

test("VIN: year from the 10th character, maker from the first ones; NHTSA used when it answers; cached", async () => {
  assert.equal(vinYear("1HGCM82633A004352"), 2003);
  assert.equal(vinYear("JN1BV7AR0GM000000"), 2016);
  assert.equal(vinMake("JN1BV7AR0GM000000"), "Nissan");
  assert.equal(vinMake("JTHBK1GG0F2000000"), "Lexus");
  const local = localDecode("JN1BV7AR0GM000000");
  assert.deepEqual([local.make, local.year, local.source], ["Nissan", 2016, "vin"]);
  let fetched = 0;
  vinDeps.fetch = (async () => {
    fetched++;
    return { ok: true, json: async () => ({ Results: [{ Make: "HONDA", Model: "Civic", ModelYear: "2017", DisplacementL: "2.0" }] }) };
  }) as any;
  const d = await decodeVin("2HGFC2F59HH000000");
  assert.deepEqual([d!.make, d!.model, d!.year, d!.liters, d!.source], ["Honda", "Civic", 2017, "2.0", "nhtsa"]);
  await decodeVin("2HGFC2F59HH000000");
  assert.equal(fetched, 1, "decoded once");
  assert.equal(await decodeVin("not a vin"), null);
  // search: a VIN as the vehicle is read as the car
  const r = await call(`/master/search?q=33100-TBA-A01&vehicle=${encodeURIComponent("2HGFC2F59HH000000")}`);
  assert.equal(r.json.vehicle.text, "2017 Honda Civic 2.0L");
  assert.equal(r.json.vehicle.fits, "yes");
  assert.equal(r.json.vehicle.vin.model, "Civic");
  vinDeps.fetch = (async () => {
    throw new Error("offline");
  }) as any;
});

test("search: GCC name, wrong side flagged and not counted, unverified numbers kept apart", async () => {
  const store = await Store.findOne({ userId });
  const extra = await ListingPart.insertMany([
    { userId, storeId: store!._id, itemId: "90", title: "Nissan Versa Sedan Front Bumper Cover", price: 120, quantity: 2, status: "active", currency: "USD", partNumbers: ["620223BA0H"], compat: [{ Year: "2016", Make: "Nissan", Model: "Versa" }], compatCount: 1, detailsAt: new Date() },
  ]);
  try {
    const sunny = await call(`/master/search?q=62022-3BA0H&vehicle=${encodeURIComponent("2016 Nissan Sunny")}`);
    assert.equal(sunny.json.vehicle.fits, "likely");
    assert.match(sunny.json.vehicle.reason, /Versa/);
    assert.equal(sunny.json.listings[0].fits, true);
    assert.match(sunny.json.listings[0].fitNote, /Versa/);

    // wrong side: asked for the right headlight, listing 1 is the left one
    const right = await call(`/master/search?q=${encodeURIComponent("civic headlight right")}`);
    const one = right.json.listings.find((l: any) => l.itemId === "1");
    const four = right.json.listings.find((l: any) => l.itemId === "4");
    assert.equal(one.positionConflict, "asked for right, this is left");
    assert.equal(four.positionConflict, "");
    assert.ok(right.json.listings.indexOf(four) < right.json.listings.indexOf(one), "the right side first");

    const pn = await call(`/master/search?q=33100-TBA-A01&vehicle=${encodeURIComponent("2017 Honda Civic right")}`);
    assert.equal(pn.json.vehicle.position, "right");
    assert.equal(pn.json.availability.ebayQuantity, 0, "a left headlight isn't stock for a right one");

    // an interchange number only Claude named: shown as "possible", not "same part"
    await PartResearch.create({
      userId, partNumber: "84196789", norm: "84196789", interchange: [],
      result: { interchange_numbers: [{ number: "620223BA0H", brand: "", source: "knowledge", confidence: "medium" }], fitment: [] },
    });
    const tail = await call(`/master/search?q=84196789`);
    const bumper = tail.json.listings.find((l: any) => l.itemId === "90");
    assert.equal(bumper.match, "possible");
    assert.equal(tail.json.availability.ebayListings, 1, "only the tail lamp counts");
  } finally {
    await ListingPart.deleteMany({ _id: { $in: extra.map((x) => x._id) } });
    await PartResearch.deleteMany({ userId, norm: "84196789" });
  }
});

test("search: listings not read yet are read from eBay during the search (a few)", async () => {
  const store = await Store.findOne({ userId });
  await ListingPart.create({ userId, storeId: store!._id, itemId: "91", title: "Toyota RAV4 Water Pump 16100-29415", price: 60, quantity: 1, status: "active", currency: "USD", partNumbers: ["1610029415"] });
  const reads: string[] = [];
  searchDeps.onDemand = true;
  searchDeps.loadDetails = async (storeId, itemId) => {
    reads.push(itemId);
    await ListingPart.updateOne({ storeId, itemId }, { $set: { compat: [{ Year: "2014", Make: "Toyota", Model: "RAV4" }], compatCount: 1, detailsAt: new Date(), detailsError: "" } });
    return true;
  };
  try {
    const r = await call(`/master/search?q=16100-29415&vehicle=${encodeURIComponent("2014 toyota rav4")}`);
    assert.deepEqual(reads, ["91"]);
    assert.equal(r.json.readNow, 1);
    assert.equal(r.json.vehicle.fits, "yes", "the fitment read just now answers the question");
    assert.equal(r.json.missingDetails, 0);
    await call(`/master/search?q=16100-29415`);
    assert.deepEqual(reads, ["91"], "read once");
  } finally {
    searchDeps.onDemand = false;
    await ListingPart.deleteMany({ storeId: store!._id, itemId: "91" });
  }
});

test("keywords: a part name holding a position word stays the part ('فانوس خلفي' is a tail lamp, 'rear light' too)", () => {
  for (const q of ["فانوس خلفي يمين", "rear light right", "tail light left"]) {
    const conds = keywordConditions(q);
    assert.ok(conds.some((rx) => rx.test("Lamp, tail RH")), q);
    assert.ok(!conds.every((rx) => rx.test("Lamp, head LH")), `${q}: not a headlight`);
    assert.ok(!conds.some((rx) => /left|right|يمين/.test(rx.source) && !/tail|خلفي/.test(rx.source)), `${q}: side words aren't title words`);
  }
});

test("vehicle check: a vendor row whose title names the car counts, also under the car's other name", async () => {
  const v = await Vendor.findOne({ userId, name: "Blackline" });
  const row = await VendorItem.create({ userId, vendorId: v!._id, key: "versa-tail", partNumber: "89105742", partNumbers: ["89105742"], title: "2012-2019 Nissan Versa Left Tail Light", fitment: "2019 Nissan", quantity: 1 });
  try {
    const r = await call(`/master/search?q=89105742&vehicle=${encodeURIComponent("2016 Nissan Sunny")}`);
    const hit = r.json.vendorItems.find((x: any) => x.partNumber === "89105742");
    assert.equal(hit.fits, true);
    assert.match(hit.fitNote, /Versa/);
    assert.equal(r.json.vehicle.fits, "likely");
    assert.match(r.json.vehicle.reason, /Versa/);
    const civic = await call(`/master/search?q=89105742&vehicle=${encodeURIComponent("2016 Honda Civic")}`);
    assert.equal(civic.json.vehicle.fits, "no");
  } finally {
    await VendorItem.deleteOne({ _id: row._id });
  }
});
