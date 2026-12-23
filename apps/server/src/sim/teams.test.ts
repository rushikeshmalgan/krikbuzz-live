import { describe, expect, it } from 'vitest';
import { teamSheet } from './teams.js';

describe('teamSheet', () => {
  it.each(['India', 'Australia'])('%s has 11 batters and 5 bowlers, all named', (team) => {
    const sheet = teamSheet(team);

    expect(sheet.name).toBe(team);
    expect(sheet.batters).toHaveLength(11);
    expect(new Set(sheet.batters).size).toBe(11);
    expect(sheet.bowlers).toHaveLength(5);
  });

  it('leaves Kohli out on purpose (T-015 checks that Ask refuses questions about players not in the match)', () => {
    const everyone = [...teamSheet('India').batters, ...teamSheet('Australia').batters];
    expect(everyone.some((name) => name.includes('Kohli'))).toBe(false);
  });

  it('gives any other team numbered placeholder names instead of failing', () => {
    const sheet = teamSheet('Nepal');

    expect(sheet.batters[0]).toBe('Nepal Batter 1');
    expect(sheet.batters).toHaveLength(11);
    expect(sheet.bowlers[4]).toBe('Nepal Bowler 5');
  });
});
