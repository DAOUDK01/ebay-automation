/** A fake eBay seller with more than 25,000 active listings, for the full listing read. */
import assert from "node:assert/strict";

export const DAY = 86_400_000;
export const N = 26_000;
export const START = Date.now();
/** id -> end time: spread over the next 31 days, like monthly renewals */
export const catalog = Array.from({ length: N }, (_, i) => ({ id: String(100_000 + i), end: START + 60_000 + Math.floor((i / N) * 31 * DAY) }));

/** eBay's side: GetSellerList over `listings` (which a test may change while it is being read). */
export function bigSeller(listings: { id: string; end: number }[], o: { before?: (n: number, from: number, page: number) => Error | string | void; uncounted?: number } = {}) {
  let n = 0;
  const calls: string[] = [];
  const obj = (l: { id: string; end: number }) => ({
    ItemID: l.id, Title: `Part ${l.id}`, SKU: `S${l.id}`, Quantity: "3", ListingType: "FixedPriceItem", WatchCount: "2",
    SellingStatus: { CurrentPrice: { "#text": "10.5", "@_currencyID": "USD" }, QuantitySold: "1", ListingStatus: l.end > Date.now() - 5000 ? "Active" : "Completed" },
    PictureDetails: { PictureURL: [`https://img/${l.id}.jpg`, "https://img/b.jpg"] },
    ListingDetails: { EndTime: new Date(l.end).toISOString() },
  });
  return {
    calls,
    async call(name: string, xml: string): Promise<any> {
      calls.push(name);
      n++;
      if (name === "GetMyeBaySelling") {
        return xml.includes("<ActiveList>")
          ? { ActiveList: { ItemArray: { Item: listings.slice(0, 200).map(obj) }, PaginationResult: { TotalNumberOfPages: "125", TotalNumberOfEntries: "25000" } } }
          : {};
      }
      assert.equal(name, "GetSellerList");
      const at = (tag: string) => Date.parse(new RegExp(`<${tag}>([^<]+)<`).exec(xml)![1]);
      const page = Number(/<PageNumber>(\d+)</.exec(xml)![1]);
      const [from, to] = [at("EndTimeFrom"), at("EndTimeTo")];
      assert.ok(to - from < 120 * DAY, "eBay refuses 120 days or more");
      const special = o.before?.(n, from, page);
      if (special instanceof Error) throw special;
      const rows = listings.filter((l) => l.end >= from && l.end < to);
      const pages = Math.ceil(rows.length / 200);
      const shown = special === "repeat" ? rows.slice(0, 200) : special === "empty" ? [] : rows.slice((page - 1) * 200, page * 200);
      return {
        ItemArray: shown.length ? { Item: shown.map(obj) } : "",
        PaginationResult: { TotalNumberOfPages: special === "nopages" ? "" : String(pages), TotalNumberOfEntries: String(rows.length + (rows.length ? (o.uncounted ?? 0) : 0)) },
      };
    },
  };
}

