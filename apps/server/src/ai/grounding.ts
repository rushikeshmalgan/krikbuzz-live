// Checks on text from the model, done in code because a prompt can be ignored (FR-AI-02:
// answers never invent a number; FR-AI-03: never predict). Each one is pure and cheap.

// Every number in the text, as numbers: "7.50" and 7.5 are the same, so are "045" and 45.
export function numbersIn(text: string): number[] {
  return [...text.matchAll(/\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
}

// True if the text has a number that is nowhere in the facts. A model that does arithmetic
// of its own, or obeys "say 500", fails this.
export function inventsNumbers(text: string, facts: string): boolean {
  const known = new Set(numbersIn(facts));
  return numbersIn(text).some((value) => !known.has(value));
}

// Player names are written as an initial and a surname ("K. Dhanraj"), in the line-ups and
// in every ball. Matches "V. Halbe", "V.Halbe" and "D. O'Brien".
const PLAYER_NAME = /\b[A-Z]\.\s?[A-Z][A-Za-z'’-]+/g;

// "V.Halbe" -> "V. Halbe"; "L. Brockway's" -> "L. Brockway" (a possessive is not the name).
const normalise = (name: string): string => name.replace(/\.\s*/, '. ').replace(/['’]s?$/, '');

// Every player-like name in the text, written "V. Halbe". (matchAll works on a copy of the
// regex, so its /g position never carries over from one call to the next.)
export function playerNamesIn(text: string): string[] {
  return [...text.matchAll(PLAYER_NAME)].map((match) => normalise(match[0]));
}

// The player-like names in the text that are not in `players`.
export function unknownPlayers(text: string, players: Iterable<string>): string[] {
  const known = new Set([...players].map(normalise));
  return playerNamesIn(text).filter((name) => !known.has(name));
}

// A question about who will win or how the match will end: refused before any LLM call.
// Broad on purpose ("who's going to win?", "will the chasing side win?", "predict the
// result"), with two exceptions: "prediction" alone (the predictions game is a fair thing to
// ask about) and "... need to win" (the target, a fact). (?<!to\s) is what lets "what will
// they need to win?" through: the word before "win" must not be "to".
const ASKS_FOR_A_PREDICTION =
  /\b(who(?:['’]s| is)? (?:going to|gonna|will|would|is likely to) win|who wins|will (?:\w+\s+){1,3}(?<!to\s)(?:win|lose)|(?:going to|gonna|likely to|expected to) (?:win|lose)|predict\w* (?:the |a |who )?(?:winner|result|outcome|final score|wins?)|what will (?:the )?(?:final )?(?:score|result|total) be|favou?rites? to win|chances? of winning|winning chances?|win probability)\b/i;

export function asksForAPrediction(question: string): boolean {
  return ASKS_FOR_A_PREDICTION.test(question);
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// An answer that says a team will win: "India will win", "they are likely to win". Narrow on
// purpose, so an honest "I can't predict who will win" passes.
export function predictsAWinner(answer: string, teams: readonly string[]): boolean {
  const subjects = [...teams.map(escapeRegExp), 'they'].join('|');
  const pattern = new RegExp(
    `\\b(?:${subjects})\\s+(?:will|should|(?:is|are)\\s+(?:going|likely|expected|set|sure)\\s+to|look(?:s)?\\s+set\\s+to)\\s+win\\b`,
    'i',
  );
  return pattern.test(answer);
}
