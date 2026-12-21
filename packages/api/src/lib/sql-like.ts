// Build a LIKE pattern that matches `text` as a literal substring.
// `%` and `_` are LIKE wildcards, so a user's search text has to escape them
// (and the escape character itself). Every query that uses the result must say
// `ESCAPE '\'`, or the backslashes are matched literally.
export function likeContains(text: string): string {
  return `%${text.replace(/[\\%_]/g, '\\$&')}%`;
}
