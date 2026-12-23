// The local moderation check (FR-CHAT-03): words that are abuse in a fan chat whatever the
// context. Pure and instant, so chat never waits on it. It knows only the words below, written
// plainly or with common look-alikes (b1tch, $lut); spaced-out letters, other scripts and
// insults made of ordinary words are left to the LLM moderator (T-013, see moderation.ts).
//
// Words that are also names, places or ordinary words are left out on purpose (Dick, Randi,
// Lund, Gandhi), because a list can't tell them apart from abuse. Mild swearing passes.

// Blocked as whole words only: a harmless word starts with some of them ("niggle" is a cricket
// injury, a fire "retardant").
const BLOCKED_WORDS = new Set([
  'fck',
  'fuk',
  'nigger',
  'niggers',
  'nigga',
  'niggas',
  'faggot',
  'faggots',
  'retard',
  'retards',
  'retarded',
  'asshole',
  'assholes',
  'arsehole',
  'arseholes',
  'dickhead',
  'dickheads',
  'bastard',
  'bastards',
  'wanker',
  'wankers',
  'twat',
  'twats',
  'harami',
  'haramkhor',
  'gandu',
  'gaandu',
  'chodu',
  'kutiya',
  'bsdk',
]);

// Blocked at the start of any word (fucking, bitches, chutiye): no harmless word starts so.
const BLOCKED_STARTS = [
  'fuck',
  'motherfuck',
  'cunt',
  'bitch',
  'whore',
  'slut',
  'chutiy',
  'chutia',
  'madarchod',
  'maderchod',
  'bhenchod',
  'behenchod',
  'bhosd',
];

// Characters used in place of letters.
const LOOK_ALIKES: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
};

function isBlocked(word: string): boolean {
  return BLOCKED_WORDS.has(word) || BLOCKED_STARTS.some((start) => word.startsWith(start));
}

function words(text: string): string[] {
  return text.split(/[^a-z]+/).filter((word) => word !== '');
}

export function containsBlockedWord(text: string): boolean {
  // NFKD splits accents from their letters (ü → u + ¨, then the mark is dropped) and turns
  // full-width letters (ｆ) into plain ones.
  const plain = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  // Two readings, so neither hides a word: as written, where "@retard" and "retard!" split
  // into "retard"; and with look-alikes swapped, where "b1tch" becomes "bitch".
  const swapped = plain.replace(/[013457@$]/g, (char) => LOOK_ALIKES[char] ?? char);
  return [...words(plain), ...words(swapped)].some(isBlocked);
}
