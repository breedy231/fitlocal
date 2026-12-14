// Spec 25: scripts/check-active-workout.sh (the pre-deploy guard) ignores
// unticked stretch sets, the same rule as finishing a workout (spec 22).
// Drives the real script against a fake API on 127.0.0.1 (port 0). Never
// touches production.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
// fitlocal-shared resolves to packages/shared/dist: build shared first.
import { MOBILITY_PATTERN } from 'fitlocal-shared';

const SCRIPT = path.resolve(__dirname, '../../../../scripts/check-active-workout.sh');

describe('check-active-workout.sh mobility pattern', () => {
  it('stays identical to MOBILITY_PATTERN in packages/shared', () => {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    const m = src.match(/<<'MOBILITY_RE_EOF'\n([^\n]*)\nMOBILITY_RE_EOF\n/);
    expect(m, 'MOBILITY_RE heredoc not found in the script').not.toBeNull();
    expect(m![1]).toBe(MOBILITY_PATTERN.source);
    // The script compiles it with re.IGNORECASE; the JS pattern must be /.../i only.
    expect(MOBILITY_PATTERN.flags).toBe('i');
  });
});

const TODAY = '2026-12-08';
const NOW = '2026-12-08T18:00:00Z';
const SEEN_5_MIN_AGO = '2026-12-08T17:55:00Z';

interface FakeSet { completed: boolean; weightKg?: number }
function exercise(name: string, ticked: number, unticked: number, weightKg?: number) {
  const w = weightKg === undefined ? {} : { weightKg };
  const sets: FakeSet[] = [
    ...Array.from({ length: ticked }, () => ({ completed: true, ...w })),
    ...Array.from({ length: unticked }, () => ({ completed: false, ...w })),
  ];
  return { id: 1, exercise: { id: 1, name }, sets };
}

let server: http.Server;
let base: string;
let detail: { exercises: ReturnType<typeof exercise>[] } = { exercises: [] };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url?.startsWith('/workouts?')) {
      res.end(JSON.stringify([{ id: 7, date: TODAY, setCount: 5 }]));
    } else if (req.url === '/workouts/7') {
      res.end(JSON.stringify({
        id: 7, date: TODAY, notes: 'push day', startedAt: '2026-12-08T17:00:00Z', endedAt: SEEN_5_MIN_AGO,
        ...detail,
      }));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
});

function runGuard(exercises: ReturnType<typeof exercise>[]) {
  detail = { exercises };
  const env = {
    PATH: process.env.PATH,
    FITLOCAL_API_BASE: base,
    FITLOCAL_API_KEY: 'test-key',
    FITLOCAL_CHECK_TODAY: TODAY,
    FITLOCAL_CHECK_NOW: NOW,
    NO_PROXY: '127.0.0.1',
    no_proxy: '127.0.0.1',
  };
  return new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile('bash', [SCRIPT], { env, timeout: 10_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

describe('check-active-workout.sh (last seen 5 min ago)', () => {
  it('lifts all ticked, stretch sets unticked: not active', async () => {
    const r = await runGuard([
      exercise('Barbell Bench Press', 3, 0),
      exercise('Doorway Chest Stretch', 0, 2),
      exercise('Foam Roll Quads', 0, 2),
    ]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('safe to deploy');
    expect(r.stderr).not.toContain('ACTIVE');
  });

  it('one lift set unticked, stretches unticked: ACTIVE, stretches not counted', async () => {
    const r = await runGuard([
      exercise('Barbell Bench Press', 2, 1),
      exercise('Doorway Chest Stretch', 0, 4),
    ]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('ACTIVE WORKOUT DETECTED');
    expect(r.stderr).toContain('1 of 3 sets still uncompleted');
  });

  it('only stretches, none ticked: not active', async () => {
    const r = await runGuard([
      exercise('Cat-Cow Stretch', 0, 2),
      exercise("Child's Pose", 0, 2),
    ]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('safe to deploy');
  });

  it('lifts all ticked, no stretches: not active (unchanged)', async () => {
    const r = await runGuard([exercise('Back Squat', 3, 0)]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('safe to deploy');
  });

  it('a loaded Bird Dog Rows is a lift, so its unticked sets still count', async () => {
    const r = await runGuard([exercise('Bird Dog Rows', 0, 3)]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('3 of 3 sets still uncompleted');
  });
});

describe('check-active-workout.sh and a negative set weight (assisted lift)', () => {
  // The guard never reads weight: only completed and the exercise name matter.
  it('unticked sets at -18 kg count like any other unticked set', async () => {
    const r = await runGuard([exercise('Assisted Pull-Up', 1, 2, -18)]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('2 of 3 sets still uncompleted');
  });

  it('all sets at -18 kg ticked: not active', async () => {
    const r = await runGuard([exercise('Assisted Pull-Up', 3, 0, -18)]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('safe to deploy');
  });
});
