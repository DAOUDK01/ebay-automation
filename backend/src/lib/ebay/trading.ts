/** eBay Trading API (XML). Used because it works for ALL listings, including ones created in Seller Hub. */
import { XMLParser } from "fast-xml-parser";
import { env } from "../../config/env";
import { logger, sleep } from "../logger";
import { readSellerList, SELLING_CAP_PAGES } from "./sellerList";
import type { ActiveListings, ActiveListingSummary, CompatRow, EbayItem, ListingChanges, PackageDetails, Specifics } from "./types";

const COMPAT_LEVEL = "1349";
const ARRAY_TAGS = new Set([
  "Item", "NameValueList", "Value", "Compatibility", "Errors", "ShippingServiceOptions", "PictureURL",
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ARRAY_TAGS.has(name),
});

export class EbayApiError extends Error {}

/** eBay answered 518: the app's call limit is used up. Not retried (only a push that can be stopped waits). */
export class EbayRateLimited extends EbayApiError {
  constructor(public callName: string, detail: string) {
    super(`eBay's call limit for this app is used up (${callName}, error 518) - not retried. ${detail}`.trim());
  }
}

/** Trading API <Site> code -> numeric site id (header X-EBAY-API-SITEID). eBay Motors items live on site 100. */
const SITE_IDS: Record<string, number> = {
  US: 0, eBayMotors: 100, Canada: 2, UK: 3, Australia: 15, Austria: 16, France: 71, Germany: 77,
  Italy: 101, Spain: 186, Ireland: 205, CanadaFrench: 210, HongKong: 201, Singapore: 216,
};
export const siteIdFor = (site: string | undefined, fallback = 0) =>
  site && site in SITE_IDS ? SITE_IDS[site] : fallback;

export const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export const txt = (v: any): string => {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") return String(v["#text"] ?? "");
  return String(v);
};
const num = (v: any) => Number(txt(v) || 0) || 0;

export function htmlToText(html: string, limit = 2500): string {
  return (html || "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

/** <ItemCompatibilityList> -> rows like { Year, Make, Model, Trim, Engine } (eBay catalog spelling). */
export function parseCompatibility(it: any): CompatRow[] {
  const out: CompatRow[] = [];
  for (const c of it?.ItemCompatibilityList?.Compatibility ?? []) {
    const row: CompatRow = {};
    for (const nv of c.NameValueList ?? []) {
      const n = txt(nv.Name);
      if (n) row[n] = txt((nv.Value ?? [])[0]);
    }
    if (Object.keys(row).length) out.push(row);
  }
  return out;
}

/** <ShippingPackageDetails> -> kg / cm (eBay may store English lbs+oz / inches or Metric kg+g / cm). */
export function parsePackage(pd: any): PackageDetails | undefined {
  if (!pd) return undefined;
  const unitOf = (el: any) => String((el && typeof el === "object" && el["@_unit"]) || "").toLowerCase();
  const n = (el: any) => Number(txt(el)) || 0;
  const metric = txt(pd.MeasurementUnit) === "Metric";
  const toCm = (el: any) => {
    const v = n(el);
    const u = unitOf(el);
    return u === "cm" || (!u && metric) ? v : u === "mm" ? v / 10 : v * 2.54; // default inches
  };
  const major = n(pd.WeightMajor);
  const minor = n(pd.WeightMinor);
  const mu = unitOf(pd.WeightMajor);
  const weightKg = mu === "kg" || (!mu && metric) ? major + minor / 1000 : major * 0.45359237 + minor * 0.028349523;
  const pkg = {
    weightKg: Math.round(weightKg * 100) / 100,
    lengthCm: Math.round(toCm(pd.PackageLength) * 10) / 10,
    widthCm: Math.round(toCm(pd.PackageWidth) * 10) / 10,
    heightCm: Math.round(toCm(pd.PackageDepth) * 10) / 10,
  };
  return pkg.weightKg || pkg.lengthCm || pkg.widthCm || pkg.heightCm ? pkg : undefined;
}

/** Pure function: Trading GetItem <Item> object -> normalized EbayItem. Exported for tests. */
export function normalizeItem(itemId: string, it: any): EbayItem {
  const specifics: Specifics = {};
  for (const nv of it.ItemSpecifics?.NameValueList ?? []) {
    const name = txt(nv.Name);
    if (name) specifics[name] = (nv.Value ?? []).map(txt).filter(Boolean);
  }
  const compat = parseCompatibility(it);
  const pics = it.PictureDetails?.PictureURL ?? [];
  return {
    itemId,
    title: txt(it.Title),
    subtitle: txt(it.SubTitle),
    sku: txt(it.SKU),
    listingType: txt(it.ListingType),
    categoryId: txt(it.PrimaryCategory?.CategoryID),
    categoryName: txt(it.PrimaryCategory?.CategoryName),
    conditionId: txt(it.ConditionID),
    condition: txt(it.ConditionDisplayName),
    price: num(it.StartPrice),
    currency: it.StartPrice?.["@_currencyID"] ?? "USD",
    quantity: num(it.Quantity),
    quantitySold: num(it.SellingStatus?.QuantitySold),
    watchCount: num(it.WatchCount),
    hasVariations: it.Variations !== undefined,
    variationNames: (it.Variations?.VariationSpecificsSet?.NameValueList ?? []).map((nv: any) => txt(nv.Name)),
    itemSpecifics: specifics,
    compatibilityCount: compat.length,
    compatibilitySample: compat.slice(0, 25),
    compatibilityAll: compat,
    shipping: {
      options: (it.ShippingDetails?.ShippingServiceOptions ?? []).map((so: any) => ({
        service: txt(so.ShippingService),
        cost: txt(so.ShippingServiceCost) || "0",
        free: txt(so.FreeShipping) === "true",
      })),
      dispatchDays: txt(it.DispatchTimeMax),
      policy: txt(it.SellerProfiles?.SellerShippingProfile?.ShippingProfileName),
      policyId: txt(it.SellerProfiles?.SellerShippingProfile?.ShippingProfileID),
      location: txt(it.Location),
      package: parsePackage(it.ShippingPackageDetails),
    },
    pictureCount: pics.length,
    imageUrl: txt(pics[0]),
    pictures: pics.map(txt).filter(Boolean),
    descriptionText: htmlToText(txt(it.Description)),
    descriptionHtml: txt(it.Description),
    conditionDescription: txt(it.ConditionDescription),
    url: txt(it.ListingDetails?.ViewItemURL),
    site: txt(it.Site),
  };
}

const compatXml = (rows: CompatRow[]) =>
  rows
    .map((row) => {
      const nvs = Object.entries(row)
        .filter(([k, v]) => v && !k.startsWith("_"))
        .map(([k, v]) => `<NameValueList><Name>${xmlEscape(k)}</Name><Value>${xmlEscape(v)}</Value></NameValueList>`)
        .join("");
      return `<Compatibility>${nvs}</Compatibility>`;
    })
    .join("");

/** CDATA can't contain "]]>" - split it across two sections. */
const cdata = (s: string) => `<![CDATA[${s.replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;

/** Pure function: ListingChanges -> request body for ReviseFixedPriceItem. Exported for tests. */
export function buildReviseXml(itemId: string, changes: ListingChanges): string {
  const parts = [`<ItemID>${xmlEscape(itemId)}</ItemID>`];
  const deleteFields: string[] = [];
  if (changes.title) parts.push(`<Title>${xmlEscape(changes.title)}</Title>`);
  if (changes.price) parts.push(`<StartPrice>${changes.price.toFixed(2)}</StartPrice>`);
  if (changes.quantity !== undefined) parts.push(`<Quantity>${Math.max(0, Math.floor(changes.quantity))}</Quantity>`);
  if (changes.description !== undefined) parts.push(`<Description>${cdata(changes.description)}</Description>`);
  if (changes.shippingPolicyId) {
    parts.push(
      `<SellerProfiles><SellerShippingProfile><ShippingProfileID>${xmlEscape(changes.shippingPolicyId)}</ShippingProfileID></SellerShippingProfile></SellerProfiles>`,
    );
  }
  if (changes.packageDetails) {
    const p = changes.packageDetails;
    const kg = Math.floor(p.weightKg);
    const g = Math.round((p.weightKg - kg) * 1000);
    parts.push(
      `<ShippingPackageDetails><MeasurementUnit>Metric</MeasurementUnit>` +
        `<PackageDepth unit="cm">${Math.ceil(p.heightCm)}</PackageDepth><PackageLength unit="cm">${Math.ceil(p.lengthCm)}</PackageLength>` +
        `<PackageWidth unit="cm">${Math.ceil(p.widthCm)}</PackageWidth>` +
        `<WeightMajor unit="kg">${kg}</WeightMajor><WeightMinor unit="gm">${g}</WeightMinor></ShippingPackageDetails>`,
    );
  }
  if (changes.itemSpecifics) {
    const nvs = Object.entries(changes.itemSpecifics)
      .map(([name, values]) => {
        const vals = values.filter(Boolean).map((v) => `<Value>${xmlEscape(v)}</Value>`).join("");
        return vals ? `<NameValueList><Name>${xmlEscape(name)}</Name>${vals}</NameValueList>` : "";
      })
      .join("");
    parts.push(`<ItemSpecifics>${nvs}</ItemSpecifics>`);
  }
  if (changes.compatibilityReplace) {
    // manual edit: the full list replaces whatever eBay has; empty list = remove all fitment
    if (changes.compatibilityReplace.length) {
      parts.push(`<ItemCompatibilityList><ReplaceAll>true</ReplaceAll>${compatXml(changes.compatibilityReplace)}</ItemCompatibilityList>`);
    } else {
      deleteFields.push("Item.ItemCompatibilityList");
    }
  } else if (changes.compatibilityAdd?.length) {
    parts.push(`<ItemCompatibilityList><ReplaceAll>false</ReplaceAll>${compatXml(changes.compatibilityAdd)}</ItemCompatibilityList>`);
  }
  return `<Item>${parts.join("")}</Item>${deleteFields.map((f) => `<DeleteField>${f}</DeleteField>`).join("")}`;
}

/** eBay errors that mean "try again later" (10007 = System error. Unable to process your request): read calls
 *  (Get...) are retried; a write is not, since eBay may have done it before failing. */
export const TRANSIENT_CODES = ["10007"];

/** The caller gave up (Pause, cancel) while the call waited to retry: it was not sent again. */
export class CallStopped extends Error {}

/** <Item> from GetMyeBaySelling or GetSellerList */
const listingSummary = (it: any): ActiveListingSummary => ({
  itemId: txt(it.ItemID),
  title: txt(it.Title),
  sku: txt(it.SKU),
  price: num(it.SellingStatus?.CurrentPrice),
  quantitySold: num(it.SellingStatus?.QuantitySold),
  watchCount: num(it.WatchCount),
  listingType: txt(it.ListingType),
  imageUrl: txt(it.PictureDetails?.GalleryURL) || txt([it.PictureDetails?.PictureURL].flat()[0]),
});

/** The wait before a retry. With `giveUp`, it ends within seconds of the caller giving up. */
async function retryWait(ms: number, giveUp?: () => Promise<boolean>) {
  if (!giveUp) return sleep(ms);
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await giveUp()) throw new CallStopped("stopped - not sent again");
    await sleep(Math.min(2000, Math.max(1, until - Date.now())));
  }
}

export class TradingClient {
  constructor(private getToken: () => Promise<string>, private siteId = 0) {}

  async call(name: string, innerXml: string, retries = 3, siteId = this.siteId, giveUp?: () => Promise<boolean>): Promise<any> {
    const body =
      `<?xml version="1.0" encoding="utf-8"?><${name}Request xmlns="urn:ebay:apis:eBLBaseComponents">` +
      `<ErrorLanguage>en_US</ErrorLanguage><WarningLevel>High</WarningLevel>${innerXml}</${name}Request>`;
    let lastError = "";
    for (let attempt = 1; attempt <= retries; attempt++) {
      // outside the network retry: a rejected/expired account token is not a network blip - fail at once
      const token = await this.getToken();
      if (attempt > 1 && (await giveUp?.())) throw new CallStopped("stopped - not sent again");
      let res: Response;
      try {
        res = await fetch(`${env.ebay.apiBase}/ws/api.dll`, {
          method: "POST",
          headers: {
            "X-EBAY-API-COMPATIBILITY-LEVEL": COMPAT_LEVEL,
            "X-EBAY-API-CALL-NAME": name,
            "X-EBAY-API-SITEID": String(siteId),
            "X-EBAY-API-IAF-TOKEN": token,
            "Content-Type": "text/xml",
          },
          body,
          // never wait forever on eBay: a hung request froze whole batches (the network retry handles it)
          signal: AbortSignal.timeout(90_000),
        });
      } catch (e: any) {
        lastError = String(e?.message ?? e);
        logger.warn(`${name} network error, retry ${attempt}`, e);
        if (attempt < retries) await retryWait(10_000 * attempt, giveUp);
        continue;
      }
      if (res.status >= 500) {
        lastError = `HTTP ${res.status}`;
        logger.warn(`${name} HTTP ${res.status}, retry ${attempt}`);
        if (attempt < retries) await retryWait(10_000 * attempt, giveUp);
        continue;
      }
      const doc = parser.parse(await res.text());
      const root = doc[`${name}Response`] ?? {};
      const ack = txt(root.Ack);
      const errors: any[] = root.Errors ?? [];
      if (ack === "Success" || ack === "Warning") return root;
      const msgs = errors
        .filter((e) => txt(e.SeverityCode) === "Error")
        .map((e) => `[${txt(e.ErrorCode)}] ${txt(e.LongMessage)}`);
      if (msgs.some((m) => m.startsWith("[518]"))) {
        // Waiting 30 min (x3) inside a job froze the worker for every store. Only a caller that can give up
        // mid-wait (a push, via Pause/cancel) waits; reads fail at once and their job backs off instead.
        if (!giveUp) throw new EbayRateLimited(name, msgs.find((m) => m.startsWith("[518]"))!.slice(6));
        logger.warn("eBay daily call limit reached - waiting 30 min");
        await retryWait(30 * 60_000, giveUp);
        continue;
      }
      if (name.startsWith("Get") && msgs.length && msgs.every((m) => TRANSIENT_CODES.some((c) => m.startsWith(`[${c}]`))) && attempt < retries) {
        // eBay's own "System error ... try again later": a later try usually works (it failed whole listing syncs)
        lastError = msgs.join("; ");
        logger.warn(`${name} ${lastError}, retry ${attempt}`);
        await retryWait(10_000 * attempt, giveUp);
        continue;
      }
      throw new EbayApiError(`${name} failed: ${msgs.join("; ") || `HTTP ${res.status}`}`);
    }
    throw new EbayApiError(`${name} failed after ${retries} attempts${lastError ? `: ${lastError}` : ""}`);
  }

  async getUserId(): Promise<string> {
    const root = await this.call("GetUser", "");
    return txt(root.User?.UserID);
  }

  async activeListingsPage(page: number, perPage = 200): Promise<{ items: ActiveListingSummary[]; pages: number; missing?: boolean; warned?: boolean }> {
    const root = await this.call(
      "GetMyeBaySelling",
      `<ActiveList><Include>true</Include><Pagination><EntriesPerPage>${perPage}</EntriesPerPage>` +
        `<PageNumber>${page}</PageNumber></Pagination></ActiveList><DetailLevel>ReturnAll</DetailLevel>`,
    );
    const active = root.ActiveList;
    // no block: an empty list - or, with errors/warnings, a reply that broke off (see allActiveListings)
    if (!active) return { items: [], pages: 0, missing: true, warned: (root.Errors ?? []).length > 0 };
    const items = (active.ItemArray?.Item ?? []).map(listingSummary);
    return { items, pages: num(active.PaginationResult?.TotalNumberOfPages) };
  }

  /** Every active listing. Throws when the read breaks off, so a partial list never counts as the whole one. */
  async allActiveListings(): Promise<ActiveListings> {
    const out: ActiveListings = [];
    for (let page = 1; ; page++) {
      let p = await this.activeListingsPage(page);
      // a missing first page is usually an empty list, but eBay has also left out 25,000 listings once: ask again
      if (p.missing && page === 1) p = await this.activeListingsPage(page);
      if (p.missing) {
        if (page === 1 && !p.warned) return out; // really no active listings
        throw new EbayApiError(`GetMyeBaySelling: the active list broke off at page ${page} (${out.length} listings read)`);
      }
      // eBay shows at most 25,000 here: read a store this large by end date instead
      if (page === 1 && p.pages >= SELLING_CAP_PAGES) {
        const all = await readSellerList(this);
        if (all.complete) {
          const list: ActiveListings = all.items.map(listingSummary);
          if (all.missing) list.partial = `${all.missing} listings changed while reading`;
          return list;
        }
        // too many for eBay's daily calls, or the read broke off: carry on with the 25,000 eBay shows here, and end nothing
        out.partial = all.problem;
      }
      out.push(...p.items);
      if (page >= p.pages) return out;
      if (!p.items.length) throw new EbayApiError(`GetMyeBaySelling: page ${page} of ${p.pages} came back empty (${out.length} listings read)`);
    }
  }

  async getItem(itemId: string): Promise<EbayItem> {
    const root = await this.call(
      "GetItem",
      `<ItemID>${xmlEscape(itemId)}</ItemID><DetailLevel>ReturnAll</DetailLevel>` +
        `<IncludeItemSpecifics>true</IncludeItemSpecifics><IncludeItemCompatibilityList>true</IncludeItemCompatibilityList>` +
        `<IncludeWatchCount>true</IncludeWatchCount>`,
    );
    const it = (root.Item ?? [])[0];
    if (!it) throw new EbayApiError(`GetItem returned no item for ${itemId}`);
    return normalizeItem(itemId, it);
  }

  /** The seller's shipping (fulfillment) business policies. */
  async getShippingPolicies(): Promise<{ id: string; name: string }[]> {
    const root = await this.call("GetUserPreferences", "<ShowSellerProfilePreferences>true</ShowSellerProfilePreferences>");
    const raw = root.SellerProfilePreferences?.SupportedSellerProfiles?.SupportedSellerProfile ?? [];
    const list = Array.isArray(raw) ? raw : [raw];
    return list
      .filter((p: any) => txt(p.ProfileType) === "SHIPPING")
      .map((p: any) => ({ id: txt(p.ProfileID), name: txt(p.ProfileName) }))
      .filter((p) => p.id && p.name);
  }

  /** Compatibility table + item specifics of ANY public listing - used to learn fitment and specifics
   *  from other listings of the same part number (one call per reference listing). */
  async getItemCompatibility(itemId: string): Promise<{ itemId: string; title: string; rows: CompatRow[]; specifics: Specifics }> {
    const root = await this.call(
      "GetItem",
      `<ItemID>${xmlEscape(itemId)}</ItemID><IncludeItemCompatibilityList>true</IncludeItemCompatibilityList>` +
        `<IncludeItemSpecifics>true</IncludeItemSpecifics>` +
        `<OutputSelector>Item.ItemID</OutputSelector><OutputSelector>Item.Title</OutputSelector>` +
        `<OutputSelector>Item.ItemCompatibilityList</OutputSelector><OutputSelector>Item.ItemSpecifics</OutputSelector>`,
    );
    const it = (root.Item ?? [])[0];
    const specifics: Specifics = {};
    for (const nv of it?.ItemSpecifics?.NameValueList ?? []) {
      const name = txt(nv.Name);
      if (name) specifics[name] = (nv.Value ?? []).map(txt).filter(Boolean);
    }
    return { itemId, title: txt(it?.Title), rows: parseCompatibility(it), specifics };
  }

  /** Returns warning messages (if any). Throws on failure.
   *  `site` = the listing's <Site> from GetItem (e.g. "eBayMotors"), so the revise goes to the right eBay site. */
  async reviseItem(itemId: string, changes: ListingChanges, site?: string, giveUp?: () => Promise<boolean>): Promise<string[]> {
    const root = await this.call("ReviseFixedPriceItem", buildReviseXml(itemId, changes), 3, siteIdFor(site, this.siteId), giveUp);
    return (root.Errors ?? []).map((e: any) => txt(e.LongMessage)).filter(Boolean);
  }
}
