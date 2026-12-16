/* PartsBazar360 quotations: defaults, maths (same as the web tool), WhatsApp texts and the A4 document. */
"use strict";

const PB = (() => {
  const CURRENCIES = ["AED", "SAR", "QAR", "OMR", "KWD", "BHD", "USD", "EUR", "GBP"];
  const STATUSES = [
    { key: "draft", label: "Draft" },
    { key: "sent", label: "Sent" },
    { key: "accepted", label: "Accepted" },
    { key: "invoiced", label: "Invoiced" },
    { key: "paid", label: "Paid" },
    { key: "cancelled", label: "Cancelled" },
  ];
  const CONDITIONS = ["New", "Used", "Refurbished"];
  const CONDITION_TYPES = {
    New: ["New Genuine", "New OEM", "New Aftermarket"],
    Used: ["Used Original", "Used Aftermarket"],
    Refurbished: ["Refurbished Original", "Refurbished Aftermarket"],
  };
  const WARRANTIES = ["", "No warranty", "14-day fit guarantee", "1 month", "3 months", "6 months", "1 year"];
  const PAID_HOW = { online: "Paid online", warehouse: "Paid at our warehouse", cod: "Cash on delivery", transfer: "Bank transfer" };

  const DEFAULT_SETTINGS = {
    preparedBy: "",
    numberCode: "",
    brand: "PartsBazar360",
    tagline: "Genuine parts, precisely matched.",
    legalName: "BLACK LINE USED AUTO SPARE PARTS TR. L.L.C",
    address: "Plot No. 6532-2, Sajaa Scrap Market, Sajaa Industrial Area,\nOpp. Sajaa Police Station, Sharjah, United Arab Emirates",
    phone: "+971 56 497 4989",
    email: "info@blacklineautoparts.com",
    website: "partsbazar360.com",
    trn: "104067750000003",
    mapLink: "",
    bank: { bankName: "", accountName: "BLACK LINE USED AUTO SPARE PARTS TR. L.L.C", accountNumber: "", iban: "", swift: "", branch: "" },
    currency: "AED",
    vatRate: 5,
    validityDays: 5,
    terms:
      "Prices are subject to stock availability at the time of order.\nPlease confirm your vehicle's make, model, year and VIN (chassis number) before payment.\nThe order is confirmed once payment is received (cash on delivery: on delivery; self pickup: at our warehouse).",
    invoiceTerms: "Please keep this invoice for any return or exchange.",
    guaranteeTitle: "14-DAY FIT GUARANTEE",
    guarantee: "If it fits, it's yours. If it doesn't, return it within 14 days in the same condition for a refund or exchange.",
  };

  const emptyItem = () => ({ description: "", partNumber: "", brand: "", condition: "", conditionType: "", warranty: "", qty: 1, unitPrice: 0 });

  function newQuote(s, number) {
    const now = new Date().toISOString();
    return {
      id: "q" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      number,
      invoiceNumber: "",
      status: "draft",
      customer: { name: "", phone: "", email: "", company: "", address: "", trn: "" },
      vehicle: { make: "", model: "", year: "", vin: "" },
      items: [emptyItem()],
      currency: s.currency || "AED",
      vatMode: "add",
      vatRate: Number(s.vatRate) || 0,
      discount: 0,
      delivery: { method: "ship", cost: null, address: "" },
      payment: { method: "link", link: "" },
      validityDays: Number(s.validityDays) || 0,
      notes: "",
      createdBy: s.preparedBy || "",
      invoicedAt: null,
      paidAt: null,
      paidHow: "",
      createdAt: now,
      updatedAt: now,
    };
  }

  // ------------------------------------------------------------ maths
  const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

  /** "add" = prices without VAT (VAT on top), "included" = prices with VAT, "none" = no VAT. Shipping is taxed like parts. */
  function computeTotals(lines, o) {
    const rate = o.vatMode === "none" ? 0 : Math.max(0, Number(o.vatRate) || 0) / 100;
    const net = (entered) => (o.vatMode === "included" ? entered / (1 + rate) : entered);
    const entered = (l) => Math.max(0, Number(l.qty) || 0) * Math.max(0, Number(l.unitPrice) || 0);
    const outLines = lines.map((l) => {
      const n = net(entered(l));
      return { net: r2(n), vat: r2(n * rate), gross: r2(n * (1 + rate)) };
    });
    const itemsNet = lines.reduce((a, l) => a + net(entered(l)), 0);
    const discountNet = Math.min(itemsNet, net(Math.max(0, Number(o.discount) || 0)));
    const shippingNet = net(Math.max(0, Number(o.shipping) || 0));
    const taxable = itemsNet - discountNet + shippingNet;
    const vat = taxable * rate;
    return {
      lines: outLines,
      itemsNet: r2(itemsNet),
      discountNet: r2(discountNet),
      shippingNet: r2(shippingNet),
      taxable: r2(taxable),
      vat: r2(vat),
      total: r2(taxable + vat),
    };
  }

  const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
  const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
  function under1000(n) {
    const h = Math.floor(n / 100);
    const rest = n % 100;
    const parts = [];
    if (h) parts.push(`${ONES[h]} hundred`);
    if (rest) parts.push(rest < 20 ? ONES[rest] : TENS[Math.floor(rest / 10)] + (rest % 10 ? `-${ONES[rest % 10]}` : ""));
    return parts.join(" ");
  }
  function numberToWords(n) {
    n = Math.floor(Math.abs(n));
    if (n === 0) return "zero";
    const scales = ["", "thousand", "million", "billion"];
    const out = [];
    for (let i = 0; n > 0 && i < scales.length; i++) {
      const chunk = n % 1000;
      if (chunk) out.unshift(`${under1000(chunk)}${scales[i] ? ` ${scales[i]}` : ""}`);
      n = Math.floor(n / 1000);
    }
    return out.join(" ");
  }
  const CURRENCY_WORDS = {
    AED: ["UAE Dirhams", "Fils"], SAR: ["Saudi Riyals", "Halalas"], QAR: ["Qatari Riyals", "Dirhams"], OMR: ["Omani Rials", "Baisa"],
    KWD: ["Kuwaiti Dinars", "Fils"], BHD: ["Bahraini Dinars", "Fils"], USD: ["US Dollars", "Cents"], EUR: ["Euros", "Cents"], GBP: ["Pounds Sterling", "Pence"],
  };
  const SUB_UNITS = { OMR: 1000, KWD: 1000, BHD: 1000 };
  function amountInWords(amount, currency) {
    const cur = String(currency || "").toUpperCase();
    const [main, sub] = CURRENCY_WORDS[cur] || [cur, "Cents"];
    const subUnits = SUB_UNITS[cur] || 100;
    const whole = Math.floor(amount + 1e-9);
    const frac = Math.round((amount - whole) * subUnits);
    const cap = (s) => s.replace(/(^|[\s-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
    let s = `${cap(numberToWords(whole))} ${main}`;
    if (frac > 0) s += ` and ${cap(numberToWords(frac))} ${sub}`;
    return `${s} Only`;
  }

  function totals(q) {
    const t = computeTotals(q.items, { vatMode: q.vatMode, vatRate: q.vatRate, discount: q.discount, shipping: q.delivery.method === "ship" ? q.delivery.cost : 0 });
    t.inWords = amountInWords(t.total, q.currency);
    return t;
  }

  const fmtNum = (n, cur) => {
    const dp = ["OMR", "KWD", "BHD"].includes(cur) ? 3 : 2;
    return Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  };
  const fmt = (n, cur) => `${cur} ${fmtNum(n, cur)}`;
  const vehicleText = (v) => [v.year, v.make, v.model].filter(Boolean).join(" ");

  /** N working days (Mon–Fri) after the date */
  function validUntil(from, days) {
    const d = new Date(from);
    let left = days;
    while (left > 0) {
      d.setDate(d.getDate() + 1);
      const wd = d.getDay();
      if (wd !== 0 && wd !== 6) left--;
    }
    return d;
  }
  const docDate = (d) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "");

  /** QT-261217-01 / INV-AK-261217-03 */
  function dayKey(at = new Date()) {
    return `${String(at.getFullYear()).slice(2)}${String(at.getMonth() + 1).padStart(2, "0")}${String(at.getDate()).padStart(2, "0")}`;
  }
  function makeNumber(prefix, code, day, n) {
    const mid = (code || "").trim() ? `${code.trim().toUpperCase()}-` : "";
    return `${prefix}-${mid}${day}-${String(n).padStart(2, "0")}`;
  }

  // ------------------------------------------------------------ WhatsApp texts
  function quoteMessage(q, s) {
    const t = totals(q);
    const lines = q.items.map((it, i) => {
      const bits = [it.partNumber && `Part no. ${it.partNumber}`, it.brand, it.conditionType || it.condition, it.warranty && it.warranty !== "No warranty" && `Warranty: ${it.warranty}`].filter(Boolean);
      return `${i + 1}. *${it.description || "Part"}*${it.qty > 1 ? ` x${it.qty}` : ""}\n   ${bits.join(" · ")}${bits.length ? "\n   " : ""}${fmt(t.lines[i] ? t.lines[i].gross : 0, q.currency)}`;
    });
    const veh = vehicleText(q.vehicle);
    const vat = q.vatMode === "none" ? "" : ` (incl. ${q.vatRate}% VAT)`;
    const delivery =
      q.delivery.method === "pickup"
        ? `Self pickup from our warehouse${s.mapLink ? `: ${s.mapLink}` : ""}`
        : q.delivery.cost === null
          ? "Delivery: please share your location for the delivery charge"
          : `Delivery: ${q.delivery.cost ? fmt(q.delivery.cost, q.currency) : "free"}`;
    const pay =
      q.payment.method === "link"
        ? q.payment.link ? `Pay online: ${q.payment.link}` : "We will send you a payment link"
        : q.payment.method === "cod" ? "Payment: cash on delivery"
          : q.payment.method === "pickup" ? "Payment: at pickup"
            : "Payment: bank transfer (details on the quotation)";
    return [
      `Hello${q.customer.name ? ` ${q.customer.name}` : ""}, thank you for contacting ${s.brand}.`,
      "",
      `*Quotation ${q.number}*${veh ? ` for your ${veh}` : ""}:`,
      "",
      ...lines,
      "",
      delivery,
      `*Total: ${fmt(t.total, q.currency)}*${vat}`,
      pay,
      "",
      `This price is valid for ${q.validityDays} working days. Please confirm your VIN (chassis number) so we can double-check the fit.`,
      `${s.brand} · ${s.phone}`,
    ].join("\n");
  }
  const followUpMessage = (q, s) =>
    `Hello${q.customer.name ? ` ${q.customer.name}` : ""}, just checking in on quotation ${q.number}${q.items[0] && q.items[0].description ? ` for the ${q.items[0].description}` : ""}. The part is still available and the price is held for you. Shall we go ahead?\n\n${s.brand} · ${s.phone}`;
  const thankYouMessage = (q, s) =>
    `Thank you for your order${q.customer.name ? `, ${q.customer.name}` : ""}! Your payment for ${q.invoiceNumber || q.number} (${fmt(totals(q).total, q.currency)}) is received. ${q.delivery.method === "pickup" ? "Your part is ready for pickup at our warehouse." : "We will let you know when your part is on the way."}\n\n${s.brand} · ${s.phone}`;
  const waLink = (phone, text) => {
    const digits = String(phone || "").replace(/\D/g, "").replace(/^00/, "");
    return digits.length >= 8 ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`;
  };

  // ------------------------------------------------------------ the A4 document
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "").trim()) ? String(u).trim() : "");
  const label = (en, ar) => `<div class="d-label"><span>${esc(en)}</span>${ar ? `<span dir="rtl" class="d-ar">${esc(ar)}</span>` : ""}</div>`;

  function renderDocument(q, s, kind) {
    const t = totals(q);
    const invoice = kind === "invoice";
    const paid = invoice && q.status === "paid";
    const vat = q.vatMode !== "none";
    const veh = vehicleText(q.vehicle);
    const issued = invoice ? q.invoicedAt || q.updatedAt : q.createdAt;
    const guarantee = q.items.some((i) => i.warranty && i.warranty !== "No warranty") && (s.guarantee || s.guaranteeTitle);
    const bank = s.bank || {};
    const hasBank = !paid && (bank.iban || bank.accountNumber || bank.bankName);
    const deliveryText =
      q.delivery.method === "pickup" ? "Self pickup from our warehouse"
        : q.delivery.cost === null ? "Delivery: charge confirmed once you share your location"
          : `Delivery to your address${q.delivery.cost ? "" : " (free)"}`;
    const payText = paid
      ? PAID_HOW[q.paidHow] || "Paid"
      : q.payment.method === "link" ? "Pay online (secure payment link)"
        : q.payment.method === "cod" ? "Cash on delivery"
          : q.payment.method === "pickup" ? "Pay at pickup"
            : "Bank transfer";
    const num = (n) => fmtNum(n, q.currency);
    const payLink = safeUrl(q.payment.link);

    const metaRows = [
      [invoice ? "Invoice no." : "Quotation no.", invoice ? q.invoiceNumber || "—" : q.number, true],
      invoice ? ["Quotation ref.", q.number] : null,
      ["Date", docDate(issued)],
      !invoice && q.validityDays > 0 ? ["Valid until", docDate(validUntil(q.createdAt, q.validityDays))] : null,
      s.trn && vat ? ["TRN", s.trn] : null,
    ].filter(Boolean);

    const items = q.items.length
      ? q.items.map((it, i) => {
          const line = t.lines[i] || { net: 0, vat: 0, gross: 0 };
          const qty = Number(it.qty) || 0;
          const unitNet = qty > 0 ? line.net / qty : 0;
          const meta = [it.partNumber && `Part no. ${it.partNumber}`, it.brand, it.conditionType || it.condition].filter(Boolean).join(" · ");
          return `<tr class="d-row">
            <td class="d-muted">${i + 1}</td>
            <td><div class="d-ink d-medium">${esc(it.description || "Part")}</div>${meta ? `<div class="d-muted">${esc(meta)}</div>` : ""}${it.warranty ? `<div class="d-warranty">Warranty: ${esc(it.warranty)}</div>` : ""}</td>
            <td class="d-r">${esc(qty)}</td>
            <td class="d-r">${num(vat ? unitNet : it.unitPrice)}</td>
            ${vat ? `<td class="d-r">${line.vat.toFixed(2)}</td>` : ""}
            <td class="d-r d-ink d-medium">${num(vat ? line.gross : line.net)}</td>
          </tr>`;
        }).join("")
      : `<tr><td colspan="6" class="d-empty">No parts yet</td></tr>`;

    const bankRows = [["Bank", bank.bankName], ["Account name", bank.accountName], ["Account no.", bank.accountNumber], ["IBAN", bank.iban], ["SWIFT / BIC", bank.swift], ["Branch", bank.branch]]
      .filter(([, v]) => v)
      .map(([k, v]) => `<tr><td class="d-muted d-pr">${esc(k)}</td><td class="d-ink d-medium d-break">${esc(v)}</td></tr>`)
      .join("");
    const terms = invoice ? s.invoiceTerms : s.terms;

    return `<article class="doc">
      <header class="d-head">
        <div>
          <img src="pb360.svg" alt="${esc(s.brand)}" class="d-logo" />
          <div class="d-sub">${esc(s.brand)} · Motor parts marketplace</div>
        </div>
        <div class="d-r">
          <div class="d-title">${invoice ? "Tax Invoice" : "Quotation"}</div>
          <div dir="rtl" class="d-title-ar">${invoice ? "فاتورة ضريبية" : "عرض سعر"}</div>
          <table class="d-meta"><tbody>${metaRows.map(([k, v, b]) => `<tr><td class="d-muted d-pr d-r">${esc(k)}</td><td class="d-r${b ? " d-ink d-bold" : ""}">${esc(v)}</td></tr>`).join("")}</tbody></table>
        </div>
      </header>
      <div class="d-rule"></div>

      <section class="d-two">
        <div class="d-box">
          ${label(invoice ? "Bill to" : "Quotation for", invoice ? "فاتورة إلى" : "عرض سعر إلى")}
          <div class="d-name">${esc(q.customer.name || "Customer")}</div>
          ${q.customer.company ? `<div>${esc(q.customer.company)}</div>` : ""}
          ${q.customer.phone ? `<div>${esc(q.customer.phone)}</div>` : ""}
          ${q.customer.email ? `<div>${esc(q.customer.email)}</div>` : ""}
          ${q.customer.address ? `<div class="d-pre">${esc(q.customer.address)}</div>` : ""}
          ${q.customer.trn ? `<div>TRN ${esc(q.customer.trn)}</div>` : ""}
          ${veh || q.vehicle.vin ? `<div class="d-split"><span class="d-muted">Vehicle </span><span class="d-ink d-medium">${esc(veh)}</span>${q.vehicle.vin ? `<span class="d-muted"> · VIN ${esc(q.vehicle.vin)}</span>` : ""}</div>` : ""}
        </div>
        <div class="d-box">
          ${label("Delivery & payment", "التوصيل والدفع")}
          <div class="d-ink d-medium">${esc(deliveryText)}</div>
          ${q.delivery.method === "ship" && q.delivery.address ? `<div class="d-pre">${esc(q.delivery.address)}</div>` : ""}
          ${q.delivery.method === "pickup" ? `<div class="d-pre">${esc(s.address)}</div>` : ""}
          <div class="d-split"><span class="d-muted">Payment </span><span class="d-ink d-medium">${esc(payText)}</span>${paid && q.paidAt ? `<span class="d-muted"> · ${esc(docDate(q.paidAt))}</span>` : ""}</div>
          ${!paid && q.payment.method === "link" && payLink ? `<a href="${esc(payLink)}" class="d-link">${esc(payLink)}</a>` : ""}
        </div>
      </section>

      <table class="d-items">
        <thead><tr>
          <th class="d-w7">#</th><th>Description</th><th class="d-w10 d-r">Qty</th><th class="d-w24 d-r">Unit price</th>
          ${vat ? `<th class="d-w18 d-r">VAT ${esc(q.vatRate)}%</th>` : ""}<th class="d-w26 d-r">Amount</th>
        </tr></thead>
        <tbody>${items}</tbody>
      </table>

      <section class="d-totals">
        <div class="d-words">
          ${label("Amount in words", "المبلغ بالحروف")}
          <div class="d-ink d-medium d-italic">${esc(t.inWords)}</div>
          ${!vat ? `<div class="d-note">No VAT charged (export / outside the UAE).</div>` : ""}
          ${paid ? `<div class="d-paid"><div class="d-paid-big">PAID</div><div class="d-paid-small">${esc(docDate(q.paidAt))} · ${esc(PAID_HOW[q.paidHow] || "")}</div></div>` : ""}
        </div>
        <table class="d-sum"><tbody>
          <tr><td class="d-muted">Subtotal${vat ? " (excl. VAT)" : ""}</td><td class="d-r">${fmt(t.itemsNet, q.currency)}</td></tr>
          ${t.discountNet > 0 ? `<tr><td class="d-muted">Discount</td><td class="d-r">− ${fmt(t.discountNet, q.currency)}</td></tr>` : ""}
          ${q.delivery.method === "ship" ? `<tr><td class="d-muted">Delivery</td><td class="d-r">${q.delivery.cost === null ? "To be confirmed" : t.shippingNet ? fmt(t.shippingNet, q.currency) : "Free"}</td></tr>` : ""}
          ${vat ? `<tr><td class="d-muted">VAT ${esc(q.vatRate)}%</td><td class="d-r">${fmt(t.vat, q.currency)}</td></tr>` : ""}
          <tr class="d-grand"><td>Total${vat ? " incl. VAT" : ""}</td><td class="d-r">${fmt(t.total, q.currency)}</td></tr>
        </tbody></table>
      </section>

      ${guarantee ? `<section class="d-guarantee">
        <div class="d-g-title">${esc(s.guaranteeTitle || "Fit guarantee")}</div>
        <div><div class="d-g-big">If it fits, it's yours. If it doesn't, it's ours.</div>${s.guarantee ? `<div class="d-muted">${esc(s.guarantee)}</div>` : ""}</div>
      </section>` : ""}

      ${hasBank || terms ? `<section class="d-two d-gap6">
        ${hasBank ? `<div>${label("Bank details", "تفاصيل البنك")}<table class="d-bank"><tbody>${bankRows}</tbody></table></div>` : ""}
        ${terms ? `<div${hasBank ? "" : ' class="d-full"'}>${label("Terms & conditions", "الشروط والأحكام")}<div class="d-terms">${!invoice && q.validityDays > 0 ? esc(`This quotation is valid for ${q.validityDays} working days.\n`) : ""}${esc(terms)}</div></div>` : ""}
      </section>` : ""}

      ${q.notes ? `<section class="d-notes">${label("Notes")}<div class="d-pre">${esc(q.notes)}</div></section>` : ""}

      <footer class="d-foot">
        <div class="d-thanks">Thank you for choosing ${esc(s.brand)}. <span class="d-muted">${esc(s.tagline)}</span></div>
        <div class="d-foot-row">
          <div><div class="d-legal">${esc(s.legalName)}</div><div class="d-pre">${esc(s.address)}</div></div>
          <div class="d-r d-shrink">
            <div class="d-ink d-bold">${esc(s.phone)}</div>
            ${s.email ? `<div>${esc(s.email)}</div>` : ""}
            ${s.website ? `<div>${esc(s.website)}</div>` : ""}
            ${s.trn ? `<div>TRN ${esc(s.trn)}</div>` : ""}
          </div>
        </div>
      </footer>
    </article>`;
  }

  return {
    CURRENCIES, STATUSES, CONDITIONS, CONDITION_TYPES, WARRANTIES, PAID_HOW, DEFAULT_SETTINGS,
    emptyItem, newQuote, computeTotals, amountInWords, totals, fmt, vehicleText, validUntil, docDate,
    dayKey, makeNumber, quoteMessage, followUpMessage, thankYouMessage, waLink, esc, renderDocument,
  };
})();
