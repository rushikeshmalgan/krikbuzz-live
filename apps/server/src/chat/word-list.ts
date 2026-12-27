// The local moderation check (FR-CHAT-03): words that are abuse in a fan chat whatever the
// context. Pure and instant, so chat never waits on it. It knows only the words below, written
// plainly or with common look-alikes (b1tch, $lut, b!tch); spaced-out letters, other scripts and
// insults made of ordinary words are left to the LLM moderator (T-013, see moderation.ts).
//
// Words that are also names, places or ordinary words are left out on purpose (Dick, Randi,
// Lund, Gandhi), because a list can't tell them apart from abuse. So are words cricket fans use
// harmlessly (27 Dec): "chakka" is a six, "chod de" is "leave it", "catch chhoot gaya" (or
// "chut gaya") is a dropped catch, "bc" is "because", Lauda is a surname, "kutti" is "little
// one" in Tamil. Mild swearing passes.

// Blocked as whole words only: a harmless word starts with some of them ("niggle" is a cricket
// injury, a fire "retardant", Fukuoka a city).
const BLOCKED_WORDS = new Set([
  'fck',
  'fcker',
  'fckers',
  'fcking',
  'fckin',
  'fuk',
  'fukin',
  'fuking',
  'fuq',
  'kys',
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
  'shithead',
  'shitheads',
  'dipshit',
  'dipshits',
  'douchebag',
  'douchebags',
  'skank',
  'skanks',
  // Slurs (27 Dec).
  'paki',
  'pakis',
  'tranny',
  'trannies',
  'spastic',
  'spastics',
  'spaz',
  'kike',
  'kikes',
  'spic',
  'spics',
  'gook',
  'gooks',
  'wetback',
  'wetbacks',
  'raghead',
  'ragheads',
  'towelhead',
  'towelheads',
  // Hindi and Hinglish.
  'harami',
  'haraami',
  'haramkhor',
  'haraamkhor',
  'gandu',
  'chodu',
  'kutiya',
  'bsdk',
  'chinal',
  'raand',
  'lavda',
  'lavde',
  'lawda',
  'lawde',
  'lodu',
  'mkc',
  'tmkc',
  // Tamil and Bengali.
  'thevidiya',
  'thevdiya',
  'ommala',
  'khanki',
  'bokachoda',
]);

// Blocked at the start of any word (fucking, bitches, chutiye): no harmless word starts so.
const BLOCKED_STARTS = [
  'fuck',
  'fvck',
  'phuck',
  'motherfuck',
  'cocksuck',
  'cunt',
  'bitch',
  'whore',
  'slut',
  'chutiy',
  'chutia',
  'chootiy',
  'madarchod',
  'maderchod',
  'madharchod',
  'maadarchod',
  'bhencho',
  'behenchod',
  'bahenchod',
  'behnchod',
  'bhanchod',
  'bahanchod',
  'benchod',
  'betichod',
  'bhosd',
  'bhosr',
  'bhadw',
  'bhadv',
  'gaand',
  'jhaat',
  'jhatu',
  'jhant',
  'haramzad',
  'haramzaad',
  'haraamzad',
  'haraamzaad',
  'randibaaz',
  'randibaz',
  // Telugu.
  'lanja',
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
  // 27 Dec: b!tch, b|tch.
  '!': 'i',
  '|': 'i',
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
  const swapped = plain.replace(/[013457@$!|]/g, (char) => LOOK_ALIKES[char] ?? char);
  return [...words(plain), ...words(swapped)].some(isBlocked);
}
