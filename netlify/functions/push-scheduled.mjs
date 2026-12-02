import { db } from "./_lib/db.mjs";
import { israelDay } from "./_lib/daily.mjs";
import { loadDaily } from "./_lib/daily.mjs";
import { loadRanks, seasonAt } from "./_lib/ranks.mjs";
import { fill, loadPush, pushReady, sendOnce } from "./_lib/push.mjs";

// Every hour: the automatic push notifications.
//  - At the hour set in the back office (Israel time): "your daily gift is waiting" to players who come to the game
//    (active in the last 14 days), can receive notifications, and have not taken today's gift. Once a day each.
//  - A few days before the season ends: "the season ends in N days" to players who played ranked lately. Once a season.

export const config = { schedule: "5 * * * *" };

const israelHour = (ms = Date.now()) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", hour: "2-digit", hourCycle: "h23" }).format(new Date(ms)));

export async function handler() {
  if (!pushReady()) return { statusCode: 200, body: "push not set up" };
  const sql = db();
  const cfg = await loadPush(sql);
  let daily = 0, season = 0;

  if (cfg.daily.enabled && israelHour() === cfg.daily.hour && (await loadDaily(sql)).enabled) {
    const today = israelDay();
    const players = await sql`
      select distinct t.user_id from push_tokens t
      join app_users u on u.id = t.user_id
      left join daily_bonus d on d.user_id = t.user_id
      where t.user_id is not null
        and (d.last_day is null or d.last_day < ${today}::date)
        and greatest((to_jsonb(u) ->> 'last_seen_at')::timestamptz, (select max(r.created_at) from match_results r where r.user_id = u.id))
          > now() - interval '14 days'
      limit 5000
    `;
    for (const p of players) if (await sendOnce(sql, p.user_id, "daily:" + today, "daily", { he: cfg.daily.he, en: cfg.daily.en }, { kind: "daily" })) daily++;
  }

  if (cfg.season.enabled) {
    const s = seasonAt(await loadRanks(sql));
    const days = Math.ceil((Date.parse(s.endsAt) - Date.now()) / 86_400_000);
    if (days > 0 && days <= cfg.season.daysBefore && israelHour() === cfg.daily.hour) {
      const t = { he: { title: fill(cfg.season.he.title, { days }), body: fill(cfg.season.he.body, { days }) },
                  en: { title: fill(cfg.season.en.title, { days }), body: fill(cfg.season.en.body, { days }) } };
      const players = await sql`
        select distinct t.user_id from push_tokens t
        join ranked_matches m on m.user_id = t.user_id and m.started_at > now() - interval '30 days'
        where t.user_id is not null
        limit 5000
      `;
      for (const p of players) if (await sendOnce(sql, p.user_id, "season:" + s.id, "season", t, { kind: "season" })) season++;
    }
  }
  return { statusCode: 200, body: JSON.stringify({ daily, season }) };
}
