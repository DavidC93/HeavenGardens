import { db } from "./_lib/db.mjs";
import { requireAdmin, requireUser } from "./_lib/auth.mjs";
import { handleError, json, methodNotAllowed, readJson } from "./_lib/http.mjs";
import { rateLimit } from "./_lib/ratelimit.mjs";
import { httpError } from "./_lib/economy.mjs";
import { adminPush, loadPush, logPush, registerToken, savePush, sendToAll, sendToUser } from "./_lib/push.mjs";

/**
 * Push notifications.
 *   POST { action: "register", token, lang }   (signed in) this phone can receive the player's notifications
 *   GET ?admin=1                               (admins) { config, ready, counts, log }
 *   POST { action: "send", target: "all" | <user id>, he: {title, body}, en: {title, body} }   (admins) -> { sent, failed }
 *   POST { action: "saveConfig", config }      (admins) -> { config }
 */
export async function handler(event) {
  try {
    const sql = db();
    if (event.httpMethod === "GET") {
      if (!event.queryStringParameters?.admin) return methodNotAllowed(["POST"]);
      await requireAdmin(event);
      const [config, data] = await Promise.all([loadPush(sql), adminPush(sql)]);
      return json(200, { config, ...data });
    }
    if (event.httpMethod !== "POST") return methodNotAllowed(["GET", "POST"]);
    const body = await readJson(event);
    switch (body.action) {
      case "register": {
        const user = await requireUser(event);
        await rateLimit("push", user.id, sql);
        await registerToken(sql, user.id, body.token, body.lang);
        return json(200, { ok: true });
      }
      case "send": {
        const admin = await requireAdmin(event);
        const t = {};
        for (const l of ["he", "en"]) {
          const title = String(body[l]?.title || "").trim().slice(0, 80), text = String(body[l]?.body || "").trim().slice(0, 240);
          if (title) t[l] = { title, body: text };
        }
        if (!t.he && !t.en) throw httpError(400, "empty_message");
        // a phone in a language without a text gets the other one
        t.he ??= t.en; t.en ??= t.he;
        const target = String(body.target || "all");
        let result;
        if (target === "all") result = await sendToAll(t, { kind: "admin" });
        else {
          // the account id, or the player id shown in the game ("HG-" + the first 10 hex digits of the account id)
          const code = target.replace(/^hg-?/i, "").replace(/-/g, "").toLowerCase();
          const [user] = await sql`
            select id from app_users
            where id::text = ${target} or (${/^[0-9a-f]{10}$/.test(code)} and replace(id::text, '-', '') like ${code + "%"})
            limit 1
          `;
          if (!user) throw httpError(404, "player_not_found");
          result = await sendToUser(sql, user.id, t, { kind: "admin" });
        }
        await logPush(sql, "admin", target, t, result, admin.id);
        return json(200, result);
      }
      case "saveConfig": {
        const admin = await requireAdmin(event);
        return json(200, { config: await savePush(sql, body.config, admin.id) });
      }
      default:
        throw httpError(400, "unknown_action");
    }
  } catch (error) {
    return handleError(error);
  }
}
