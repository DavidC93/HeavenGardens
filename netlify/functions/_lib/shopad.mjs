import crypto from "node:crypto";
import { grantBundle, httpError } from "./economy.mjs";
import { israelDay } from "./daily.mjs";

// Golden apples for a rewarded ad, at the top of the shop's apples tab: once per Israel day. It rides on the
// "double the reward" ad's table and AdMob callback (ad_rewards, match key "shop:<day>", 0 coins), so the same
// signed confirmation proves the ad was watched; the apples are paid through grantBundle with the day as the key.

export const DEFAULT_SHOP_AD = { enabled: true, apples: 5 };
export const SHOP_AD_PREFIX = "shop:";

export function normalizeShopAd(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const apples = Math.trunc(Number(r.apples));
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : DEFAULT_SHOP_AD.enabled,
    apples: Number.isFinite(apples) ? Math.max(1, Math.min(1000, apples)) : DEFAULT_SHOP_AD.apples
  };
}

export async function loadShopAd(sql) {
  try {
    const [row] = await sql`select value from app_settings where key = 'shop_ad'`;
    return normalizeShopAd(row?.value);
  } catch { return normalizeShopAd(null); }
}

export async function saveShopAd(sql, raw, adminId) {
  const cfg = normalizeShopAd(raw);
  await sql`
    insert into app_settings (key, value, updated_at, updated_by)
    values ('shop_ad', ${JSON.stringify(cfg)}::jsonb, now(), ${adminId})
    on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by
  `;
  return cfg;
}

/** What the shop shows: on or off, how many apples, whether today's was taken, and the Israel day (for the red dot). */
export async function shopAdStatus(sql, cfg, userId, ms = Date.now()) {
  const today = israelDay(ms);
  const [row] = await sql`
    select claimed_at from ad_rewards where user_id = ${userId} and match_key = ${SHOP_AD_PREFIX + today}
  `;
  return { enabled: cfg.enabled, apples: cfg.apples, today, watched: !!row?.claimed_at };
}

/** Before the ad: the nonce the app passes to AdMob (one row per player and day; a watched, unclaimed ad keeps its nonce). */
export async function startShopAd(sql, cfg, userId, ms = Date.now()) {
  if (!cfg.enabled) throw httpError(403, "shop_ad_off");
  const key = SHOP_AD_PREFIX + israelDay(ms);
  const nonce = crypto.randomBytes(18).toString("base64url");
  const [r] = await sql`
    insert into ad_rewards (nonce, user_id, match_key, coins)
    values (${nonce}, ${userId}, ${key}, 0)
    on conflict (user_id, match_key) do update set nonce = ad_rewards.nonce
    returning nonce, claimed_at, verified_at
  `;
  if (r.claimed_at) throw httpError(409, "already_watched");
  return { nonce: r.nonce, apples: cfg.apples, verified: !!r.verified_at };
}

/**
 * After the ad: pays the apples once, if AdMob has confirmed it (409 ad_not_verified: try again shortly). The day is
 * the one the ad was started on, so an ad that ends just after midnight still pays.
 */
export async function claimShopAd(sql, cfg, userId, nonce, ms = Date.now()) {
  const [row] = await sql`
    select match_key, verified_at, claimed_at from ad_rewards
    where nonce = ${String(nonce || "")} and user_id = ${userId} and match_key like ${SHOP_AD_PREFIX + "%"}
  `;
  if (!row) throw httpError(400, "unknown_ad");
  if (row.claimed_at) throw httpError(409, "already_watched");
  if (!row.verified_at) throw httpError(409, "ad_not_verified");
  const claimed = await sql`
    update ad_rewards set claimed_at = now()
    where nonce = ${nonce} and user_id = ${userId} and verified_at is not null and claimed_at is null
    returning match_key
  `;
  if (!claimed.length) throw httpError(409, "already_watched");
  const day = row.match_key.slice(SHOP_AD_PREFIX.length);
  const paid = await grantBundle(sql, userId, `shopad:${day}`, { apples: cfg.apples }, "shop_ad");
  return { apples: paid ? cfg.apples : 0, shopAd: await shopAdStatus(sql, cfg, userId, ms) };
}

/** The back office: how many players took today's apples. */
export async function adminShopAd(sql) {
  const [t] = await sql`
    select count(*) filter (where claimed_at is not null)::int as today
    from ad_rewards where match_key = ${SHOP_AD_PREFIX + israelDay()}
  `;
  return t;
}
