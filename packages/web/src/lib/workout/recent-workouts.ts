// The Log tab's "Continue a Workout" list: the most recent workouts, newest
// first. GET /workouts already returns newest first, but sort here anyway so
// the list never depends on the order it arrives in.
export function recentWorkouts<T extends { id: number; date: string }>(workouts: T[] | null | undefined, count = 5): T[] {
  return [...(workouts ?? [])]
    .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1))
    .slice(0, count);
}
