import { db } from "./_lib/db.mjs";
import { requireAdmin, requireUser } from "./_lib/auth.mjs";
import { handleError, json, methodNotAllowed, readJson } from "./_lib/http.mjs";
import { rateLimit } from "./_lib/ratelimit.mjs";
import { requireSupportedClient } from "./_lib/appconfig.mjs";
import { adminRatings, ratingStatus, recordRating } from "./_lib/rating.mjs";

/**
 * "Do you like the game?" after the first real win.
 *   GET                         (signed in) { asked }
 *   POST { action: "shown" }    (signed in) the question appeared -> { asked: true }
 *   POST { action: "answer", liked?, rate?, feedback? }   (signed in) -> { asked: true }
 *   GET ?admin=1                (admins) { totals, recent }
 */
export async function handler(event) {
  try {
    const sql = db();
    if (event.httpMethod === "GET" && event.queryStringParameters?.admin) {
      await requireAdmin(event);
      return json(200, await adminRatings(sql));
    }
    if (event.httpMethod !== "GET" && event.httpMethod !== "POST") return methodNotAllowed(["GET", "POST"]);
    await requireSupportedClient(event, sql);
    const user = await requireUser(event);
    await rateLimit("rating", user.id, sql);
    if (event.httpMethod === "GET") return json(200, await ratingStatus(sql, user.id));
    return json(200, await recordRating(sql, user.id, await readJson(event)));
  } catch (error) {
    return handleError(error);
  }
}
