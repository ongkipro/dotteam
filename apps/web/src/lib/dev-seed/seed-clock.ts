import { checkinWibDate } from "../checkins/checkin-clock";

// The seed's day (TASK-066, `dev.synthetic-seed`): the WIB calendar date of
// the run's server clock, the same date `putTodayCheckin` stores, so the
// plan's "today" and the seeded check-in agree. Kept apart from
// `seed-execution.ts` so Node unit tests can check it without Worker types.

/** The WIB calendar date of `now` (epoch ms), the `today` `seedExecutionPlan` is built for. */
export function seedWibToday(now: number): string {
  return checkinWibDate(now);
}
