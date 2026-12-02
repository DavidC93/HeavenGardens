// Checks the daily bonus (Israel days, the 7-day cycle, a missed day, one claim a day) on a test branch.
//   DATABASE_URL=<test branch> node scripts/daily-test.mjs
import { neon } from "@neondatabase/serverless";
import { ensureStarter, loadState } from "../netlify/functions/_lib/economy.mjs";
import { CYCLE, claimDaily, dailyStatus, israelDay, nextIsraelMidnight, nextStreak, normalizeDaily, previousDay } from "../netlify/functions/_lib/daily.mjs";

const sql = neon(process.env.DATABASE_URL);
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };
const err = async p => { try { await p; return null; } catch (e) { return e.publicCode || e.message; } };

// ---- pure rules
check("defaults: 7 days, growing, a pack on day 7", (c => c.days.length === CYCLE && c.days[0].coins === 200 && c.days[6].packs?.basic === 1)(normalizeDaily(null)));
check("config: bad values cleaned, missing days filled", (c => c.days[0].coins === 5 && c.days[1].coins === 300 && !c.days[2].packs)(normalizeDaily({ days: [{ coins: "5" }, null, { packs: { nope: 3 } }] })));
check("Israel day: 23:30 UTC on 2 Dec is already 3 Dec in Israel", israelDay(Date.UTC(2026, 11, 2, 23, 30)) === "2026-12-03");
check("previous day across a month", previousDay("2027-01-01") === "2026-12-31");
check("next midnight in Israel (winter: 22:00 UTC)", nextIsraelMidnight(Date.UTC(2026, 11, 2, 10)).toISOString() === "2026-12-02T22:00:00.000Z");
check("next midnight in Israel (summer: 21:00 UTC)", nextIsraelMidnight(Date.UTC(2027, 6, 2, 10)).toISOString() === "2027-07-02T21:00:00.000Z");
check("streak: yesterday -> next step; day 7 -> day 1; older -> day 1",
  nextStreak({ streak: 3, last_day: "2026-12-01" }, "2026-12-02") === 4 && nextStreak({ streak: 7, last_day: "2026-12-01" }, "2026-12-02") === 1 &&
  nextStreak({ streak: 3, last_day: "2026-11-29" }, "2026-12-02") === 1 && nextStreak(null, "2026-12-02") === 1);

// ---- claims on a player
const cfg = normalizeDaily(null);
const [u] = await sql`insert into app_users (email, display_name, role) values (${"daily-" + Date.now() + "@example.test"}, 'Daily', 'user') returning id`;
try {
  await ensureStarter(sql, u.id);
  const day = n => Date.UTC(2026, 11, 1 + n, 12); // noon UTC = afternoon in Israel
  const coins0 = (await loadState(sql, u.id)).coins;
  check("a new player: day 1 waiting", (s => !s.claimed && s.day === 1)(await dailyStatus(sql, cfg, u.id, day(0))));
  const c1 = await claimDaily(sql, cfg, u.id, day(0));
  check("claim day 1: +200 coins", c1.day === 1 && (await loadState(sql, u.id)).coins === coins0 + 200);
  check("twice the same day: refused", await err(claimDaily(sql, cfg, u.id, day(0))) === "already_claimed");
  check("status after the claim: claimed, day 1", (s => s.claimed && s.day === 1)(await dailyStatus(sql, cfg, u.id, day(0))));
  for (let n = 1; n < 6; n++) await claimDaily(sql, cfg, u.id, day(n));
  const c7 = await claimDaily(sql, cfg, u.id, day(6));
  check("day 7 in a row: the basic pack, opened", c7.day === 7 && c7.paid?.packs?.length === 1 && c7.paid.packs[0].pack === "basic");
  check("day 8: the cycle starts again at day 1", (await claimDaily(sql, cfg, u.id, day(7))).day === 1);
  check("a missed day: back to day 1, shown as a reset", (s => s.day === 1 && s.reset)(await dailyStatus(sql, cfg, u.id, day(9))));
  check("two claims at once pay once", (await Promise.all([claimDaily(sql, cfg, u.id, day(10)).catch(() => null), claimDaily(sql, cfg, u.id, day(10)).catch(() => null)])).filter(Boolean).length === 1);
  check("switched off: refused", await err(claimDaily(sql, { ...cfg, enabled: false }, u.id, day(11))) === "daily_off");
} finally {
  await sql`delete from app_users where id = ${u.id}`;
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
