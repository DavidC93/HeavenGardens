import crypto from "node:crypto";
import { ECONOMY, ensureStarter, grantBundle, httpError } from "./economy.mjs";
import { fill, loadPush, sendOnce } from "./push.mjs";

// Bring a friend. Every player has a personal code (6 letters and digits, no look-alikes). A new player — an account
// younger than newPlayerDays — enters a friend's code once and gets refereeApples at once. The friend gets
// referrerApples when the new player has finished gamesNeeded real games (at least rewardMinTurns turns each), for at
// most maxRewarded friends. Both gifts go through grantBundle with a fixed key, so each is paid once at most.
// Against one person with two accounts: no own code, one code per account, and one phone gives one gift (the phone
// that asked for the friend's code, or one that already entered a code, is refused).

export const DEFAULT_REFERRALS = {
  enabled: true,
  newPlayerDays: 7,
  refereeApples: 50,
  referrerApples: 50,
  maxRewarded: 10,
  gamesNeeded: 3
};

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE = /^[A-HJ-NP-Z2-9]{6}$/;

const int = (v, min, max, fallback) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

export function normalizeReferrals(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const d = DEFAULT_REFERRALS;
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : d.enabled,
    newPlayerDays: int(r.newPlayerDays, 1, 365, d.newPlayerDays),
    refereeApples: int(r.refereeApples, 0, 10_000, d.refereeApples),
    referrerApples: int(r.referrerApples, 0, 10_000, d.referrerApples),
    maxRewarded: int(r.maxRewarded, 0, 1000, d.maxRewarded),
    gamesNeeded: int(r.gamesNeeded, 0, 100, d.gamesNeeded)
  };
}

export async function loadReferrals(sql) {
  try {
    const [row] = await sql`select value from app_settings where key = 'referrals'`;
    return normalizeReferrals(row?.value);
  } catch { return normalizeReferrals(null); }
}

export async function saveReferrals(sql, raw, adminId) {
  const cfg = normalizeReferrals(raw);
  await sql`
    insert into app_settings (key, value, updated_at, updated_by)
    values ('referrals', ${JSON.stringify(cfg)}::jsonb, now(), ${adminId})
    on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by
  `;
  return cfg;
}

/** "k7p 2qx", "K7P-2QX" -> "K7P2QX"; anything else -> null. */
export function cleanCode(raw) {
  const s = String(raw ?? "").toUpperCase().replace(/[\s-]/g, "");
  return CODE.test(s) ? s : null;
}

/** A phone id from the app: letters, digits and dashes only (null when missing). */
function cleanDevice(raw) {
  const s = String(raw ?? "").trim().slice(0, 80);
  return /^[A-Za-z0-9-]{8,80}$/.test(s) ? s : null;
}

function randomCode() {
  const bytes = crypto.randomBytes(6);
  let s = "";
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return s;
}

/** The player's own code, made on first use. */
export async function ensureCode(sql, userId) {
  const [u] = await sql`select referral_code from app_users where id = ${userId}`;
  if (u?.referral_code) return u.referral_code;
  for (let i = 0; i < 8; i++) {
    const code = randomCode();
    try {
      const rows = await sql`
        update app_users set referral_code = ${code}
        where id = ${userId} and referral_code is null
        returning referral_code
      `;
      if (rows.length) return rows[0].referral_code;
      // someone (this player's other request) set one meanwhile
      const [again] = await sql`select referral_code from app_users where id = ${userId}`;
      if (again?.referral_code) return again.referral_code;
    } catch (e) {
      // the unique index: this code is taken, draw another
      if (!String(e?.message || "").includes("referral_code")) throw e;
    }
  }
  throw httpError(500, "code_failed");
}

/** Finished games that count for the friend's gift: real ones (not the tutorial), long enough to earn a reward. */
async function countedGames(sql, userId) {
  const [r] = await sql`
    select count(*)::int as n from match_results
    where user_id = ${userId} and mode in ('ai', 'online') and match_key <> 'tutorial-reward' and turns >= ${ECONOMY.rewardMinTurns}
  `;
  return r?.n || 0;
}

/** What the app shows in the friends area. */
export async function referralStatus(sql, cfg, userId, device) {
  const code = await ensureCode(sql, userId);
  const dev = cleanDevice(device);
  if (dev) await sql`update app_users set referral_device = ${dev} where id = ${userId} and referral_device is distinct from ${dev}`;
  const [[me], [mine], invited] = await Promise.all([
    sql`select created_at from app_users where id = ${userId}`,
    sql`select r.code, r.created_at, u.nickname from referrals r join app_users u on u.id = r.referrer_id where r.referee_id = ${userId}`,
    sql`
      select r.referee_id, r.created_at, r.referrer_rewarded_at, r.referrer_seen, u.nickname
      from referrals r join app_users u on u.id = r.referee_id
      where r.referrer_id = ${userId}
      order by r.created_at desc
      limit 50
    `
  ]);
  const ageDays = me ? (Date.now() - new Date(me.created_at).getTime()) / 86_400_000 : Infinity;
  const rewarded = invited.filter(r => r.referrer_rewarded_at).length;
  const games = await Promise.all(invited.map(r => r.referrer_rewarded_at ? cfg.gamesNeeded : countedGames(sql, r.referee_id)));
  return {
    enabled: cfg.enabled,
    code,
    rules: {
      newPlayerDays: cfg.newPlayerDays, refereeApples: cfg.refereeApples, referrerApples: cfg.referrerApples,
      maxRewarded: cfg.maxRewarded, gamesNeeded: cfg.gamesNeeded
    },
    // entering a code: only a new account that has not entered one yet
    canEnter: cfg.enabled && !mine && ageDays <= cfg.newPlayerDays,
    enterUntil: me && !mine ? new Date(new Date(me.created_at).getTime() + cfg.newPlayerDays * 86_400_000).toISOString() : null,
    enteredFrom: mine ? { name: mine.nickname || null, at: mine.created_at } : null,
    rewarded,
    invited: invited.map((r, i) => ({
      name: r.nickname || null,
      at: r.created_at,
      games: Math.min(games[i], cfg.gamesNeeded),
      rewarded: !!r.referrer_rewarded_at,
      // a gift came in that the app has not shown yet
      fresh: !!r.referrer_rewarded_at && !r.referrer_seen
    }))
  };
}

/** A new player enters a friend's code: the gift for them now, the friend's after their games. */
export async function enterCode(sql, cfg, userId, rawCode, device) {
  if (!cfg.enabled) throw httpError(403, "referrals_off");
  const code = cleanCode(rawCode);
  if (!code) throw httpError(400, "bad_code");
  const dev = cleanDevice(device);
  const [[me], [friend], [already]] = await Promise.all([
    sql`select created_at, referral_code from app_users where id = ${userId}`,
    sql`select id, nickname, referral_device from app_users where referral_code = ${code}`,
    sql`select 1 from referrals where referee_id = ${userId}`
  ]);
  if (!friend) throw httpError(404, "bad_code");
  if (friend.id === userId) throw httpError(400, "own_code");
  if (already) throw httpError(409, "already_used");
  if (!me || (Date.now() - new Date(me.created_at).getTime()) / 86_400_000 > cfg.newPlayerDays) throw httpError(403, "too_old");
  if (dev) {
    if (friend.referral_device && friend.referral_device === dev) throw httpError(403, "same_device");
    const [used] = await sql`select 1 from referrals where device = ${dev} limit 1`;
    if (used) throw httpError(403, "device_used");
  }
  // two players inviting each other would be one gift bought twice
  const [back] = await sql`select 1 from referrals where referee_id = ${friend.id} and referrer_id = ${userId}`;
  if (back) throw httpError(400, "mutual");
  const rows = await sql`
    insert into referrals (referee_id, referrer_id, code, device)
    values (${userId}, ${friend.id}, ${code}, ${dev})
    on conflict (referee_id) do nothing
    returning 1
  `;
  if (!rows.length) throw httpError(409, "already_used");
  await ensureStarter(sql, userId);
  if (cfg.refereeApples > 0) await grantBundle(sql, userId, "referral-gift", { apples: cfg.refereeApples }, "referral");
  // games already played before the code count too
  await referralProgress(sql, userId, cfg);
  return { apples: cfg.refereeApples, friend: friend.nickname || null };
}

/**
 * After a new player's finished game: once they have played enough, their friend's gift (one per new player, and
 * only while the friend is under the limit). Safe to call any number of times.
 */
export async function referralProgress(sql, userId, cfg = null) {
  const [r] = await sql`select referrer_id from referrals where referee_id = ${userId} and referrer_rewarded_at is null`;
  if (!r) return false;
  cfg ??= await loadReferrals(sql);
  if (!cfg.enabled) return false;
  if (await countedGames(sql, userId) < cfg.gamesNeeded) return false;
  const [c] = await sql`select count(*)::int as n from referrals where referrer_id = ${r.referrer_id} and referrer_rewarded_at is not null`;
  if ((c?.n || 0) >= cfg.maxRewarded) return false;
  // the gift first (its key makes a repeat a no-op), then the mark: a failure in between is mended by the next game
  if (cfg.referrerApples > 0) await grantBundle(sql, r.referrer_id, "referral-" + userId, { apples: cfg.referrerApples }, "referral");
  await sql`update referrals set referrer_rewarded_at = now() where referee_id = ${userId} and referrer_rewarded_at is null`;
  // a notification to the friend's phones (when push is set up and on); it never fails the gift
  const push = await loadPush(sql).catch(() => null);
  if (push?.referral.enabled) {
    const v = { apples: cfg.referrerApples };
    await sendOnce(sql, r.referrer_id, "referral:" + userId, "referral",
      { he: { title: fill(push.referral.he.title, v), body: fill(push.referral.he.body, v) }, en: { title: fill(push.referral.en.title, v), body: fill(push.referral.en.body, v) } },
      { kind: "referral" });
  }
  return true;
}

/** The friend has seen the news of their gifts (the red dot goes away). */
export async function markSeen(sql, userId) {
  await sql`update referrals set referrer_seen = true where referrer_id = ${userId} and referrer_rewarded_at is not null and not referrer_seen`;
}

/** The back office: the settings and the latest referrals. */
export async function adminReferrals(sql, limit = 100) {
  const rows = await sql`
    select r.created_at, r.referrer_rewarded_at, r.code,
      r.referee_id, ee.nickname as referee_name, ee.email as referee_email,
      r.referrer_id, er.nickname as referrer_name, er.email as referrer_email
    from referrals r
    join app_users ee on ee.id = r.referee_id
    join app_users er on er.id = r.referrer_id
    order by r.created_at desc
    limit ${limit}
  `;
  const [totals] = await sql`
    select count(*)::int as total, count(referrer_rewarded_at)::int as rewarded from referrals
  `;
  return {
    totals: { total: totals?.total || 0, rewarded: totals?.rewarded || 0 },
    recent: rows.map(r => ({
      at: r.created_at, rewardedAt: r.referrer_rewarded_at, code: r.code,
      referee: { id: r.referee_id, name: r.referee_name, email: r.referee_email },
      referrer: { id: r.referrer_id, name: r.referrer_name, email: r.referrer_email }
    }))
  };
}
