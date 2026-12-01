// Checks bring-a-friend (codes, the new player's gift, the friend's gift after games, the limits) on a test branch.
//   DATABASE_URL=<test branch> node scripts/referrals-test.mjs
import { neon } from "@neondatabase/serverless";
import { ensureStarter, loadState, rewardMatch } from "../netlify/functions/_lib/economy.mjs";
import { cleanCode, enterCode, ensureCode, markSeen, normalizeReferrals, referralProgress, referralStatus } from "../netlify/functions/_lib/referrals.mjs";
import { normalizeRanks } from "../netlify/functions/_lib/ranks.mjs";
import { userWithProviders } from "../netlify/functions/_lib/accounts.mjs";

const sql = neon(process.env.DATABASE_URL);
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };
const err = async p => { try { await p; return null; } catch (e) { return e.publicCode || e.message; } };
const stamp = Date.now();
const users = [];
async function user(tag, ageDays = 0) {
  const [u] = await sql`
    insert into app_users (email, display_name, role, nickname, created_at)
    values (${`ref-${tag}-${stamp}@example.test`}, 'Real Name', 'user', ${`${tag}${stamp % 100000}`}, now() - make_interval(days => ${ageDays}))
    returning id
  `;
  users.push(u.id);
  await ensureStarter(sql, u.id);
  return u.id;
}
const apples = async id => (await loadState(sql, id)).apples;
let n = 0;
const play = (id, turns = 9) => rewardMatch(sql, id, { mode: "ai", result: "win", turns, matchKey: `ref-test-${stamp}-${n++}`, noReward: true });

const cfg = normalizeReferrals({ gamesNeeded: 2, maxRewarded: 1 });

try {
  // ---- rules
  check("defaults: 50 + 50 apples, 10 friends, 7 days, 3 games",
    (d => d.refereeApples === 50 && d.referrerApples === 50 && d.maxRewarded === 10 && d.newPlayerDays === 7 && d.gamesNeeded === 3)(normalizeReferrals(null)));
  check("codes: spaces, dashes and lower case are cleaned; look-alikes refused", cleanCode(" k7p-2qx ") === "K7P2QX" && cleanCode("K7P2Q0") === null && cleanCode("ABC") === null);
  check("leagues 1-2 are computer-only by default", (c => c.leagues[0].aiOnly && c.leagues[1].aiOnly && !c.leagues[2].aiOnly)(normalizeRanks(null)));
  check("computer-only is editable", normalizeRanks({ leagues: [{ league: 2, aiOnly: false }] }).leagues[1].aiOnly === false);

  // ---- codes
  const friend = await user("Friend");
  const code = await ensureCode(sql, friend);
  check("a 6-letter code, the same every time", /^[A-HJ-NP-Z2-9]{6}$/.test(code) && await ensureCode(sql, friend) === code);
  await referralStatus(sql, cfg, friend, "friend-phone-0001");

  // ---- entering a code
  const fresh = await user("Fresh");
  const before = await apples(fresh);
  check("a new player may enter a code", (await referralStatus(sql, cfg, fresh)).canEnter === true);
  check("an unknown code is refused", await err(enterCode(sql, cfg, fresh, "ZZZZZZ")) === "bad_code");
  check("my own code is refused", await err(enterCode(sql, cfg, friend, code)) === "own_code");
  check("from the friend's own phone: refused", await err(enterCode(sql, cfg, fresh, code, "friend-phone-0001")) === "same_device");
  const out = await enterCode(sql, cfg, fresh, code.toLowerCase(), "fresh-phone-0001");
  check("entered: 50 apples on the spot", out.apples === 50 && await apples(fresh) === before + 50);
  check("a second code is refused", await err(enterCode(sql, cfg, fresh, code)) === "already_used");
  const st = await referralStatus(sql, cfg, fresh);
  check("the new player sees where they came from, and may not enter again", !st.canEnter && st.enteredFrom?.name?.startsWith("Friend"));
  const old = await user("Old", 30);
  check("an old account is refused", await err(enterCode(sql, cfg, old, code, "old-phone-0001")) === "too_old");
  const twin = await user("Twin");
  check("a phone that already entered a code is refused", await err(enterCode(sql, cfg, twin, code, "fresh-phone-0001")) === "device_used");
  check("inviting back the one who invited me is refused", await err(enterCode(sql, cfg, friend, await ensureCode(sql, fresh))) === "too_old" ||
    await err(enterCode(sql, { ...cfg, newPlayerDays: 365 }, friend, await ensureCode(sql, fresh))) === "mutual");

  // ---- the friend's gift
  const friendBefore = await apples(friend);
  await play(fresh, 3);
  await referralProgress(sql, fresh, cfg);
  check("a too-short game does not count", await apples(friend) === friendBefore);
  await play(fresh);
  await referralProgress(sql, fresh, cfg);
  check("one game is not enough (2 needed)", await apples(friend) === friendBefore);
  await play(fresh);
  check("two games: the friend gets 50", await referralProgress(sql, fresh, cfg) && await apples(friend) === friendBefore + 50);
  check("paid once only", !(await referralProgress(sql, fresh, cfg)) && await apples(friend) === friendBefore + 50);
  const fs = await referralStatus(sql, cfg, friend);
  check("the friend's list: one paid, new", fs.rewarded === 1 && fs.invited.length === 1 && fs.invited[0].rewarded && fs.invited[0].fresh);
  await markSeen(sql, friend);
  check("seen: no longer new", !(await referralStatus(sql, cfg, friend)).invited[0].fresh);

  // ---- the limit
  const second = await user("Second");
  await enterCode(sql, cfg, second, code, "second-phone-0001");
  await play(second); await play(second);
  check("at the limit (1): the second friend still gets their gift, the inviter nothing more",
    !(await referralProgress(sql, second, cfg)) && await apples(friend) === friendBefore + 50 && await apples(second) > 0);

  // ---- a returning account skips the tutorial
  check("a player with finished games is 'played'", (await userWithProviders(sql, fresh)).played === true);
  check("a brand-new account is not", (await userWithProviders(sql, await user("Blank"))).played === false);
} finally {
  for (const id of users) await sql`delete from app_users where id = ${id}`;
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
