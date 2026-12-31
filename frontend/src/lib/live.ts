/** SWR stops its own refresh after an error (an API restart), so ask again: for pages that stay open all day */
export const live = (ms: number) => ({
  refreshInterval: ms,
  onErrorRetry: (_e: unknown, _k: string, _c: unknown, again: (o: any) => void, opts: unknown) => void setTimeout(() => again(opts), 30_000),
});
