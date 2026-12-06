import { db } from "./_lib/db.mjs";
import { requireUser } from "./_lib/auth.mjs";
import { handleError, json, methodNotAllowed, readJson } from "./_lib/http.mjs";
import { rateLimit } from "./_lib/ratelimit.mjs";
import { loadState } from "./_lib/economy.mjs";
import { requireSupportedClient } from "./_lib/appconfig.mjs";
import { redeemCoupon } from "./_lib/coupons.mjs";

/**
 * Coupons, from the game's settings.
 *   POST { code }   (signed in) -> { paid: { coins, apples, packs: [{ pack, cards }], cards? }, state }
 *   errors: unknown_coupon, coupon_inactive, coupon_expired, coupon_used_up, already_redeemed, rate_limited
 */
export async function handler(event) {
  try {
    if (event.httpMethod !== "POST") return methodNotAllowed(["POST"]);
    const sql = db();
    await requireSupportedClient(event, sql);
    const user = await requireUser(event);
    // codes are guessed one per request: a few tries, then a pause
    await rateLimit("coupon", user.id, sql);
    const body = await readJson(event);
    const out = await redeemCoupon(sql, user.id, body.code);
    return json(200, { paid: out.paid, state: await loadState(sql, user.id) });
  } catch (error) {
    return handleError(error);
  }
}
