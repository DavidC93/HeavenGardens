import { db } from "./_lib/db.mjs";
import { requireAdmin } from "./_lib/auth.mjs";
import { handleError, json, methodNotAllowed, readJson } from "./_lib/http.mjs";
import { rateLimit } from "./_lib/ratelimit.mjs";
import { httpError } from "./_lib/economy.mjs";
import { couponRedemptions, createCoupons, deleteCoupon, listCoupons, setCouponActive } from "./_lib/coupons.mjs";

/**
 * Back office: coupons (admins only).
 *   GET                        { coupons, batches, totals }
 *   GET ?id=… | ?batch=…       who used it (a batch: every code, used or not)
 *   POST { action: "create", code?, count?, rewards, maxUses?, expiresAt?, player?, note? }  -> { codes, batchId }
 *   POST { action: "setActive", id | batchId, active }
 *   POST { action: "delete", id | batchId }   only while nobody used it
 */
export async function handler(event) {
  try {
    const admin = await requireAdmin(event);
    const sql = db();
    await rateLimit("economy", `admin-${admin.id}`, sql);
    if (event.httpMethod === "GET") {
      const q = event.queryStringParameters || {};
      if (q.id || q.batch) return json(200, { redemptions: await couponRedemptions(sql, { id: q.id, batchId: q.batch }) });
      return json(200, await listCoupons(sql));
    }
    if (event.httpMethod !== "POST") return methodNotAllowed(["GET", "POST"]);
    const body = await readJson(event);
    switch (body.action) {
      case "create": return json(200, await createCoupons(sql, admin.id, body));
      case "setActive": return json(200, await setCouponActive(sql, body));
      case "delete": return json(200, await deleteCoupon(sql, body));
      default: throw httpError(400, "unknown_action");
    }
  } catch (error) {
    return handleError(error);
  }
}
