/** The dashboard's AI card (admins): what the AI cost this month, by job and model, and the model of each job. */
import { Types } from "mongoose";
import { env } from "../config/env";
import { settingsFor } from "../leads/routes";
import { WORK_MODEL_IDS, WORK_MODELS, workModel, type WorkModel } from "../lib/models";
import { MasterUsage } from "../master/models";
import { resolveSettings, Store } from "../models/Store";
import { AI_JOBS, AiSpend, currentMonth, Usage, type AiJob } from "../models/Usage";

const sum = <T>(rows: T[], of: (r: T) => number) => rows.reduce((n, r) => n + of(r), 0);
const monthBefore = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 2, 1)).toISOString().slice(0, 7);

/** The same work on each model. Input and output prices differ by the same factor between these models, so the cost does too. */
function sameWork(rows: { model: string; usd: number }[]) {
  const known = rows.filter((r) => r.model in WORK_MODELS);
  const haikus = sum(known, (r) => r.usd / WORK_MODELS[r.model as WorkModel][0]);
  return Object.fromEntries(WORK_MODEL_IDS.map((id) => [id, haikus * WORK_MODELS[id][0]])) as Record<WorkModel, number>;
}

export async function aiOverview(userId: string) {
  const month = currentMonth();
  const last = monthBefore(month);
  const [lead, stores] = await Promise.all([settingsFor(new Types.ObjectId(userId)), Store.find({ userId }).select("name purpose settings").lean()]);
  const ids = stores.map((s) => s._id);
  const [master, usage, spend] = await Promise.all([
    MasterUsage.find({ userId, month: { $in: [month, last] } }).lean(),
    Usage.find({ storeId: { $in: ids }, month: { $in: [month, last] } }).lean(),
    AiSpend.find({ ownerId: { $in: [new Types.ObjectId(userId), ...ids] }, month }).lean(),
  ]);
  const all = [...master, ...usage];
  const now = all.filter((u) => u.month === month);
  const shops = stores.map((s) => {
    const { claude } = resolveSettings(s.settings as any);
    return { name: s.name, service: s.purpose === "service", claude, usd: usage.find((u) => u.month === month && String(u.storeId) === String(s._id))?.usd ?? 0 };
  });
  /** the models in use for a job, each once */
  const chosen: Record<AiJob, string[]> = {
    leads: [workModel(lead.aiModel).model],
    chats: [...new Set(shops.map((s) => workModel(s.claude.chatModel).model as string))],
    listings: [...new Set(shops.filter((s) => !s.service).map((s) => s.claude.model))],
  };
  const totalUsd = sum(now, (u) => u.usd);
  return {
    month,
    totalUsd,
    calls: sum(now, (u) => u.calls),
    lastMonthUsd: sum(all.filter((u) => u.month === last), (u) => u.usd),
    /** spent this month before jobs and models were counted */
    uncountedUsd: Math.max(0, totalUsd - sum(spend, (s) => s.usd)),
    budgets: [
      { name: "Leads and research", usd: master.find((m) => m.month === month)?.usd ?? 0, budgetUsd: env.masterClaudeBudgetUsd },
      ...shops.filter((s) => !s.service || s.usd > 0).map((s) => ({ name: s.name, usd: s.usd, budgetUsd: s.claude.monthlyBudgetUsd })),
    ],
    // a job nobody can have: no store for chats, or only Customer Service accounts for listings
    jobs: AI_JOBS.filter((job) => chosen[job].length).map((job) => {
      const rows = spend.filter((s) => s.job === job);
      const byModel = [...new Set(rows.map((r) => r.model))]
        .map((m) => ({ model: m, usd: sum(rows.filter((r) => r.model === m), (r) => r.usd), calls: sum(rows.filter((r) => r.model === m), (r) => r.calls) }))
        .sort((a, b) => b.usd - a.usd);
      return { job, models: chosen[job], usd: sum(byModel, (r) => r.usd), calls: sum(byModel, (r) => r.calls), byModel, sameWork: sameWork(byModel) };
    }),
  };
}

/** One model for a job; chats and listings: in every store at once. */
export async function chooseModel(userId: string, job: AiJob, id: WorkModel) {
  if (job === "leads") {
    const st = await settingsFor(new Types.ObjectId(userId));
    st.aiModel = id;
    await st.save();
  } else if (job === "chats") {
    await Store.updateMany({ userId }, { $set: { "settings.claude.chatModel": id } });
  } else {
    const { model, inputPricePerMtok, outputPricePerMtok } = workModel(id);
    await Store.updateMany(
      { userId, purpose: { $ne: "service" } },
      { $set: { "settings.claude.model": model, "settings.claude.inputPricePerMtok": inputPricePerMtok, "settings.claude.outputPricePerMtok": outputPricePerMtok } },
    );
  }
}
