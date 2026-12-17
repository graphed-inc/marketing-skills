/** The saved values, except in fields the user has changed since `last`. */
export function keepAisEdits<T extends object>(form: T, last: T, saved: T): T {
  const next = { ...saved };
  for (const key of Object.keys(saved) as (keyof T)[])
    if (form[key] !== last[key]) next[key] = form[key];
  return next;
}
