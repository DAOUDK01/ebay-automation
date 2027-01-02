/** Claude models to choose from for everyday AI work, cheapest first: USD per million tokens, in and out. */
export const WORK_MODELS = {
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-sonnet-5-6": [2, 10],
  "claude-opus-5-5": [4, 20],
} as const;
export type WorkModel = keyof typeof WORK_MODELS;
export const WORK_MODEL_IDS = Object.keys(WORK_MODELS) as [WorkModel, ...WorkModel[]];
export const DEFAULT_WORK_MODEL: WorkModel = "claude-sonnet-5-6";

/** The chosen model with its prices; the default when nothing (or something unknown) was chosen. Only admins can choose (lib/access). */
export function workModel(id?: string | null) {
  const model = WORK_MODEL_IDS.find((m) => m === id) ?? DEFAULT_WORK_MODEL;
  const [inputPricePerMtok, outputPricePerMtok] = WORK_MODELS[model];
  return { model, inputPricePerMtok, outputPricePerMtok };
}
