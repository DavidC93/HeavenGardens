import crypto from "node:crypto";
import { ECONOMY, ensureStarter, grantBundle, httpError, loadCatalog } from "./economy.mjs";

// Coupons made in the back office: a code (chosen, or random) and what it gives (coins, golden apples, packs, single
// cards). Each player can use a coupon once; a coupon may also have a total limit, an end date, or be for one player
// only. A batch is many random one-use codes with the same gift. The gift is paid through grantBundle under the key
// "coupon:<id>", so a coupon can never pay the same player twice.

export const CODE_RX = /^[a-z0-9_-]{3,32}$/;
// no 0/o, 1/i/l: a code read off a screen or a paper is typed right
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const MAX_BATCH = 1000;

export function normalizeCode(raw) {
  return String(raw ?? "").trim().toLowerCase().replace(/\s+/g, "");
}

export function randomCode(length = 10) {
  let s = "";
  for (let i = 0; i < length; i++) s += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
  return s;
}

const int = (v, min, max) => Math.max(min, Math.min(max, Math.trunc(Number(v) || 0)));

/** What a coupon gives, cleaned: unknown cards and packs are dropped; an empty gift is refused. */
export function normalizeRewards(raw, catalogIds) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = {};
  const coins = int(r.coins, 0, 10_000_000);
  const apples = int(r.apples, 0, 100_000);
  if (coins > 0) out.coins = coins;
  if (apples > 0) out.apples = apples;
  const packs = {};
  for (const p of ECONOMY.packs) {
    const n = int(r.packs?.[p.id], 0, 10);
    if (n > 0) packs[p.id] = n;
  }
  if (Object.keys(packs).length) out.packs = packs;
  const cards = {};
  for (const [id, n] of Object.entries(r.cards && typeof r.cards === "object" ? r.cards : {})) {
    const k = int(n, 0, 20);
    if (k > 0 && catalogIds.has(id)) cards[id] = k;
  }
  const unknown = Object.keys(r.cards || {}).filter(id => !catalogIds.has(id));
  if (unknown.length) throw httpError(400, "unknown_card", `unknown card ${unknown.join(", ")}`);
  if (Object.keys(cards).length > 20) throw httpError(400, "too_many_cards");
  if (Object.keys(cards).length) out.cards = cards;
  if (!Object.keys(out).length) throw httpError(400, "empty_rewards");
  return out;
}

// ---------------------------------------------------------------- the player

/**
 * Uses a coupon. Returns { coupon, rewards, paid } where paid is what grantBundle gave (packs opened, cards drawn).
 * Errors: unknown_coupon (also a coupon for someone else), coupon_inactive, coupon_expired, coupon_used_up,
 * already_redeemed.
 */
export async function redeemCoupon(sql, userId, rawCode) {
  const code = normalizeCode(rawCode);
  if (!CODE_RX.test(code)) throw httpError(404, "unknown_coupon");
  const [c] = await sql`
    select id, rewards, max_uses, uses, expires_at, user_id, active from coupons where code = ${code}
  `;
  if (!c || (c.user_id && c.user_id !== userId)) throw httpError(404, "unknown_coupon");
  const id = Number(c.id);

  // one statement: count the use (the row lock keeps a total limit exact) and remember who used it
  const [r] = await sql`
    with u as (
      update coupons set uses = uses + 1
      where id = ${id} and active and (expires_at is null or expires_at > now()) and (max_uses is null or uses < max_uses)
        and not exists (select 1 from coupon_redemptions where coupon_id = ${id} and user_id = ${userId})
      returning id
    ),
    ins as (
      insert into coupon_redemptions (coupon_id, user_id) select id, ${userId} from u
      on conflict do nothing
      returning 1
    )
    select (select count(*) from u)::int as counted, (select count(*) from ins)::int as inserted
  `;
  // the same player twice at the same moment: the second one counted a use it does not get
  if (r.counted && !r.inserted) await sql`update coupons set uses = greatest(0, uses - 1) where id = ${id}`;

  if (!r.inserted) {
    const [mine] = await sql`select 1 from coupon_redemptions where coupon_id = ${id} and user_id = ${userId}`;
    if (mine) {
      // used before: a gift that was never paid (the server stopped in between) is paid now, once
      await ensureStarter(sql, userId);
      const paid = await grantBundle(sql, userId, `coupon:${id}`, c.rewards, "coupon");
      if (paid) return { coupon: id, rewards: c.rewards, paid };
      throw httpError(409, "already_redeemed");
    }
    if (!c.active) throw httpError(410, "coupon_inactive");
    if (c.expires_at && new Date(c.expires_at) <= new Date()) throw httpError(410, "coupon_expired");
    throw httpError(410, "coupon_used_up");
  }
  await ensureStarter(sql, userId);
  const paid = await grantBundle(sql, userId, `coupon:${id}`, c.rewards, "coupon");
  if (!paid) throw httpError(409, "already_redeemed");
  return { coupon: id, rewards: c.rewards, paid };
}

// ---------------------------------------------------------------- the back office

/** A player by email, account id or the in-game player id "HG-XXXXXXXXXX". */
export async function findPlayer(sql, raw) {
  const q = String(raw ?? "").trim();
  if (!q) return null;
  const code = q.replace(/^hg-?/i, "").replace(/-/g, "").toLowerCase();
  const rows = await sql`
    select id, email, display_name from app_users
    where lower(email) = lower(${q}) or id::text = ${q}
      or (${/^[0-9a-f]{10,32}$/.test(code) ? code + "%" : ""} <> '' and replace(id::text, '-', '') like ${code + "%"})
    limit 2
  `;
  if (rows.length === 0) throw httpError(404, "player_not_found");
  if (rows.length > 1) throw httpError(400, "player_ambiguous");
  return rows[0];
}

/**
 * Creates a coupon, or a batch of random one-use codes.
 * input = { code?, count?, rewards, maxUses?, expiresAt?, player?, note? }: no code (or count > 1) means random codes.
 */
export async function createCoupons(sql, adminId, input) {
  const catalogIds = new Set((await loadCatalog(sql)).map(c => c.id));
  const rewards = normalizeRewards(input?.rewards, catalogIds);
  const count = int(input?.count || 1, 1, MAX_BATCH);
  const custom = normalizeCode(input?.code);
  if (custom && count > 1) throw httpError(400, "batch_is_random");
  if (custom && !CODE_RX.test(custom)) throw httpError(400, "bad_code");
  let expiresAt = null;
  if (input?.expiresAt) {
    const d = new Date(input.expiresAt);
    if (Number.isNaN(d.getTime())) throw httpError(400, "bad_date");
    if (d <= new Date()) throw httpError(400, "date_in_past");
    expiresAt = d.toISOString();
  }
  const maxUses = count > 1 ? 1 : input?.maxUses == null || input.maxUses === "" ? null : int(input.maxUses, 1, 10_000_000);
  const player = input?.player ? await findPlayer(sql, input.player) : null;
  const note = String(input?.note || "").trim().slice(0, 200) || null;
  const batchId = count > 1 ? crypto.randomUUID() : null;
  const json = JSON.stringify(rewards);

  if (custom) {
    const rows = await sql`
      insert into coupons (code, rewards, max_uses, expires_at, user_id, note, created_by)
      values (${custom}, ${json}::jsonb, ${maxUses}, ${expiresAt}, ${player?.id ?? null}, ${note}, ${adminId})
      on conflict (code) do nothing
      returning id, code
    `;
    if (!rows.length) throw httpError(409, "code_taken");
    return { codes: rows.map(r => r.code), batchId: null };
  }
  const codes = [];
  for (let attempt = 0; attempt < 5 && codes.length < count; attempt++) {
    const want = Array.from({ length: count - codes.length }, () => randomCode());
    const rows = await sql`
      insert into coupons (code, batch_id, rewards, max_uses, expires_at, user_id, note, created_by)
      select x.code, ${batchId}, ${json}::jsonb, ${maxUses}, ${expiresAt}, ${player?.id ?? null}, ${note}, ${adminId}
      from jsonb_array_elements_text(${JSON.stringify(want)}::jsonb) as x(code)
      on conflict (code) do nothing
      returning code
    `;
    codes.push(...rows.map(r => r.code));
  }
  return { codes, batchId };
}

/** The list: single coupons, and one line per batch. */
export async function listCoupons(sql) {
  const [singles, batches, totals] = await Promise.all([
    sql`
      select c.id, c.code, c.rewards, c.max_uses, c.uses, c.expires_at, c.active, c.note, c.created_at,
        c.user_id, u.email as player_email, u.display_name as player_name, a.email as created_by_email
      from coupons c
      left join app_users u on u.id = c.user_id
      left join app_users a on a.id = c.created_by
      where c.batch_id is null
      order by c.created_at desc
      limit 300
    `,
    sql`
      select c.batch_id, count(*)::int as codes, count(*) filter (where c.uses > 0)::int as used,
        min(c.created_at) as created_at, max(c.expires_at) as expires_at, bool_or(c.active) as active,
        (array_agg(c.rewards))[1] as rewards, max(c.note) as note, max(u.email) as player_email
      from coupons c
      left join app_users u on u.id = c.user_id
      where c.batch_id is not null
      group by c.batch_id
      order by min(c.created_at) desc
      limit 100
    `,
    sql`select count(*)::int as redemptions, count(distinct user_id)::int as players from coupon_redemptions`
  ]);
  return { coupons: singles.map(c => ({ ...c, id: Number(c.id) })), batches, totals: totals[0] };
}

/** Who used a coupon (or a batch's codes), newest first. */
export async function couponRedemptions(sql, { id, batchId }) {
  if (batchId) {
    return sql`
      select c.code, r.redeemed_at, r.user_id, u.email, u.display_name, u.nickname
      from coupons c
      left join coupon_redemptions r on r.coupon_id = c.id
      left join app_users u on u.id = r.user_id
      where c.batch_id = ${String(batchId)}::uuid
      order by r.redeemed_at desc nulls last, c.code
      limit ${MAX_BATCH}
    `;
  }
  return sql`
    select r.redeemed_at, r.user_id, u.email, u.display_name, u.nickname
    from coupon_redemptions r join app_users u on u.id = r.user_id
    where r.coupon_id = ${Number(id)}
    order by r.redeemed_at desc
    limit 300
  `;
}

/** Turns a coupon (or a whole batch) on or off. */
export async function setCouponActive(sql, { id, batchId, active }) {
  const on = active === true;
  const rows = batchId
    ? await sql`update coupons set active = ${on} where batch_id = ${String(batchId)}::uuid returning id`
    : await sql`update coupons set active = ${on} where id = ${Number(id)} returning id`;
  if (!rows.length) throw httpError(404, "not_found");
  return { updated: rows.length };
}

/** Deletes a coupon (or batch) that nobody used yet; a used one can only be turned off (its history stays). */
export async function deleteCoupon(sql, { id, batchId }) {
  const rows = batchId
    ? await sql`delete from coupons where batch_id = ${String(batchId)}::uuid and not exists (select 1 from coupons x where x.batch_id = ${String(batchId)}::uuid and x.uses > 0) returning id`
    : await sql`delete from coupons where id = ${Number(id)} and uses = 0 returning id`;
  if (!rows.length) throw httpError(409, "coupon_used");
  return { deleted: rows.length };
}
