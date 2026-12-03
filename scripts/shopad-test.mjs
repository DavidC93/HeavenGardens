// Checks the shop's daily ad for golden apples (once per Israel day, only after AdMob's confirmation, separate from
// the "double the reward" limit) on a test branch.
//   DATABASE_URL=<test branch> node scripts/shopad-test.mjs
import { neon } from "@neondatabase/serverless";
import { ensureStarter, loadState, verifyAdDouble } from "../netlify/functions/_lib/economy.mjs";
import { claimShopAd, normalizeShopAd, shopAdStatus, startShopAd } from "../netlify/functions/_lib/shopad.mjs";

const sql = neon(process.env.DATABASE_URL);
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };
const err = async p => { try { await p; return null; } catch (e) { return e.publicCode || e.message; } };

// ---- pure rules
check("defaults: on, 5 apples", (c => c.enabled && c.apples === 5)(normalizeShopAd(null)));
check("config: numbers cleaned and kept in range", normalizeShopAd({ apples: "7" }).apples === 7 && normalizeShopAd({ apples: -3 }).apples === 1 && normalizeShopAd({ apples: "x" }).apples === 5);

// ---- a player
const cfg = normalizeShopAd(null);
const [u] = await sql`insert into app_users (email, display_name, role) values (${"shopad-" + Date.now() + "@example.test"}, 'ShopAd', 'user') returning id`;
try {
  await ensureStarter(sql, u.id);
  const day = n => Date.UTC(2026, 11, 1 + n, 12); // noon UTC = afternoon in Israel
  const apples0 = (await loadState(sql, u.id)).apples;
  check("a new day: waiting, 5 apples", (s => s.enabled && !s.watched && s.apples === 5 && s.today === "2026-12-01")(await shopAdStatus(sql, cfg, u.id, day(0))));
  const s1 = await startShopAd(sql, cfg, u.id, day(0));
  check("start: a nonce", typeof s1.nonce === "string" && s1.nonce.length > 10 && !s1.verified);
  check("start again before watching: the same nonce", (await startShopAd(sql, cfg, u.id, day(0))).nonce === s1.nonce);
  check("claim before AdMob confirmed: refused for now", await err(claimShopAd(sql, cfg, u.id, s1.nonce, day(0))) === "ad_not_verified");
  check("AdMob's callback matches the shop ad", await verifyAdDouble(sql, s1.nonce, u.id, "tx-shop-" + Date.now()));
  const c1 = await claimShopAd(sql, cfg, u.id, s1.nonce, day(0));
  check("claim: +5 apples, status watched", c1.apples === 5 && c1.shopAd.watched && (await loadState(sql, u.id)).apples === apples0 + 5);
  check("claim twice: refused", await err(claimShopAd(sql, cfg, u.id, s1.nonce, day(0))) === "already_watched");
  check("another ad the same day: refused", await err(startShopAd(sql, cfg, u.id, day(0))) === "already_watched");
  check("the next day: waiting again", !(await shopAdStatus(sql, cfg, u.id, day(1))).watched);
  // an ad started just before midnight and claimed after it pays for the day it started on
  const s2 = await startShopAd(sql, { ...cfg, apples: 8 }, u.id, day(1));
  await verifyAdDouble(sql, s2.nonce, u.id, "tx-shop2-" + Date.now());
  const c2 = await claimShopAd(sql, { ...cfg, apples: 8 }, u.id, s2.nonce, day(2));
  check("the amount follows the setting (8), paid for its own day", c2.apples === 8 && (await loadState(sql, u.id)).apples === apples0 + 13 && !c2.shopAd.watched);
  const [lim] = await sql`
    select count(*)::int as n from ad_rewards
    where user_id = ${u.id} and claimed_at > now() - interval '24 hours' and match_key not like 'shop:%'`;
  check("shop ads do not use up the 'double the reward' limit", lim.n === 0);
  check("switched off: refused", await err(startShopAd(sql, { ...cfg, enabled: false }, u.id, day(3))) === "shop_ad_off");
  const s4 = await startShopAd(sql, cfg, u.id, day(4));
  await verifyAdDouble(sql, s4.nonce, u.id, "tx-shop4-" + Date.now());
  check("two claims at once pay once", (await Promise.all([claimShopAd(sql, cfg, u.id, s4.nonce, day(4)).catch(() => null), claimShopAd(sql, cfg, u.id, s4.nonce, day(4)).catch(() => null)])).filter(Boolean).length === 1);
  check("a nonce of another player: unknown", await err(claimShopAd(sql, cfg, "00000000-0000-0000-0000-000000000000", s4.nonce, day(4))) === "unknown_ad");
} finally {
  await sql`delete from app_users where id = ${u.id}`;
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
