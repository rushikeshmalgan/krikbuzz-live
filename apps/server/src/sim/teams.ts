// Fixed line-ups for the demo match. Every player is invented: the simulator makes up
// every run and wicket, so none of it may be credited to a real cricketer.
// T-015 asks Ask about "V. Halbe" (also invented, and in neither team) to check that it
// refuses questions the match data can't answer.
import type { TeamSheet } from './engine.js';

const LINE_UPS: Record<string, TeamSheet> = {
  India: {
    name: 'India',
    batters: [
      'K. Dhanraj',
      'A. Sathe',
      'N. Bhosale',
      'S. Karnik',
      'P. Chitnis',
      'O. Joglekar',
      'H. Sabnis',
      'M. Gokhale',
      'I. Wagle',
      'Y. Kamath',
      'T. Pillai',
    ],
    bowlers: ['T. Pillai', 'Y. Kamath', 'I. Wagle', 'M. Gokhale', 'O. Joglekar'],
  },
  Australia: {
    name: 'Australia',
    batters: [
      'L. Brockway',
      'J. Tennant',
      'O. Pellow',
      'R. Ashdown',
      'N. Kettering',
      'H. Calloway',
      'E. Rourke',
      'D. Fairweather',
      'C. Prescott',
      'T. Wexley',
      'A. Thornbury',
    ],
    bowlers: ['A. Thornbury', 'T. Wexley', 'C. Prescott', 'D. Fairweather', 'H. Calloway'],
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
