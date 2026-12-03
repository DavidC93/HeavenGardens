import { db } from "./_lib/db.mjs";
import { requireAdmin, requireUser } from "./_lib/auth.mjs";
import { handleError, json, methodNotAllowed, readJson } from "./_lib/http.mjs";
import { rateLimit } from "./_lib/ratelimit.mjs";
import { httpError, loadState } from "./_lib/economy.mjs";
import { requireSupportedClient } from "./_lib/appconfig.mjs";
import { adminDaily, claimDaily, dailyStatus, loadDaily, saveDaily } from "./_lib/daily.mjs";
import { adminShopAd, loadShopAd, saveShopAd } from "./_lib/shopad.mjs";

/**
 * Daily bonus.
 *   GET                        (signed in) { enabled, days[7], today, claimed, day, reset, nextAt }
 *   POST { action: "claim" }   (signed in) today's gift -> { day, bundle, paid, status, state }
 *   GET ?admin=1               (admins) { config, stats, shopAd: { config, stats } }
 *   POST { action: "saveConfig", config }   (admins) -> { config }
 *   POST { action: "saveShopAd", config }   (admins) the shop's daily ad for golden apples -> { config }
 */
export async function handler(event) {
  try {
    const sql = db();
    if (event.httpMethod === "GET" && event.queryStringParameters?.admin) {
      await requireAdmin(event);
      const [config, stats, adConfig, adStats] = await Promise.all([loadDaily(sql), adminDaily(sql), loadShopAd(sql), adminShopAd(sql)]);
      return json(200, { config, stats, shopAd: { config: adConfig, stats: adStats } });
    }
    if (event.httpMethod !== "GET" && event.httpMethod !== "POST") return methodNotAllowed(["GET", "POST"]);
    await requireSupportedClient(event, sql);
    const body = event.httpMethod === "POST" ? await readJson(event) : {};
    if (body.action === "saveConfig") {
      const admin = await requireAdmin(event);
      return json(200, { config: await saveDaily(sql, body.config, admin.id) });
    }
    if (body.action === "saveShopAd") {
      const admin = await requireAdmin(event);
      return json(200, { config: await saveShopAd(sql, body.config, admin.id) });
    }
    const user = await requireUser(event);
    await rateLimit("daily", user.id, sql);
    const cfg = await loadDaily(sql);
    if (event.httpMethod === "GET") return json(200, await dailyStatus(sql, cfg, user.id));
    if (body.action !== "claim") throw httpError(400, "unknown_action");
    const out = await claimDaily(sql, cfg, user.id);
    return json(200, { ...out, state: await loadState(sql, user.id) });
  } catch (error) {
    return handleError(error);
  }
}
