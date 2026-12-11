import { db } from "./_lib/db.mjs";
import { passwordHash, requireAdmin } from "./_lib/auth.mjs";
import { handleError, json, methodNotAllowed, readJson } from "./_lib/http.mjs";
import { rateLimit } from "./_lib/ratelimit.mjs";
import { ECONOMY, RARITIES, ensureStarter, httpError, loadCatalog, loadState, maxCopiesOf } from "./_lib/economy.mjs";
import { leagueOf, loadRanks, playerRank, seasonAt, seasonResetPoints } from "./_lib/ranks.mjs";
import { setTester } from "./_lib/testers.mjs";

/**
 * Back office: players (admins only).
 *   GET  ?q=text&sort=recent|new|games|points|spent   search by email, name, id or the in-game player id "HG-XXXXXXXXXX" (200 at most),
 *                          with activity (last seen, build, games), league and season points, purchases, and totals for the whole game
 *   GET  ?id=<user id>      the player: account, wallet, collection, shards, purchases, spending, recent history
 *   POST { action: "grant", userId, coins, apples, cards: {id: n}, shards: {rarity: n}, note }
 *        adds (or, with negative numbers, removes) currency, cards and shards in one atomic step; logged with the admin
 *   POST { action: "setPassword", userId, password }
 *        a new password for a player who forgot theirs (they sign in with their email); every session of the player
 *        ends, and the change is logged with the admin (never the password)
 *   POST { action: "setTester", userId, on }   a tester sees the draft cards in the tester app version
 */
/** The list price of a store product in dollars (Google charges local prices; this is the base price set in Play Console). */
const usdOf = productId => Number(ECONOMY.appleProducts.find(p => p.id === productId)?.usd || 0);
const money = n => Math.round(n * 100) / 100;

/** The player's league now: points from an older season are shown as they will be after the season reset. */
function rankNow(cfg, season, row) {
  if (!row || row.rank_season == null) return null;
  let points = Number(row.rank_points) || 0;
  if (row.rank_season !== season.id) points = seasonResetPoints(cfg, points, row.rank_season, season);
  const l = leagueOf(cfg, points);
  return { league: l.league, he: l.he, points, games: Number(row.rank_games) || 0 };
}

const int = (v, min, max) => Math.max(min, Math.min(max, Math.trunc(Number(v) || 0)));

export async function handler(event) {
  try {
    const admin = await requireAdmin(event);
    const sql = db();
    await rateLimit("economy", `admin-${admin.id}`, sql);

    if (event.httpMethod === "GET") {
      const id = event.queryStringParameters?.id;
      if (id) return json(200, await playerDetail(sql, id));
      const q = String(event.queryStringParameters?.q || "").trim().slice(0, 100);
      const like = `%${q.replace(/[\\%_]/g, m => "\\" + m)}%`;
      // the player id shown in the game is "HG-" + the first 10 hex digits of the account id
      const code = q.replace(/^hg-?/i, "").replace(/-/g, "").toLowerCase();
      const codePrefix = /^[0-9a-f]{6,32}$/.test(code) ? code + "%" : "";
      const sort = ["recent", "new", "games", "points", "spent", "ads"].includes(event.queryStringParameters?.sort) ? event.queryStringParameters.sort : "recent";
      // last_seen_at / last_client come from migration 008; read through to_jsonb so the list works before it runs
      const rows = await sql`
        select u.id, u.email, u.display_name, to_jsonb(u) ->> 'nickname' as nickname, u.role, u.created_at, w.coins, w.apples,
          pr.season as rank_season, pr.points as rank_points, pr.games as rank_games,
          coalesce(b.products, '{}') as products, coalesce(b.tests, 0)::int as test_purchases,
          (to_jsonb(u) ->> 'last_seen_at')::timestamptz as last_seen_at, to_jsonb(u) ->> 'last_client' as last_client,
          coalesce(m.games, 0)::int as games, coalesce(m.wins, 0)::int as wins, m.last_match,
          (select string_agg(i.provider, ',') from user_identities i where i.user_id = u.id) as providers,
          greatest((to_jsonb(u) ->> 'last_seen_at')::timestamptz, m.last_match) as last_active,
          coalesce(ad.watched, 0)::int as ads_watched
        from app_users u
        left join player_wallets w on w.user_id = u.id
        left join player_ranks pr on pr.user_id = u.id
        left join lateral (
          select array_agg(p.product_id) filter (where t.test is false) as products, sum(p.apples) filter (where t.test is false) as apples,
            count(*) filter (where t.test is not false) as tests
          from iap_purchases p cross join lateral (select (select coalesce((e.detail ->> 'test')::boolean, true) from economy_events e where e.user_id = p.user_id and e.kind = 'purchase'
            and e.created_at = p.created_at and e.detail ->> 'productId' = p.product_id limit 1) as test) t
          where p.user_id = u.id
        ) b on true
        left join lateral (
          select count(*) as games, count(*) filter (where r.result = 'win') as wins, max(r.created_at) as last_match
          from match_results r where r.user_id = u.id
        ) m on true
        left join lateral (
          -- an ad counts as watched when Google confirmed it to the end (verified), paid or not
          select count(*) filter (where a.verified_at is not null) as watched from ad_rewards a where a.user_id = u.id
        ) ad on true
        where ${q} = '' or u.email ilike ${like} or u.display_name ilike ${like} or u.id::text = ${q}
          or (${codePrefix} <> '' and replace(u.id::text, '-', '') like ${codePrefix})
        order by
          case when ${sort} = 'new' then u.created_at end desc,
          case when ${sort} = 'games' then coalesce(m.games, 0) end desc,
          case when ${sort} = 'points' then coalesce(pr.points, -1) end desc,
          case when ${sort} = 'spent' then coalesce(b.apples, 0) end desc,
          case when ${sort} = 'ads' then coalesce(ad.watched, 0) end desc,
          last_active desc nulls last, u.created_at desc
        limit 200
      `;
      const [stats] = await sql`
        with a as (
          select u.created_at, greatest((to_jsonb(u) ->> 'last_seen_at')::timestamptz,
            (select max(r.created_at) from match_results r where r.user_id = u.id)) as last_active,
            exists (select 1 from match_results r where r.user_id = u.id) as played
          from app_users u
        )
        select count(*)::int as total,
          count(*) filter (where last_active > now() - interval '1 day')::int as day,
          count(*) filter (where last_active > now() - interval '7 days')::int as week,
          count(*) filter (where played)::int as played,
          count(*) filter (where created_at > now() - interval '7 days')::int as new_week
        from a
      `;
      // real purchases only: Google's test purchases (license testers) are marked; the ones from before the mark were all tests
      const sales = await sql`
        select p.product_id, p.user_id, t.test from iap_purchases p cross join lateral (select (select coalesce((e.detail ->> 'test')::boolean, true) from economy_events e where e.user_id = p.user_id and e.kind = 'purchase'
            and e.created_at = p.created_at and e.detail ->> 'productId' = p.product_id limit 1) as test) t
      `;
      const real = sales.filter(r => r.test === false);
      stats.payers = new Set(real.map(r => r.user_id)).size;
      // rewarded ads watched to the end (Google's confirmation), the whole game
      const [ads] = await sql`
        select count(*)::int as total,
          count(*) filter (where verified_at > now() - interval '1 day')::int as day,
          count(*) filter (where verified_at > now() - interval '7 days')::int as week,
          count(distinct user_id)::int as viewers
        from ad_rewards where verified_at is not null
      `;
      stats.ads = ads;
      stats.revenue = money(real.reduce((sum, r) => sum + usdOf(r.product_id), 0));
      const cfg = await loadRanks(sql);
      const season = seasonAt(cfg);
      const players = rows.map(({ rank_season, rank_points, rank_games, products, ...p }) => ({
        ...p,
        rank: rankNow(cfg, season, { rank_season, rank_points, rank_games }),
        purchases: (products || []).length,
        spent: money((products || []).reduce((sum, id) => sum + usdOf(id), 0))
      }));
      return json(200, { players, stats, season, leagues: cfg.leagues.map(l => ({ league: l.league, he: l.he })) });
    }

    if (event.httpMethod !== "POST") return methodNotAllowed(["GET", "POST"]);
    const body = await readJson(event);
    if (body.action === "setPassword") return json(200, await setPassword(sql, admin, body));
    if (body.action === "setTester") return json(200, { ok: true, tester: await setTester(sql, body.userId, body.on === true) });
    if (body.action !== "grant") throw httpError(400, "unknown_action");
    const userId = String(body.userId || "");
    const [user] = await sql`select id from app_users where id::text = ${userId}`;
    if (!user) throw httpError(404, "player_not_found");

    const coins = int(body.coins, -10_000_000, 10_000_000);
    const apples = int(body.apples, -1_000_000, 1_000_000);
    const catalog = await loadCatalog(sql);
    const byId = Object.fromEntries(catalog.map(c => [c.id, c]));
    const cards = Object.entries(body.cards || {})
      .map(([cardId, n]) => ({ card_id: cardId, n: int(n, -100, 100) }))
      .filter(c => c.n !== 0);
    const unknown = cards.filter(c => !byId[c.card_id]).map(c => c.card_id);
    if (unknown.length > 0) return json(400, { error: "unknown_card", cards: unknown });
    const cardRows = cards.map(c => ({ ...c, max: maxCopiesOf(byId[c.card_id]) }));
    const shards = Object.entries(body.shards || {})
      .filter(([r]) => RARITIES.includes(r))
      .map(([rarity, n]) => ({ rarity, n: int(n, -100_000, 100_000) }))
      .filter(s => s.n !== 0);
    const note = String(body.note || "").slice(0, 200);
    if (coins === 0 && apples === 0 && cardRows.length === 0 && shards.length === 0) throw httpError(400, "nothing_to_grant");

    // a player who never opened the game's economy gets the starting wallet and collection first
    await ensureStarter(sql, user.id);
    await sql`
      with w as (
        update player_wallets
        set coins = greatest(0, coins + ${coins}), apples = greatest(0, apples + ${apples}), updated_at = now()
        where user_id = ${user.id}
        returning 1
      ),
      x as (select * from jsonb_to_recordset(${JSON.stringify(cardRows)}::jsonb) as x(card_id text, n int, max int)),
      c as (
        insert into player_cards (user_id, card_id, count, locked)
        select ${user.id}, x.card_id, greatest(0, least(x.max, x.n)), 0 from x
        on conflict (user_id, card_id) do update set
          count = greatest(0, least(
            (select x.max from x where x.card_id = player_cards.card_id),
            player_cards.count + (select x.n from x where x.card_id = player_cards.card_id))),
          updated_at = now()
        returning 1
      ),
      y as (select * from jsonb_to_recordset(${JSON.stringify(shards)}::jsonb) as y(rarity text, n int)),
      s as (
        insert into player_shards (user_id, rarity, amount)
        select ${user.id}, y.rarity, greatest(0, y.n) from y
        on conflict (user_id, rarity) do update set
          amount = greatest(0, player_shards.amount + (select y.n from y where y.rarity = player_shards.rarity))
        returning 1
      ),
      e as (
        insert into economy_events (user_id, kind, detail)
        values (${user.id}, 'admin_grant', ${JSON.stringify({ by: admin.id, coins, apples, cards: Object.fromEntries(cards.map(c => [c.card_id, c.n])), shards: Object.fromEntries(shards.map(s => [s.rarity, s.n])), note })}::jsonb)
        returning 1
      )
      select (select count(*) from w) as wallets, (select count(*) from c) as cards, (select count(*) from s) as shards
    `;
    // a starter card can never be removed below its locked copies' new count
    await sql`update player_cards set locked = least(locked, count) where user_id = ${user.id} and locked > count`;
    return json(200, await playerDetail(sql, user.id));
  } catch (error) {
    return handleError(error);
  }
}

async function setPassword(sql, admin, body) {
  const password = typeof body.password === "string" ? body.password : "";
  if (password.length < 8) throw httpError(400, "weak_password");
  if (password.length > 200) throw httpError(400, "password_too_long");
  const [user] = await sql`select id, email from app_users where id::text = ${String(body.userId || "")}`;
  if (!user) throw httpError(404, "player_not_found");
  // a password signs in together with the email: an account without one cannot use it
  if (!user.email) throw httpError(400, "no_email");
  await sql`update app_users set password_hash = ${passwordHash(password)}, updated_at = now() where id = ${user.id}`;
  await sql`delete from user_sessions where user_id = ${user.id}`;
  try { await sql`delete from password_reset_tokens where user_id = ${user.id}`; } catch { /* old table gone */ }
  await sql`insert into economy_events (user_id, kind, detail) values (${user.id}, 'admin_password', ${JSON.stringify({ by: admin.id })}::jsonb)`;
  return { ok: true };
}

async function playerDetail(sql, id) {
  const [user] = await sql`
    select id, email, display_name, role, created_at, to_jsonb(u) ->> 'nickname' as nickname,
      (to_jsonb(u) ->> 'last_seen_at')::timestamptz as last_seen_at, to_jsonb(u) ->> 'last_client' as last_client,
      coalesce((to_jsonb(u) ->> 'tester')::boolean, false) as tester
    from app_users u where id::text = ${String(id)}
  `;
  if (!user) throw httpError(404, "player_not_found");
  let providers = [];
  try { providers = (await sql`select provider from user_identities where user_id = ${user.id}`).map(r => r.provider); }
  catch { /* sign-in methods table not migrated yet */ }
  const [state, events, matchTotals, matches, purchases, packs, other, adTotals, adRecent] = await Promise.all([
    loadState(sql, user.id),
    sql`select kind, detail, created_at from economy_events where user_id = ${user.id} order by created_at desc limit 30`,
    sql`select mode, result, count(*)::int as n from match_results where user_id = ${user.id} group by mode, result`,
    sql`select mode, result, turns, created_at from match_results where user_id = ${user.id} order by created_at desc limit 15`,
    // real-money purchases (the purchase event next to each one carries Google's test flag)
    sql`select p.product_id, p.order_id, p.apples, p.store, p.created_at, coalesce((e.detail ->> 'test')::boolean, true) as test
      from iap_purchases p
      left join lateral (select detail from economy_events e where e.user_id = p.user_id and e.kind = 'purchase'
        and e.created_at = p.created_at and e.detail ->> 'productId' = p.product_id limit 1) e on true
      where p.user_id = ${user.id} order by p.created_at desc limit 200`,
    // what the in-game currencies were spent on
    sql`select detail ->> 'pack' as pack, count(*)::int as n,
        coalesce(sum((detail -> 'cost' ->> 'coins')::int), 0)::int as coins, coalesce(sum((detail -> 'cost' ->> 'apples')::int), 0)::int as apples
      from economy_events where user_id = ${user.id} and kind = 'pack' group by 1 order by 1`,
    sql`select kind, count(*)::int as n,
        coalesce(sum((detail ->> 'apples')::int) filter (where kind = 'deck_slot'), 0)::int as apples
      from economy_events where user_id = ${user.id} and kind in ('craft', 'deck_slot') group by 1`,
    // rewarded ads ("double the reward"): started, watched to the end (Google confirmed), paid
    sql`select count(*)::int as started,
        count(*) filter (where verified_at is not null)::int as watched,
        count(*) filter (where claimed_at is not null)::int as claimed,
        count(*) filter (where verified_at > now() - interval '1 day')::int as day,
        count(*) filter (where verified_at > now() - interval '7 days')::int as week,
        coalesce(sum(coins) filter (where claimed_at is not null), 0)::int as coins,
        max(verified_at) as last
      from ad_rewards where user_id = ${user.id}`,
    sql`select created_at, verified_at, claimed_at, coins from ad_rewards where user_id = ${user.id} order by created_at desc limit 20`,
  ]);
  const bought = purchases.map(p => ({ ...p, usd: usdOf(p.product_id) }));
  const paid = bought.filter(p => p.test === false);
  const crafts = other.find(r => r.kind === "craft");
  const slots = other.find(r => r.kind === "deck_slot");
  const spending = {
    packs,
    crafts: crafts?.n || 0,
    deckSlots: { n: slots?.n || 0, apples: slots?.apples || 0 },
    coins: packs.reduce((s, p) => s + p.coins, 0),
    apples: packs.reduce((s, p) => s + p.apples, 0) + (slots?.apples || 0)
  };
  const store = { purchases: bought, total: money(paid.reduce((s, p) => s + p.usd, 0)), count: paid.length,
    tests: bought.length - paid.length,
    apples: paid.reduce((s, p) => s + p.apples, 0) };
  const ranks = await loadRanks(sql);
  const rank = await playerRank(sql, ranks, user.id);
  const leagues = ranks.leagues.map(l => ({ league: l.league, he: l.he }));
  // the points as they stand this season (an older season's points are shown as they will be after its reset)
  const season = seasonAt(ranks);
  if (rank && rank.season !== season.id) {
    rank.points = seasonResetPoints(ranks, rank.points, rank.season, season);
    rank.league = leagueOf(ranks, rank.points).league;
  }
  const ads = { ...adTotals[0], recent: adRecent };
  // "do you like the game?" and the coupons used (tables from migration 016)
  let rating = null, coupons = [];
  try {
    [[rating], coupons] = await Promise.all([
      sql`select asked_at, answered_at, liked, will_rate, feedback, app_version from rating_prompts where user_id = ${user.id}`,
      sql`select c.code, c.rewards, r.redeemed_at from coupon_redemptions r join coupons c on c.id = r.coupon_id
        where r.user_id = ${user.id} order by r.redeemed_at desc limit 50`
    ]);
  } catch { /* not migrated yet */ }
  return { player: { ...user, providers }, state, events, matchTotals, matches, rank, leagues, store, spending, ads, rating: rating || null, coupons, season, maxCopies: ECONOMY.maxCopies };
}
