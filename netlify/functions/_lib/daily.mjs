import { ensureStarter, grantBundle, httpError } from "./economy.mjs";
import { normalizeBundle } from "./ranks.mjs";

// Daily bonus. Days run midnight to midnight, Israel time. Claiming on the day after the last claim moves one step on
// the 7-day cycle (after day 7 it starts again at day 1); a missed day starts again at day 1. Each day's gift is a
// bundle (coins, golden apples, packs) from app_settings 'daily_bonus', paid through grantBundle with the date as the
// key, so a day is never paid twice.

const TZ = "Asia/Jerusalem";
export const CYCLE = 7;

export const DEFAULT_DAILY = {
  enabled: true,
  days: [{ coins: 200 }, { coins: 300 }, { coins: 400 }, { apples: 5 }, { coins: 600 }, { coins: 800 }, { packs: { basic: 1 } }]
};

export function normalizeDaily(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const given = Array.isArray(r.days) ? r.days : [];
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : DEFAULT_DAILY.enabled,
    days: DEFAULT_DAILY.days.map((d, i) => normalizeBundle(given[i] ?? d))
  };
}

export async function loadDaily(sql) {
  try {
    const [row] = await sql`select value from app_settings where key = 'daily_bonus'`;
    return normalizeDaily(row?.value);
  } catch { return normalizeDaily(null); }
}

export async function saveDaily(sql, raw, adminId) {
  const cfg = normalizeDaily(raw);
  await sql`
    insert into app_settings (key, value, updated_at, updated_by)
    values ('daily_bonus', ${JSON.stringify(cfg)}::jsonb, now(), ${adminId})
    on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by
  `;
  return cfg;
}

/** The Israel date of a moment, "YYYY-MM-DD". */
export function israelDay(ms = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/** "2026-12-03" -> "2026-12-02". */
export function previousDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

function offsetMinutes(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - ms) / 60000);
}

/** The next midnight in Israel after a moment (when the next gift opens). */
export function nextIsraelMidnight(ms = Date.now()) {
  const [y, m, d] = israelDay(ms).split("-").map(Number);
  const base = Date.UTC(y, m - 1, d + 1);
  let t = base - offsetMinutes(base) * 60000;
  t = base - offsetMinutes(t) * 60000; // the offset at the real instant (summer time)
  return new Date(t);
}

/** The cycle day a claim today would be: the next step after yesterday's claim, else day 1. */
export function nextStreak(row, today) {
  if (row?.last_day && dayString(row.last_day) === previousDay(today)) return (Number(row.streak) % CYCLE) + 1;
  return 1;
}

const dayString = d => typeof d === "string" ? d.slice(0, 10) : new Date(d).toISOString().slice(0, 10);

/** What the app shows: the 7 gifts, the day a claim would give, whether today's was taken, and when the next opens. */
export async function dailyStatus(sql, cfg, userId, ms = Date.now()) {
  const today = israelDay(ms);
  const [row] = await sql`select streak, last_day::text as last_day, total_days from daily_bonus where user_id = ${userId}`;
  const claimed = !!row?.last_day && dayString(row.last_day) === today;
  return {
    enabled: cfg.enabled,
    days: cfg.days,
    today,
    claimed,
    // the day of the cycle claimed today, or the one a claim now would give
    day: claimed ? Number(row.streak) : nextStreak(row, today),
    // a missed day resets the cycle: say so when a streak was going
    reset: !claimed && !!row?.last_day && nextStreak(row, today) === 1 && Number(row.streak) > 0 && dayString(row.last_day) !== previousDay(today),
    nextAt: nextIsraelMidnight(ms).toISOString()
  };
}

/** Today's gift: once per Israel day. Returns { day, bundle, paid (with opened packs), status }. */
export async function claimDaily(sql, cfg, userId, ms = Date.now()) {
  if (!cfg.enabled) throw httpError(403, "daily_off");
  const today = israelDay(ms);
  const [row] = await sql`select streak, last_day::text as last_day from daily_bonus where user_id = ${userId}`;
  if (row?.last_day && dayString(row.last_day) === today) throw httpError(409, "already_claimed");
  const day = nextStreak(row, today);
  // the claim itself first (one row per player, guarded by the date), then the gift: two requests at once pay once
  const claimed = await sql`
    insert into daily_bonus (user_id, streak, last_day, total_days, updated_at)
    values (${userId}, ${day}, ${today}, 1, now())
    on conflict (user_id) do update set streak = ${day}, last_day = ${today},
      total_days = case when daily_bonus.last_day = ${previousDay(today)}::date then daily_bonus.total_days + 1 else 1 end,
      updated_at = now()
    where daily_bonus.last_day is distinct from ${today}::date
    returning 1
  `;
  if (!claimed.length) throw httpError(409, "already_claimed");
  await ensureStarter(sql, userId);
  const bundle = cfg.days[day - 1] || {};
  const paid = await grantBundle(sql, userId, `daily:${today}`, bundle, "daily_bonus");
  return { day, bundle, paid, status: await dailyStatus(sql, cfg, userId, ms) };
}

/** The back office: how many claimed today, and the longest current runs. */
export async function adminDaily(sql) {
  const today = israelDay();
  const [t] = await sql`
    select count(*) filter (where last_day = ${today}::date)::int as today,
      count(*) filter (where last_day >= ${previousDay(today)}::date)::int as active,
      coalesce(max(total_days) filter (where last_day >= ${previousDay(today)}::date), 0)::int as best_run
    from daily_bonus
  `;
  return t;
}
