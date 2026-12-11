import { db } from "./_lib/db.mjs";
import { requireAdmin, requireUser } from "./_lib/auth.mjs";
import { isTester } from "./_lib/testers.mjs";
import { activateCards, listCards, saveCard } from "./_lib/cards.mjs";
import { handleError, json, methodNotAllowed, readJson } from "./_lib/http.mjs";

/**
 * GET                    the live catalog (the game).
 * GET ?admin=1           admins: every card, drafts included, each with draft: true|false (back office).
 * GET ?drafts=1          testers (and admins), from the tester app version: the same, so drafts can be tried in games.
 * POST { card }          admins: create (as a draft) or update a card. Returns { cards } (live, for the game's admin
 *                        screen) and { all } (with drafts, for the back office).
 * POST { action: "activate", ids }   admins: make drafts live. Final: a live card is never switched off.
 */
export async function handler(event) {
  try {
    const sql = db();
    if (event.httpMethod === "GET") {
      if (event.queryStringParameters?.admin === "1") {
        await requireAdmin(event);
        return json(200, await listCards(sql, { drafts: true }));
      }
      if (event.queryStringParameters?.drafts === "1") {
        const user = await requireUser(event);
        if (!(await isTester(sql, user))) return json(403, { error: "tester_required" });
        return json(200, await listCards(sql, { drafts: true }));
      }
      return json(200, await listCards(sql));
    }
    if (!["POST", "PUT", "PATCH"].includes(event.httpMethod)) return methodNotAllowed(["GET", "POST", "PUT", "PATCH"]);

    await requireAdmin(event);
    const body = await readJson(event);

    if (body.action === "activate") {
      const activated = await activateCards(sql, body.ids);
      return json(200, { ok: true, activated, all: await listCards(sql, { drafts: true }) });
    }

    const result = await saveCard(sql, body.card || body);
    const [cards, all] = await Promise.all([listCards(sql), listCards(sql, { drafts: true })]);
    if (result.conflict !== undefined) return json(409, { error: "card_changed", version: result.conflict, cards, all });
    return json(200, { ok: true, cards, all });
  } catch (error) {
    return handleError(error);
  }
}
