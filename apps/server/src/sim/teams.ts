// Fixed line-ups for the demo match. Kohli is left out on purpose: T-015 tests that
// Ask refuses "What did Kohli score?" because he is not in the match data.
import type { TeamSheet } from './engine.js';

const LINE_UPS: Record<string, TeamSheet> = {
  India: {
    name: 'India',
    batters: [
      'R. Sharma',
      'S. Gill',
      'S. Iyer',
      'K. L. Rahul',
      'R. Pant',
      'H. Pandya',
      'R. Jadeja',
      'A. Patel',
      'K. Yadav',
      'J. Bumrah',
      'M. Siraj',
    ],
    bowlers: ['J. Bumrah', 'M. Siraj', 'H. Pandya', 'K. Yadav', 'R. Jadeja'],
  },
  Australia: {
    name: 'Australia',
    batters: [
      'T. Head',
      'M. Marsh',
      'S. Smith',
      'M. Labuschagne',
      'G. Maxwell',
      'J. Inglis',
      'M. Stoinis',
      'P. Cummins',
      'M. Starc',
      'A. Zampa',
      'J. Hazlewood',
    ],
    bowlers: ['M. Starc', 'J. Hazlewood', 'P. Cummins', 'A. Zampa', 'M. Stoinis'],
  },
};

const numbered = (label: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${label} ${i + 1}`);

// Any other team (a match added later) gets placeholder names rather than an error.
export function teamSheet(name: string): TeamSheet {
  return (
    LINE_UPS[name] ?? {
      name,
      batters: numbered(`${name} Batter`, 11),
      bowlers: numbered(`${name} Bowler`, 5),
    }
  );
}
