import type { ActiveProgram, ActiveProgramWithDay } from 'fitlocal-shared';

/** The active program when it has a next day to show; null when there is no
 * program, or it has no days (GET /programs/active answers `day: null`). */
export function readyProgram(p: ActiveProgram | null | undefined): ActiveProgramWithDay | null {
  return p?.day ? (p as ActiveProgramWithDay) : null;
}
