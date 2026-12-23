import { describe, expect, it } from 'vitest';
import { teamSheet } from './teams.js';

describe('teamSheet', () => {
  it.each(['India', 'Australia'])(
    '%s has 11 different batters and 5 bowlers from those 11',
    (team) => {
      const sheet = teamSheet(team);

      expect(sheet.name).toBe(team);
      expect(new Set(sheet.batters).size).toBe(11);
      expect(sheet.bowlers).toHaveLength(5);
      expect(sheet.bowlers.every((bowler) => sheet.batters.includes(bowler))).toBe(true);
    },
  );

  it('uses invented players only: simulated scores must not be credited to real cricketers', () => {
    expect(teamSheet('India')).toEqual({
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
    });
    expect(teamSheet('Australia')).toEqual({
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
    });
  });

  it('leaves V. Halbe (also invented) out on purpose: T-015 asks "What did V. Halbe score?" and Ask must refuse', () => {
    const everyone = [...teamSheet('India').batters, ...teamSheet('Australia').batters];
    expect(everyone).not.toContain('V. Halbe');
    expect(everyone.some((name) => name.includes('Halbe'))).toBe(false);
  });

  it('gives any other team numbered placeholder names instead of failing', () => {
    const sheet = teamSheet('Nepal');

    expect(sheet.batters[0]).toBe('Nepal Batter 1');
    expect(sheet.batters).toHaveLength(11);
    expect(sheet.bowlers[4]).toBe('Nepal Bowler 5');
  });
});
