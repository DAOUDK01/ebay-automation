# PartsBazar360 Hub: eBay stores, stock, vendors, leads, CRM, calls and quotations

A web app that works through an eBay store **in batches**. For each listing it:

- pulls the full listing
- checks the category's required item specifics
- compares prices against competing listings
- asks Claude for a better title, missing specifics, a price and fitment

Every suggestion then goes through hard **safety rules in code**. You review the result, or let it run automatically. Then it **pushes the batch to eBay** and moves on to the next one.

```
frontend/   Next.js 15 (App Router, Tailwind, SWR)  :3100   â€“ UI, proxies /api/* to the backend
backend/    Express 5 + Mongoose (TypeScript)        :4100   â€“ REST API
            worker (same codebase, separate process)          â€“ runs batches, sync and push jobs
MongoDB                                                        â€“ users, stores, listings, batches, changes, jobs, usage
```

## How it works

1. **Connect eBay.** You sign in on eBay's own consent page (OAuth). The refresh token is stored **AES-256-GCM encrypted**.
2. **Sync.** All active listings are imported through the Trading API (`GetMyeBaySelling`). It re-syncs every `resyncHours`.
3. **Batch.** The worker picks the next N listings: never-optimized first, then the weakest (fewest sales or watchers), skipping anything touched within `cooldownDays`. For each listing it:
   - reads the full listing (`GetItem`)
   - gets the category aspects (Taxonomy API)
   - finds competitors (Browse API), searching by part number first, then by title
   - asks Claude, getting structured JSON back
4. **Safety rules** in [backend/src/lib/guardrails.ts](backend/src/lib/guardrails.ts):
   - **Title:** 80 characters or less, no spam words, never much shorter than before.
   - **Price moves:** at most Â±`maxChangePct` per edit.
   - **Price drops:** only with your cost on file, and never below cost Ã— (1 + margin) Ã· (1 âˆ’ fees).
   - **Specifics:** only aspects that exist in the category, and only eBay's allowed values for selection-only aspects. By default they're only added, never overwritten.
   - **Fitment:** report-only until you turn it on.
5. **Review or auto.**
   - **Review mode:** approve, edit or reject each change in the UI, then click *Push approved*.
   - **Auto mode:** changes are pushed when the batch finishes.
6. **Push** with `ReviseFixedPriceItem`. Every change keeps a before snapshot, so it can be **reverted** with one click.
7. The worker waits `gapBetweenBatchesMin`, only inside `activeHours`, then starts the next batch. It **stops by itself at the monthly Claude budget**.

## Setup

Requirements: Node 20+, and MongoDB (local, Docker, or Atlas).

```bash
npm run install:all
npm run db:up                         # or point MONGODB_URI at Atlas
copy backend\.env.example backend\.env
copy frontend\.env.example frontend\.env.local
```

Fill in `backend/.env`:

| Variable | Where to get it |
|---|---|
| `JWT_SECRET` | `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `ENCRYPTION_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` â€” keep it safe; losing it means reconnecting every store |
| `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` | developer.ebay.com â†’ Application Keys (Production) |
| `EBAY_RUNAME` | developer.ebay.com â†’ User Tokens â†’ *Get a Token from eBay via Your Application* â†’ your RuName |
| `ANTHROPIC_API_KEY` | console.anthropic.com |
| `GEMINI_API_KEY` (optional) | aistudio.google.com, with billing turned on (on the free tier Google uses what is sent to improve its products). Gemini answers when the Claude account is out of credits or over its spend limit (`backend/src/lib/geminiBackup.ts`); the monthly budgets count both |

**RuName settings:** set the *Auth accepted URL* to `https://<your-domain>/api/ebay/callback`. eBay requires https.

On localhost, eBay redirects to a URL that won't load. In that case, copy the address from the browser bar and use **Stores â†’ Paste eBay code** in the app.

```bash
npm run dev        # starts the API (:4100), the worker and the web app (:3100)
```

**Customer Service** (admins) is for eBay accounts that are only answered here. "Add eBay account" there connects one account at a time and eBay asks for its sign-in each time. Such an account (`purpose: "service"` on the store) syncs messages, orders, returns and stock, never the optimizer, and polls less often because eBay counts about 5,000 Trading API calls a day for all accounts together (`SERVICE_EVERY_MIN` in `services/accountSync.ts`); new-message alerts still arrive at once. Its Claude budget starts at $20 a month. The AI assistant under each conversation (`modules/messages/assist.ts`) answers the team, searches all stores and vendors, and never sends anything.

**Sign-up closes after the first account**, because every account uses your Claude key. That first account is the main admin. Add everybody else under **Users** in the app: an *Admin* can do everything, a *WATI member* gets Master Inventory, Leads, the CRM without its reports, Calls and Quotations. What members may use is listed in `backend/src/lib/access.ts`; anything not listed there is refused. Under **Team**, admins put those people in the morning or evening shift; everybody in a shift checks in and out on their dashboard (Pakistan time, `backend/src/team`). The browser asks for their location at check-in; it is saved with that check-in and only the admins and the person see it. A refusal never blocks the check-in. Alerts (who checked in, came late or didn't come) and the summary are worked out from the check-ins each time (`team/roster.ts`), nothing is sent or scheduled. Set weekly days off under Team > Shifts & days off, or those days count as absences. "Write it in words" sends names and the counted numbers to Claude and is paid from `MASTER_CLAUDE_BUDGET_USD`. Leave `ALLOW_REGISTRATION` off: accounts that sign up by themselves get a separate, empty workspace. Create your own account as soon as the site is online.

Open http://localhost:3100, create an account, and click **Connect eBay account**. Then on the store's Overview tab:

1. Click **Sync listings**.
2. Run a **5-listing batch**.
3. Review it.
4. Push it.

Once you trust the results, switch on the **Automatic runner**. Switch to **auto mode** in Settings only after several good batches.

**Demo data (local only):** to explore the UI without connecting eBay, run `npm --prefix backend run seed:demo`. It creates a demo store with listings and a batch to review, and prints the demo login.

## Master Inventory

**Master Inventory** in the sidebar answers a customer's question about a part number in one search, across every connected eBay account and every vendor:

- **Availability:** quantity on our live eBay listings, plus each vendor's stock, cost and lead time.
- **Compatibility:** the vehicles in our listings' eBay fitment tables and the vendors' fitment text. Add the customer's vehicle to get a fits / probably / not listed answer.
- **Matching:** dashes and spaces don't matter. Interchange numbers on listings, on vendor rows or from research find the same part under other numbers.
- **Research** (for numbers we don't have data on): reads up to 8 other eBay listings of the number and asks Claude what the part is, its interchange numbers and fitment. Each fact is labeled with its source. Results are cached for 30 days, and spending is capped by `MASTER_CLAUDE_BUDGET_USD` (per user per month).
- **Copy answer for customer:** stock and fitment in a few sentences, ready to paste.
- **By vehicle:** Year / Make / Model (and optionally a part type) lists everything we have for that car: listings whose eBay fitment table or title names it, and vendor rows whose fitment text or title does. Parts listed for other years are left out; results are grouped by part type and can be exported to CSV.
- **Bulk lookup:** paste or load a list of part numbers (up to 500) and get one table: eBay stock and price, the cheapest vendor, its cost and the margin. Exports to CSV.
- **Price & margin:** every active listing next to the cheapest vendor cost for the same part number, with listings below cost and thin margins flagged.

**Cross-compatibility:** part names match every way of writing them ("headlight" = "head lamp" = "Lamp, head"; "gearbox" = "transmission"; some Arabic names), makes match their aliases (Chevy, VW, Merc), customers' model names are reduced to the main word ("Golf 7" -> "Golf"), year ranges include open ones ("2016+", "2018-on"), an engine size given by the customer must match the eBay row, and interchange numbers are followed two steps (A = B on a listing, B = C at a vendor). The vocabulary lives in `backend/src/master/synonyms.ts`.

**Vendors without quantities:** each vendor has a "Rows without a quantity" setting. "Count as in stock" (the default) is for sheets that list what the vendor has, like parts of donor cars; a sheet with an unmapped stock-like column ("Stock Qty") is flagged on the vendor page.

**eBay listings** are indexed by the background account sync. Stock comes from the Inventory module. Part numbers and fitment come from reading each listing in full, `CATALOG_DETAILS_PER_RUN` listings per account per sync (default 40, to stay inside eBay's daily call limit). Listings the optimizer already read are filled in for free.

**Vendors:** each vendor can have several **sheets** (one per file or link, e.g. one per warehouse). Upload CSV or Excel (.xlsx) files, several at once, or link one (a Google Sheet shared as "Anyone with the link" also works). The app finds the header row, guesses the columns (or Claude maps them), and saves the mapping per sheet, so the next file in the same layout maps itself. "Upload new version" on a sheet replaces only that sheet's parts. A linked sheet can be re-imported on a schedule. Code lives in `backend/src/master/` and `frontend/src/app/inventory/`.

## Leads (WhatsApp via WATI)

**Leads** in the sidebar turns WhatsApp part requests into lead records checked against our inventory. It is not a chat inbox: conversations and replies stay in WATI (each lead links to its chat), and nothing is sent to the customer or to other tools.

- **Intake:** WATI posts every customer message to the webhook address shown under Leads > WATI & team ("Message Received" event). The address contains a secret key, because WATI doesn't sign webhooks. A customer's messages join their open lead for 7 days.
- **Catch-up:** WATI switches a webhook off for good after repeated delivery failures. With a WATI API token (Leads > WATI & team, stored encrypted) the API process reads the conversations through WATI's API and stores what is missing: recently changed contacts hourly, every contact daily and on "Catch up now". Recovered leads are analysed after live ones and stop using the AI at 80% of the monthly budget. The Leads page warns when WATI stops delivering or has been silent for 4 hours.
- **AI reading:** once the customer pauses (about 30 seconds), Claude reads the whole conversation (English or Arabic) and fills in the car (make, model, year, VIN), the parts asked for, search words and any part numbers. Part numbers and VINs are also found without AI; numbers the AI returns that aren't in the messages are dropped.
- **Stock check:** part numbers are looked up exactly in Master Inventory. Described parts ("2015 Nissan Sunny gearbox") are matched by finding our eBay listings and vendor rows for that car whose title has the part's words, then Claude judges which really are the part. Green = we have it on eBay, yellow = a vendor has it, blue = possible match, red = not in stock (moved to Sourcing and assigned to the procurement person from settings), grey = needs details.
- **Who is working:** with WATI's "Session Message Sent" event switched on for the same webhook address, Team shows each person's last WATI reply, replies this shift and unanswered messages (`backend/src/team/wati.ts`). WATI has no event for an agent opening a chat, so activity means a reply, a chat opened from the Hub, or a call. Somebody checked in with none of these for 10 minutes (Team > Shifts & days off) while customers wait shows as not active. A login is matched to a WATI operator by email address, then by name.
- **Promised answers:** a reply like "we are checking and will let you know" (English, Arabic, Urdu; `team/promise.ts`) keeps the customer on a list until a real answer, a call, or "Answered". The member is reminded after 5 hours and admins see everybody's under Team > Promised answers.
- **The team:** status, assignee, notes, and the car / parts / numbers can be corrected (checked again at once; the AI never overwrites a corrected field). Claude spend comes from `MASTER_CLAUDE_BUDGET_USD`.

Code lives in `backend/src/leads/` and `frontend/src/app/leads/`.

## Adding a feature to the sidebar

Every section of the app is registered in [frontend/src/lib/nav.ts](frontend/src/lib/nav.ts).
1. Build the page at `frontend/src/app/stores/[id]/<path>/page.tsx`.
2. Find its entry in `STORE_NAV` and remove `soon: true`, or add a new entry.

The sidebar, breadcrumb and page header pick it up automatically.

## Tests

```bash
npm test
```

- **Unit tests:** safety rules, XML parsing and building, active hours, settings merge.
- **End-to-end tests:** real MongoDB (in-memory) plus the real Express app, with fake eBay and Claude. They cover auth, sync, a review batch, edit/approve/reject, push, revert, cooldown, auto mode, settings validation, cost import, and isolation between users.

## Costs

| Model | Approx. per listing | ~Listings per $90 |
|---|---|---|
| Claude Opus 5.5 (medium effort) | $0.04â€“0.08 | 1,200â€“2,000 |
| Claude Sonnet 5.6 (default) | $0.02â€“0.04 | 2,500â€“4,000 |

These are estimates. Actual spend is tracked per store and month on the Overview tab.

Everything else runs on Claude Sonnet 5.6 unless an admin chooses Haiku (cheapest) or Opus: under **Leads > Settings** for reading messages, stock checks, part research, column mapping and the team summary, and in each store's **Settings** for reply drafts and the chat assistant. Admins can also switch each job for all stores at once in the **AI usage and models** card on the dashboard, next to what it cost this month. The choices and their prices are in `backend/src/lib/models.ts`.

Opus 5.5 and Sonnet 5.6 calls also enable Anthropic's server-side refusal fallback (`fallbacks: "default"`). If one model declines a listing, another model completes it in the same request.

## Deploying

- **Frontend:** Vercel or any Node host (`npm run build && npm start`). Set `BACKEND_URL`.
- **API and worker:** any VPS, Railway or Render. The worker is a long-running process, so it **cannot run on serverless functions**. Run `npm run start` and `npm run start:worker` (e.g. with pm2). You can run several worker copies; jobs are locked so they don't collide.
- **Database:** MongoDB Atlas.
- **Production settings:** set `NODE_ENV=production` (secure cookies) and `FRONTEND_URL` to your domain.

## Extending

- **New job types:** add to `JOB_TYPES` in `backend/src/models/Job.ts` and handle them in `runJob` (`backend/src/worker.ts`).
- **New optimization modules** (descriptions, images, promoted listings, best offer, â€¦):
  1. Add a setting under `modules` in `models/Store.ts` and `routes/settingsSchema.ts`.
  2. Add a check in `lib/guardrails.ts`.
  3. Wire it into `buildChanges` in `services/pipeline.ts`.
  4. Add the field to the `ReviseFixedPriceItem` builder in `lib/ebay/trading.ts`.
- **Prompt and output schema:** `backend/src/lib/claude.ts`.
- **Other ideas:** measuring impact with the Sell Analytics API (traffic before/after each change), shipping-policy optimization, billing for multi-tenant SaaS.

## Not handled yet

- **Prices on multi-variation listings and auctions:** skipped.
- **Shipping:** advice only. It's shown in the review details, not changed.
- **Reverting fitment:** compatibility rows that were added are not removed when you revert.
