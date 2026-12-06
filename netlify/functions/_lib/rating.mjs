import { httpError } from "./economy.mjs";

// "Do you like the game?" — asked once per player, after their first real win (the app decides when). Yes: "would
// you rate us?" (yes opens the game's Google Play page). No: the app offers the message-to-support form. Every step
// is recorded here for the back office; Google never tells anyone whether a player really left a rating.

export async function ratingStatus(sql, userId) {
  const [row] = await sql`select asked_at, liked, will_rate from rating_prompts where user_id = ${userId}`;
  return { asked: !!row };
}

const bool = v => (typeof v === "boolean" ? v : null);

/**
 * action "shown": the question appeared (it never appears again for this player).
 * action "answer": { liked?, rate?, feedback? } — only the answers given are stored; earlier ones stay.
 */
export async function recordRating(sql, userId, body) {
  const appVersion = String(body?.appVersion || "").slice(0, 40) || null;
  const language = String(body?.language || "").slice(0, 20) || null;
  if (body?.action === "shown") {
    await sql`
      insert into rating_prompts (user_id, app_version, language) values (${userId}, ${appVersion}, ${language})
      on conflict (user_id) do nothing
    `;
    return ratingStatus(sql, userId);
  }
  if (body?.action !== "answer") throw httpError(400, "unknown_action");
  const liked = bool(body.liked), rate = bool(body.rate);
  const feedback = body.feedback === true;
  if (liked === null && rate === null && !feedback) throw httpError(400, "nothing_to_record");
  await sql`
    insert into rating_prompts (user_id, liked, will_rate, feedback, answered_at, app_version, language)
    values (${userId}, ${liked}, ${rate}, ${feedback}, now(), ${appVersion}, ${language})
    on conflict (user_id) do update set
      liked = coalesce(excluded.liked, rating_prompts.liked),
      will_rate = coalesce(excluded.will_rate, rating_prompts.will_rate),
      feedback = rating_prompts.feedback or excluded.feedback,
      answered_at = now()
  `;
  return ratingStatus(sql, userId);
}

/** The back office: totals and the newest answers. */
export async function adminRatings(sql) {
  const [totals, recent] = await Promise.all([
    sql`
      select count(*)::int as asked,
        count(*) filter (where liked is true)::int as liked,
        count(*) filter (where liked is false)::int as disliked,
        count(*) filter (where liked is null)::int as no_answer,
        count(*) filter (where will_rate is true)::int as will_rate,
        count(*) filter (where will_rate is false)::int as wont_rate,
        count(*) filter (where feedback)::int as feedback
      from rating_prompts
    `,
    sql`
      select r.user_id, r.asked_at, r.answered_at, r.liked, r.will_rate, r.feedback, r.app_version, r.language,
        u.email, u.display_name, u.nickname
      from rating_prompts r join app_users u on u.id = r.user_id
      order by r.asked_at desc
      limit 300
    `
  ]);
  return { totals: totals[0], recent };
}
