// scripts/daily-briefing.py: the nutrition intake sentence. Runs the real
// function in python3 with made-up numbers; no network, no production.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../../../scripts/daily-briefing.py');

const DRIVER = `
import datetime, importlib.util, json, sys
spec = importlib.util.spec_from_file_location("daily_briefing", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
today = datetime.date(2026, 3, 10)
print(json.dumps([mod.intake_line(n, today) for n in json.loads(sys.argv[2])]))
`;

function intakeLines(inputs: unknown[]): string[] {
  const out = execFileSync('python3', ['-c', DRIVER, SCRIPT, JSON.stringify(inputs)], { encoding: 'utf8' });
  return JSON.parse(out);
}

describe('daily-briefing.py intake_line', () => {
  it('prints a dash, never "None", for a missing calorie or protein value', () => {
    const [noCalories, noProtein, staleNoCalories] = intakeLines([
      { calories: { current: null }, protein: { current: 120 }, snapshotDate: '2026-03-10' },
      { calories: { current: 1800 }, protein: {}, snapshotDate: '2026-03-10' },
      { calories: {}, protein: { current: 95 }, snapshotDate: '2026-03-07', isStale: true },
    ]);
    expect(noCalories).toBe(' Today so far: – cal / 120g protein.');
    expect(noProtein).toBe(' Today so far: 1800 cal / – protein.');
    expect(staleNoCalories).toBe(' Nothing logged today; last logged intake was 2026-03-07 (3 days ago): – cal / 95g protein.');
    for (const line of [noCalories, noProtein, staleNoCalories]) expect(line).not.toMatch(/None/);
  });

  it('is unchanged when both values are present, or both are missing', () => {
    const [both, neither] = intakeLines([
      { calories: { current: 1800 }, protein: { current: 120 }, snapshotDate: '2026-03-10' },
      { calories: {}, protein: {} },
    ]);
    expect(both).toBe(' Today so far: 1800 cal / 120g protein.');
    expect(neither).toBe(' No intake logged.');
  });
});
