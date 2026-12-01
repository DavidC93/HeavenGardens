import { db } from "./_lib/db.mjs";
import { requireAdmin, requireUser } from "./_lib/auth.mjs";
import { handleError, json, methodNotAllowed, readJson } from "./_lib/http.mjs";
import { rateLimit } from "./_lib/ratelimit.mjs";
import { httpError, loadState } from "./_lib/economy.mjs";
import { requireSupportedClient } from "./_lib/appconfig.mjs";
import { adminReferrals, enterCode, loadReferrals, markSeen, referralStatus, saveReferrals } from "./_lib/referrals.mjs";

/**
 * Bring a friend.
 *   GET ?device=…                      (signed in) my code, the rules, whether I may still enter a code, my friends
 *   POST { action: "enter", code, device }   (signed in) a new player enters a friend's code -> { apples, friend, state }
 *   POST { action: "seen" }            (signed in) the news of my friends' gifts was shown
 *   GET ?admin=1                       (admins) { config, totals, recent }
 *   POST { action: "saveConfig", config }    (admins) -> { config }
 */
export async function handler(event) {
  try {
    const sql = db();
    if (event.httpMethod === "GET" && event.queryStringParameters?.admin) {
      await requireAdmin(event);
      const [config, data] = await Promise.all([loadReferrals(sql), adminReferrals(sql)]);
      return json(200, { config, ...data });
    }
    if (event.httpMethod !== "GET" && event.httpMethod !== "POST") return methodNotAllowed(["GET", "POST"]);
    await requireSupportedClient(event, sql);
    const body = event.httpMethod === "POST" ? await readJson(event) : {};
    if (body.action === "saveConfig") {
      const admin = await requireAdmin(event);
      return json(200, { config: await saveReferrals(sql, body.config, admin.id) });
    }
    const user = await requireUser(event);
    await rateLimit("referral", user.id, sql);
    const cfg = await loadReferrals(sql);
    if (event.httpMethod === "GET") return json(200, await referralStatus(sql, cfg, user.id, event.queryStringParameters?.device));
    switch (body.action) {
      case "enter": {
        const out = await enterCode(sql, cfg, user.id, body.code, body.device);
        return json(200, { ...out, state: await loadState(sql, user.id), status: await referralStatus(sql, cfg, user.id, body.device) });
      }
      case "seen":
        await markSeen(sql, user.id);
        return json(200, { ok: true });
      default:
        throw httpError(400, "unknown_action");
    }
  } catch (error) {
    return handleError(error);
  }
}
