/* PartsBazar360 Quotations: the list, the builder, company details, printing, WhatsApp, backup. Data stays in this browser. */
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = PB.esc;

// ------------------------------------------------------------ storage (chrome.storage in the extension, localStorage elsewhere)
const store =
  typeof chrome !== "undefined" && chrome.storage && chrome.storage.local
    ? { get: (keys) => chrome.storage.local.get(keys), set: (obj) => chrome.storage.local.set(obj) }
    : {
        get: async (keys) => Object.fromEntries(keys.map((k) => [k, JSON.parse(localStorage.getItem("pb360." + k) || "null")]).filter(([, v]) => v !== null)),
        set: async (obj) => Object.entries(obj).forEach(([k, v]) => localStorage.setItem("pb360." + k, JSON.stringify(v))),
      };

let S; // settings
let Q = []; // quotes, newest first
let C = {}; // number counters

function withDefaults(s) {
  const d = PB.DEFAULT_SETTINGS;
  return { ...d, ...(s || {}), bank: { ...d.bank, ...((s && s.bank) || {}) } };
}
async function load() {
  const d = await store.get(["settings", "quotes", "counters"]);
  S = withDefaults(d.settings);
  Q = Array.isArray(d.quotes) ? d.quotes : [];
  C = d.counters || {};
}
let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 350);
}
function saveNow() {
  clearTimeout(saveTimer);
  return store.set({ settings: S, quotes: Q, counters: C });
}
window.addEventListener("beforeunload", () => saveNow());

function nextNumber(prefix) {
  const day = PB.dayKey();
  const code = (S.numberCode || "").trim().toUpperCase();
  const key = `${prefix}|${code}|${day}`;
  let n = C[key] || 0;
  let num;
  do {
    n += 1;
    num = PB.makeNumber(prefix, code, day, n);
  } while (Q.some((q) => q.number === num || q.invoiceNumber === num));
  C[key] = n;
  return num;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2200);
}
const statusPill = (st) => {
  const s = PB.STATUSES.find((x) => x.key === st) || PB.STATUSES[0];
  return `<span class="pill ${s.key}">${s.label}</span>`;
};
const opts = (list, cur) => list.map((o) => {
  const [v, l] = Array.isArray(o) ? o : typeof o === "object" ? [o.key, o.label] : [o, o || "—"];
  return `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${esc(l)}</option>`;
}).join("");

// ------------------------------------------------------------ router
function route() {
  const h = location.hash || "#/";
  $$(".top nav a").forEach((a) => a.classList.toggle("on", (a.dataset.nav === "settings") === h.startsWith("#/settings")));
  $("#who").innerHTML = S.preparedBy ? `Prepared by <b>${esc(S.preparedBy)}</b>${S.numberCode ? ` · ${esc(S.numberCode.toUpperCase())}` : ""}` : "";
  if (!S.preparedBy && !h.startsWith("#/settings")) return (location.hash = "#/settings");
  if (h.startsWith("#/q/")) {
    const q = Q.find((x) => x.id === h.slice(4));
    return q ? editor(q) : (location.hash = "#/");
  }
  if (h.startsWith("#/settings")) return settingsView();
  return listView();
}
window.addEventListener("hashchange", route);

// ------------------------------------------------------------ list
let listFilter = { text: "", status: "" };
function listView() {
  cur = null;
  document.title = "Quotations · PartsBazar360";
  $("#view").innerHTML = `
    <div class="list-head">
      <div><h1>Quotations</h1><div class="sub">${Q.length} saved in this browser · numbers start with ${esc(PB.makeNumber("QT", S.numberCode, PB.dayKey(), 1).replace(/-01$/, "-…"))}</div></div>
      <div class="spacer"></div>
      <button class="btn" data-act="export">Back up</button>
      <label class="btn">Restore<input type="file" accept=".json,application/json" data-act="import" hidden /></label>
      <button class="btn primary" data-act="new">+ New quotation</button>
    </div>
    ${Q.length ? `
    <div class="filters">
      <input type="search" id="f-text" placeholder="Search number, customer, phone, car or part" value="${esc(listFilter.text)}" />
      <select id="f-status">${opts([["", "All statuses"], ...PB.STATUSES.map((s) => [s.key, s.label])], listFilter.status)}</select>
    </div>
    <table class="list"><thead><tr><th>Number</th><th>Date</th><th>Customer</th><th>Vehicle</th><th>Parts</th><th class="r">Total</th><th>Status</th></tr></thead><tbody id="rows"></tbody></table>`
    : `<div class="empty"><b>No quotations yet</b>Press <i>New quotation</i> to make the first one. Everything is saved in this browser.</div>`}`;
  if (Q.length) {
    renderRows();
    $("#f-text").addEventListener("input", (e) => { listFilter.text = e.target.value; renderRows(); });
    $("#f-status").addEventListener("change", (e) => { listFilter.status = e.target.value; renderRows(); });
  }
}
function renderRows() {
  const words = listFilter.text.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = Q.filter((q) => {
    if (listFilter.status && q.status !== listFilter.status) return false;
    if (!words.length) return true;
    const hay = [q.number, q.invoiceNumber, q.customer.name, q.customer.phone, q.customer.company, PB.vehicleText(q.vehicle), q.vehicle.vin, ...q.items.map((i) => `${i.description} ${i.partNumber}`)].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  $("#rows").innerHTML = rows.length
    ? rows.map((q) => `<tr class="click" data-open="${esc(q.id)}">
        <td><div class="num">${esc(q.number)}</div>${q.invoiceNumber ? `<div class="hint">${esc(q.invoiceNumber)}</div>` : ""}</td>
        <td>${esc(PB.docDate(q.createdAt))}${q.createdBy ? `<div class="hint">${esc(q.createdBy)}</div>` : ""}</td>
        <td>${esc(q.customer.name || "—")}${q.customer.phone ? `<div class="hint">${esc(q.customer.phone)}</div>` : ""}</td>
        <td>${esc(PB.vehicleText(q.vehicle) || "—")}</td>
        <td>${esc((q.items[0] && q.items[0].description) || "—")}${q.items.length > 1 ? `<span class="hint"> +${q.items.length - 1} more</span>` : ""}</td>
        <td class="r num">${esc(PB.fmt(PB.totals(q).total, q.currency))}</td>
        <td>${statusPill(q.status)}</td></tr>`).join("")
    : `<tr><td colspan="7" class="hint" style="padding:24px;text-align:center">Nothing matches</td></tr>`;
}

function createQuote() {
  const q = PB.newQuote(S, nextNumber("QT"));
  Q.unshift(q);
  saveNow();
  location.hash = "#/q/" + q.id;
}

// ------------------------------------------------------------ editor
let cur = null; // the quote being edited
let docKind = "quote";
let waKind = "quote";

const getPath = (o, p) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
function setPath(o, p, v) {
  const ks = p.split(".");
  const last = ks.pop();
  ks.reduce((a, k) => a[k], o)[last] = v;
}

function editor(q) {
  if (cur !== q) { docKind = q.status === "invoiced" || q.status === "paid" ? "invoice" : "quote"; waKind = q.status === "paid" ? "thanks" : "quote"; }
  cur = q;
  document.title = `${q.number} · PartsBazar360`;
  const v = (p) => esc(getPath(q, p) ?? "");
  const text = (p, label, extra = "") => `<label class="field"><span>${label}</span><input type="text" data-p="${p}" value="${v(p)}" ${extra}/></label>`;
  const area = (p, label, extra = "") => `<label class="field"><span>${label}</span><textarea data-p="${p}" rows="2" ${extra}>${v(p)}</textarea></label>`;
  const radio = (p, list) => `<div class="radio">${list.map(([val, l]) => `<label><input type="radio" name="${p}" data-p="${p}" data-re value="${val}"${getPath(q, p) === val ? " checked" : ""}/>${l}</label>`).join("")}</div>`;

  $("#view").innerHTML = `
    <div class="ed-top">
      <a href="#/" class="btn small">← All quotations</a>
      <h1>${esc(q.number)}${q.invoiceNumber ? ` <span class="hint">· ${esc(q.invoiceNumber)}</span>` : ""}</h1>
      ${statusPill(q.status)}
      <div class="spacer"></div>
      <select data-p="status" data-re style="width:140px" title="Status">${opts(PB.STATUSES, q.status)}</select>
      ${q.invoiceNumber ? "" : `<button class="btn" data-act="invoice">Make tax invoice</button>`}
      ${q.status === "paid" ? "" : `<select data-act="paid" style="width:170px" title="Mark paid"><option value="">Mark paid…</option>${opts(Object.entries(PB.PAID_HOW), "")}</select>`}
      <button class="btn" data-act="duplicate">Duplicate</button>
      <button class="btn danger" data-act="delete">Delete</button>
    </div>
    <div class="ed">
      <div class="ed-form" id="form">
        <div class="card">
          <h2>Customer</h2>
          <div class="grid g3">
            ${text("customer.name", "Name")}${text("customer.phone", "WhatsApp / phone", 'placeholder="+971 50 123 4567"')}${text("customer.email", "Email")}
            ${text("customer.company", "Company / garage")}${text("customer.trn", "Customer TRN")}${text("customer.address", "Address")}
          </div>
        </div>
        <div class="card">
          <h2>Vehicle</h2>
          <div class="grid g4">${text("vehicle.year", "Year")}${text("vehicle.make", "Make")}${text("vehicle.model", "Model")}${text("vehicle.vin", "VIN / chassis")}</div>
        </div>
        <div class="card">
          <div class="row"><h2 style="margin:0">Parts</h2><div class="spacer"></div><button class="btn small" data-act="add-item">+ Add part</button></div>
          <div id="items" style="margin-top:10px"></div>
        </div>
        <div class="card">
          <h2>Prices & VAT</h2>
          <div class="grid g4">
            <label class="field"><span>Currency</span><select data-p="currency">${opts(PB.CURRENCIES, q.currency)}</select></label>
            <label class="field"><span>VAT %</span><input type="number" min="0" step="0.5" data-p="vatRate" data-n value="${v("vatRate")}"/></label>
            <label class="field"><span>Discount</span><input type="number" min="0" step="any" data-p="discount" data-n value="${v("discount")}"/></label>
            <label class="field"><span>Valid for (working days)</span><input type="number" min="0" step="1" data-p="validityDays" data-n value="${v("validityDays")}"/></label>
          </div>
          <div style="margin-top:10px">${radio("vatMode", [["add", "Prices without VAT (add VAT)"], ["included", "Prices include VAT"], ["none", "No VAT (export)"]])}</div>
        </div>
        <div class="card">
          <h2>Delivery</h2>
          ${radio("delivery.method", [["ship", "Deliver to customer"], ["pickup", "Self pickup from warehouse"]])}
          ${q.delivery.method === "ship" ? `<div class="grid g3" style="margin-top:10px">
            <label class="field"><span>Delivery charge</span><input type="number" min="0" step="any" data-p="delivery.cost" data-n data-null value="${q.delivery.cost == null ? "" : esc(q.delivery.cost)}" placeholder="Empty = ask for location"/><small>0 = free · empty = to be confirmed</small></label>
            <div class="span2">${area("delivery.address", "Delivery address")}</div></div>` : ""}
        </div>
        <div class="card">
          <h2>Payment</h2>
          ${radio("payment.method", [["link", "Payment link"], ["cod", "Cash on delivery"], ["pickup", "Pay at pickup"], ["transfer", "Bank transfer"]])}
          ${q.payment.method === "link" ? `<div style="margin-top:10px">${text("payment.link", "Payment link (optional)", 'placeholder="https://…"')}</div>` : ""}
          ${q.payment.method === "transfer" && !(S.bank.iban || S.bank.accountNumber) ? `<div class="hint" style="margin-top:8px">Add the bank details in <a href="#/settings">Company details</a> so they show on the document.</div>` : ""}
        </div>
        <div class="card">
          <h2>Notes on the document</h2>
          <textarea data-p="notes" rows="3" placeholder="Anything the customer should know">${v("notes")}</textarea>
        </div>
        <div class="card">
          <h2>WhatsApp message</h2>
          <div class="wa-box">
            <div class="seg" id="wa-kind">${[["quote", "Quotation"], ["follow", "Follow-up"], ["thanks", "Payment received"]].map(([k, l]) => `<button data-wa="${k}" class="${waKind === k ? "on" : ""}">${l}</button>`).join("")}</div>
            <textarea id="wa-text"></textarea>
            <div class="row">
              <button class="btn wa" data-act="wa-open">Open in WhatsApp</button>
              <button class="btn" data-act="wa-copy">Copy message</button>
              <span class="hint">Then attach the PDF in the chat.</span>
            </div>
          </div>
        </div>
      </div>
      <div class="ed-side">
        <div class="preview-bar">
          <div class="seg" id="doc-kind"><button data-kind="quote" class="${docKind === "quote" ? "on" : ""}">Quotation</button><button data-kind="invoice" class="${docKind === "invoice" ? "on" : ""}"${q.invoiceNumber ? "" : " disabled title=\"Make the tax invoice first\""}>Tax invoice</button></div>
          <div class="spacer"></div>
          <button class="btn primary" data-act="print">Print / Save as PDF</button>
        </div>
        <div class="preview" id="preview"></div>
        <div class="total-line"><span>Total</span><b id="total"></b></div>
      </div>
    </div>`;
  renderItems();
  refresh();
  waFill();
}

function renderItems() {
  const q = cur;
  $("#items").innerHTML = `<table class="items"><thead><tr><th style="width:34%">Part</th><th>Part no. / brand</th><th>Condition</th><th style="width:64px">Qty</th><th style="width:100px">Unit price</th><th class="r" style="width:96px">Line</th><th></th></tr></thead><tbody>
    ${q.items.map((it, i) => `<tr class="it">
      <td><input type="text" data-i="${i}" data-f="description" value="${esc(it.description)}" placeholder="e.g. Front bumper"/>
          <select data-i="${i}" data-f="warranty" style="margin-top:4px">${opts(PB.WARRANTIES.map((w) => [w, w || "Warranty: none shown"]), it.warranty)}</select></td>
      <td><input type="text" data-i="${i}" data-f="partNumber" value="${esc(it.partNumber)}" placeholder="Part number"/>
          <input type="text" data-i="${i}" data-f="brand" value="${esc(it.brand)}" placeholder="Brand" style="margin-top:4px"/></td>
      <td><select data-i="${i}" data-f="condition" data-re>${opts([["", "Condition"], ...PB.CONDITIONS.map((c) => [c, c])], it.condition)}</select>
          ${it.condition ? `<select data-i="${i}" data-f="conditionType" style="margin-top:4px">${opts([["", "Type"], ...(PB.CONDITION_TYPES[it.condition] || []).map((c) => [c, c])], it.conditionType)}</select>` : ""}</td>
      <td><input type="number" min="0" step="1" data-i="${i}" data-f="qty" data-n value="${esc(it.qty)}"/></td>
      <td><input type="number" min="0" step="any" data-i="${i}" data-f="unitPrice" data-n value="${esc(it.unitPrice)}"/></td>
      <td class="r line-total" data-lt="${i}"></td>
      <td><button class="x" data-del="${i}" title="Remove part">×</button></td>
    </tr>`).join("")}
    </tbody></table>
    ${q.items.length ? "" : `<div class="hint" style="padding:8px 4px">No parts yet. Press <i>Add part</i>.</div>`}`;
}

function refresh() {
  const q = cur;
  const t = PB.totals(q);
  $("#preview").innerHTML = PB.renderDocument(q, S, docKind);
  $("#total").textContent = PB.fmt(t.total, q.currency);
  $$("[data-lt]").forEach((el) => {
    const l = t.lines[+el.dataset.lt];
    el.textContent = l ? PB.fmt(q.vatMode === "none" ? l.net : l.gross, q.currency) : "";
  });
}

function touch() {
  cur.updatedAt = new Date().toISOString();
  Q.sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
  saveSoon();
}

function readValue(el) {
  if (el.dataset.n !== undefined) {
    if (el.value.trim() === "") return el.dataset.null !== undefined ? null : 0;
    const n = parseFloat(el.value);
    return Number.isFinite(n) ? n : 0;
  }
  return el.value;
}

function onEditorInput(e) {
  const el = e.target;
  if (!cur || !el.closest("#view")) return;
  if (el.id === "wa-text") return;
  if (el.dataset.p) {
    if (el.type === "radio" && !el.checked) return;
    setPath(cur, el.dataset.p, readValue(el));
  } else if (el.dataset.i !== undefined && el.dataset.f) {
    const it = cur.items[+el.dataset.i];
    it[el.dataset.f] = readValue(el);
    if (el.dataset.f === "condition") it.conditionType = "";
  } else return;
  touch();
  if (el.dataset.re !== undefined && e.type === "change") {
    if (el.dataset.i !== undefined) { renderItems(); refresh(); }
    else { const y = window.scrollY; editor(cur); window.scrollTo(0, y); }
    return;
  }
  refresh();
  waFill();
}

function waMessage() {
  return waKind === "follow" ? PB.followUpMessage(cur, S) : waKind === "thanks" ? PB.thankYouMessage(cur, S) : PB.quoteMessage(cur, S);
}
function waFill() {
  const ta = $("#wa-text");
  if (ta) ta.value = waMessage();
}

function printDoc() {
  saveNow();
  const q = cur;
  const root = $("#print-root");
  root.innerHTML = PB.renderDocument(q, S, docKind);
  const before = document.title;
  const no = docKind === "invoice" ? q.invoiceNumber : q.number;
  document.title = [no, q.customer.name].filter(Boolean).join(" - ");
  document.body.classList.add("printing");
  const done = () => {
    document.body.classList.remove("printing");
    root.innerHTML = "";
    document.title = before;
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  const img = root.querySelector("img");
  const go = () => setTimeout(() => window.print(), 50);
  if (img && !img.complete) { img.onload = go; img.onerror = go; } else go();
}

// ------------------------------------------------------------ company details
function settingsView() {
  cur = null;
  document.title = "Company details · PartsBazar360";
  const v = (p) => esc(getPath(S, p) ?? "");
  const text = (p, label, extra = "") => `<label class="field"><span>${label}</span><input type="text" data-s="${p}" value="${v(p)}" ${extra}/></label>`;
  const area = (p, label, rows = 3) => `<label class="field"><span>${label}</span><textarea data-s="${p}" rows="${rows}">${v(p)}</textarea></label>`;
  const first = !S.preparedBy;
  $("#view").innerHTML = `
    <div class="list-head">
      <div><h1>${first ? "Welcome" : "Company details"}</h1><div class="sub">${first ? "Enter your name and initials first. The company details below are already filled in." : "Shown on every quotation and invoice made in this browser."}</div></div>
      <div class="spacer"></div>
      <button class="btn" data-act="export-company">Share company details</button>
      <label class="btn">Load company details<input type="file" accept=".json,application/json" data-act="import-company" hidden /></label>
      ${first ? "" : `<a class="btn primary" href="#/">Done</a>`}
    </div>
    <div class="card">
      <h2>You</h2>
      <div class="grid g3">
        ${text("preparedBy", "Your name", 'placeholder="e.g. Ahmed"')}
        <label class="field"><span>Your initials in the numbers</span><input type="text" data-s="numberCode" value="${v("numberCode")}" maxlength="5" placeholder="e.g. AK" style="text-transform:uppercase"/><small>QT-<b>AK</b>-261217-01. Each team member uses different initials so numbers never clash.</small></label>
        ${first ? `<div style="align-self:end"><button class="btn primary" data-act="start">Start making quotations</button></div>` : ""}
      </div>
    </div>
    <div class="card">
      <h2>Company</h2>
      <div class="grid g3">
        ${text("brand", "Brand")}${text("tagline", "Tagline")}${text("legalName", "Legal name")}
        ${text("phone", "Phone")}${text("email", "Email")}${text("website", "Website")}
        ${text("trn", "TRN")}${text("mapLink", "Warehouse map link", 'placeholder="https://maps.app.goo.gl/…"')}
        <div></div>
        <div class="span3">${area("address", "Address", 2)}</div>
      </div>
    </div>
    <div class="card">
      <h2>Bank details (shown only when filled in)</h2>
      <div class="grid g3">${text("bank.bankName", "Bank")}${text("bank.accountName", "Account name")}${text("bank.accountNumber", "Account no.")}${text("bank.iban", "IBAN")}${text("bank.swift", "SWIFT / BIC")}${text("bank.branch", "Branch")}</div>
    </div>
    <div class="card">
      <h2>Defaults for new quotations</h2>
      <div class="grid g3">
        <label class="field"><span>Currency</span><select data-s="currency">${opts(PB.CURRENCIES, S.currency)}</select></label>
        <label class="field"><span>VAT %</span><input type="number" min="0" step="0.5" data-s="vatRate" data-n value="${v("vatRate")}"/></label>
        <label class="field"><span>Valid for (working days)</span><input type="number" min="0" step="1" data-s="validityDays" data-n value="${v("validityDays")}"/></label>
      </div>
    </div>
    <div class="card">
      <h2>Wording</h2>
      <div class="grid g2">
        ${area("terms", "Quotation terms", 4)}${area("invoiceTerms", "Invoice terms", 4)}
        ${text("guaranteeTitle", "Guarantee title")}${area("guarantee", "Guarantee text", 2)}
      </div>
    </div>`;
}
function onSettingsInput(e) {
  const el = e.target;
  if (!el.dataset.s) return;
  let val = readValue(el);
  if (el.dataset.s === "numberCode") val = String(val).toUpperCase().replace(/[^A-Z0-9]/g, "");
  setPath(S, el.dataset.s, val);
  saveSoon();
  if (el.dataset.s === "preparedBy" || el.dataset.s === "numberCode")
    $("#who").innerHTML = S.preparedBy ? `Prepared by <b>${esc(S.preparedBy)}</b>${S.numberCode ? ` · ${esc(S.numberCode)}` : ""}` : "";
}

// ------------------------------------------------------------ backup / restore
function download(name, data) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
const readJson = (file) => file.text().then((t) => JSON.parse(t));

async function importBackup(file) {
  let d;
  try { d = await readJson(file); } catch { return alert("That file isn't a quotations backup."); }
  if (!d || d.app !== "pb360-quotations" || !Array.isArray(d.quotes)) return alert("That file isn't a quotations backup.");
  let added = 0, updated = 0;
  for (const q of d.quotes) {
    if (!q || !q.id || !q.number || !Array.isArray(q.items)) continue;
    const i = Q.findIndex((x) => x.id === q.id);
    if (i < 0) { Q.push(q); added++; }
    else if ((q.updatedAt || "") > (Q[i].updatedAt || "")) { Q[i] = q; updated++; }
  }
  for (const [k, n] of Object.entries(d.counters || {})) C[k] = Math.max(C[k] || 0, Number(n) || 0);
  Q.sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
  await saveNow();
  toast(`Restored: ${added} new, ${updated} updated`);
  route();
}
const COMPANY_KEYS = ["brand", "tagline", "legalName", "address", "phone", "email", "website", "trn", "mapLink", "bank", "currency", "vatRate", "validityDays", "terms", "invoiceTerms", "guaranteeTitle", "guarantee"];
async function importCompany(file) {
  let d;
  try { d = await readJson(file); } catch { return alert("That file isn't a company details file."); }
  if (!d || d.app !== "pb360-company" || !d.company) return alert("That file isn't a company details file.");
  const keep = { preparedBy: S.preparedBy, numberCode: S.numberCode };
  const picked = Object.fromEntries(COMPANY_KEYS.filter((k) => k in d.company).map((k) => [k, d.company[k]]));
  S = withDefaults({ ...S, ...picked, ...keep });
  await saveNow();
  toast("Company details loaded");
  settingsView();
}

// ------------------------------------------------------------ events
document.addEventListener("input", (e) => (cur ? onEditorInput(e) : onSettingsInput(e)));
document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.dataset.act === "import" && el.files[0]) return importBackup(el.files[0]).finally(() => (el.value = ""));
  if (el.dataset.act === "import-company" && el.files[0]) return importCompany(el.files[0]).finally(() => (el.value = ""));
  if (el.dataset.act === "paid" && cur) {
    if (!el.value) return;
    if (!cur.invoiceNumber) { cur.invoiceNumber = nextNumber("INV"); cur.invoicedAt = new Date().toISOString(); }
    cur.status = "paid";
    cur.paidHow = el.value;
    cur.paidAt = new Date().toISOString();
    docKind = "invoice";
    waKind = "thanks";
    touch();
    saveNow();
    toast("Marked as paid");
    return editor(cur);
  }
  if (cur) onEditorInput(e);
});

document.addEventListener("click", async (e) => {
  const open = e.target.closest("[data-open]");
  if (open) return (location.hash = "#/q/" + open.dataset.open);
  const kindBtn = e.target.closest("[data-kind]");
  if (kindBtn && !kindBtn.disabled) {
    docKind = kindBtn.dataset.kind;
    $$("#doc-kind button").forEach((b) => b.classList.toggle("on", b === kindBtn));
    return refresh();
  }
  const waBtn = e.target.closest("[data-wa]");
  if (waBtn) {
    waKind = waBtn.dataset.wa;
    $$("#wa-kind button").forEach((b) => b.classList.toggle("on", b === waBtn));
    return waFill();
  }
  const del = e.target.closest("[data-del]");
  if (del && cur) {
    cur.items.splice(+del.dataset.del, 1);
    touch();
    renderItems();
    refresh();
    return waFill();
  }
  const btn = e.target.closest("[data-act]");
  if (!btn || btn.tagName === "INPUT" || btn.tagName === "SELECT") return;
  const act = btn.dataset.act;
  if (act === "new") return createQuote();
  if (act === "start") {
    if (!S.preparedBy.trim()) { toast("Enter your name first"); return $('[data-s="preparedBy"]').focus(); }
    await saveNow();
    return (location.hash = "#/");
  }
  if (act === "export") return download(`pb360-quotations-backup-${PB.dayKey()}.json`, { app: "pb360-quotations", version: 1, exportedAt: new Date().toISOString(), by: S.preparedBy, quotes: Q, counters: C });
  if (act === "export-company") return download("pb360-company-details.json", { app: "pb360-company", version: 1, company: Object.fromEntries(COMPANY_KEYS.map((k) => [k, S[k]])) });
  if (!cur) return;
  if (act === "add-item") {
    cur.items.push(PB.emptyItem());
    touch();
    renderItems();
    refresh();
    const inputs = $$('[data-f="description"]');
    return inputs[inputs.length - 1].focus();
  }
  if (act === "invoice") {
    cur.invoiceNumber = nextNumber("INV");
    cur.invoicedAt = new Date().toISOString();
    if (cur.status !== "paid") cur.status = "invoiced";
    docKind = "invoice";
    touch();
    saveNow();
    toast(`Tax invoice ${cur.invoiceNumber} made`);
    return editor(cur);
  }
  if (act === "duplicate") {
    const now = new Date().toISOString();
    const copy = { ...JSON.parse(JSON.stringify(cur)), id: PB.newQuote(S, "").id, number: nextNumber("QT"), invoiceNumber: "", status: "draft", invoicedAt: null, paidAt: null, paidHow: "", createdBy: S.preparedBy, createdAt: now, updatedAt: now };
    Q.unshift(copy);
    saveNow();
    toast(`Copied as ${copy.number}`);
    return (location.hash = "#/q/" + copy.id);
  }
  if (act === "delete") {
    const warn = cur.invoiceNumber ? `\n\nIt already has tax invoice ${cur.invoiceNumber}.` : "";
    if (!confirm(`Delete ${cur.number}? This can't be undone.${warn}`)) return;
    Q = Q.filter((x) => x !== cur);
    cur = null;
    await saveNow();
    toast("Deleted");
    return (location.hash = "#/");
  }
  if (act === "print") return printDoc();
  if (act === "wa-copy") {
    await navigator.clipboard.writeText($("#wa-text").value);
    return toast("Message copied");
  }
  if (act === "wa-open") {
    window.open(PB.waLink(cur.customer.phone, $("#wa-text").value), "_blank", "noopener");
    if (waKind === "quote" && cur.status === "draft") {
      cur.status = "sent";
      touch();
      saveNow();
      editor(cur);
    }
  }
});

// keep the editor's view of a quote in sync if another tab changes the data
if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local" || document.hasFocus()) return;
    await load();
    if (cur) cur = Q.find((x) => x.id === cur.id) || null;
    route();
  });
}

load().then(route);
