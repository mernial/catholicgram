// Supabase 는 한 번에 최대 1000줄만 돌려준다(.limit 를 더 크게 줘도). 많은 줄이 필요할 때 1000줄씩 나눠 끝까지 받기 (2026-11-28 점검)
// build(from, to) 는 매번 새 쿼리를 만들어 .range(from, to) 를 붙여 돌려줘야 한다. 정렬을 주면 빠짐·겹침이 없다.
type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>;
export async function fetchAllRows<T>(build: (from: number, to: number) => Page<T>, max = 20000, size = 1000): Promise<{ data: T[]; error: unknown }> {
  const out: T[] = [];
  for (let from = 0; from < max; from += size) {
    const { data, error } = await build(from, Math.min(from + size, max) - 1);
    if (error) return { data: out, error };
    out.push(...(data || []));
    if (!data || data.length < size) break;
  }
  return { data: out, error: null };
}
