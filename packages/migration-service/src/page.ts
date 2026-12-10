export const DEFAULT_PAGE_SIZE = 200;
export const MAX_PAGE_SIZE = 1000;

/** A bounded limit and offset. Only `parsePage` makes one. */
export type Page = {
  readonly limit: number;
  readonly offset: number;
  readonly __brand: "Page";
};

/** Parses query-string paging into a limit in 1..MAX_PAGE_SIZE and an offset >= 0. */
export const parsePage = (query: {
  limit?: unknown;
  offset?: unknown;
}): Page => {
  const limit = Math.floor(Number(query.limit));
  const offset = Math.floor(Number(query.offset));
  return {
    limit:
      Number.isFinite(limit) && limit >= 1
        ? Math.min(limit, MAX_PAGE_SIZE)
        : DEFAULT_PAGE_SIZE,
    offset: Number.isFinite(offset) && offset >= 0 ? offset : 0,
  } as Page;
};
