/** Claude models to choose from, cheapest first, with USD per million tokens (the same list as backend/src/lib/models.ts) */
export const WORK_MODELS = [
  { id: "claude-haiku-5-5", label: "Haiku 5.5 - cheapest", inp: 0.1, out: 0.5 },
  { id: "claude-sonnet-5-6", label: "Sonnet 5.6 - balanced", inp: 2, out: 10 },
  { id: "claude-opus-5-5", label: "Opus 5.5 - costliest", inp: 4, out: 20 },
];
