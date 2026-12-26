// Which digits of a score roll when it changes. Digits are matched by place value (units with
// units, tens with tens), so 142 → 146 rolls only the last digit and 99 → 100 rolls all three.

export type Digit = {
  char: string;
  // The digit this place showed before, to roll out; '' for a new place; null when unchanged.
  from: string | null;
};

export function rollDigits(before: string | null, after: string): Digit[] {
  return Array.from(after, (char, index) => {
    if (before === null) return { char, from: null };
    const place = after.length - 1 - index;
    const old = before[before.length - 1 - place] ?? '';
    return { char, from: old === char ? null : old };
  });
}
