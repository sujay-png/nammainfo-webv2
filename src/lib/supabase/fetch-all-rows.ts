const PAGE_SIZE = 1000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PageResult = { data: any[] | null; error: { message: string } | null };

/**
 * Pages past Supabase's 1,000-row cap until a short page comes back.
 */
export async function fetchAllRows(
  buildPage: (from: number, to: number) => PromiseLike<PageResult>
): Promise<PageResult> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildPage(from, from + PAGE_SIZE - 1);
    if (error) return { data: rows.length ? rows : null, error };
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return { data: rows, error: null };
}
