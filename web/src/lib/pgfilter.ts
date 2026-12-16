// A value list for PostgREST's `in` filter that survives any text. supabase-js's `.in()`
// wraps a value in quotes only when it has , ( or ), and never escapes a quote inside it:
// one fingerprint like `"visit of Uri's partner (Yacov) 50 EUR"` broke the whole list, the
// query found nothing, and rows already posted came back as new (16.12.2026).
// Use as `.filter(column, 'in', inList(values))`.
export const inList = (values: string[]) =>
  `(${values.map((v) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')})`;
