// The code writes SQL with `?` placeholders (the sqlite habit); Postgres wants $1, $2 ... in order.
// A `?` inside single-quoted text is text, not a placeholder ('it''s' keeps the quote state right,
// because the two quotes toggle it twice).
export function toPositional(sql) {
  let count = 0
  let quoted = false
  let out = ''
  for (const char of sql) {
    if (char === "'") quoted = !quoted
    out += char === '?' && !quoted ? `$${++count}` : char
  }
  return out
}
