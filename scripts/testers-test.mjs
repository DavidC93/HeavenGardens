// Checks testers on a test branch: only a tester (or an admin) gets the drafts, a tester's deck may hold drafts
// without owning them, and nobody else is affected (the live catalog, other players' decks).
//   DATABASE_URL=<test branch> node scripts/testers-test.mjs
import { neon } from "@neondatabase/serverless";
import { createSession, SESSION_COOKIE } from "../netlify/functions/_lib/auth.mjs";
import { isTester, setTester } from "../netlify/functions/_lib/testers.mjs";
import { saveCard } from "../netlify/functions/_lib/cards.mjs";
import { ensureStarter, loadState, ECONOMY } from "../netlify/functions/_lib/economy.mjs";
import { userWithProviders } from "../netlify/functions/_lib/accounts.mjs";
import { handler as cards } from "../netlify/functions/cards.mjs";
import { handler as deck } from "../netlify/functions/deck.mjs";

const sql = neon(process.env.DATABASE_URL);
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };

const stamp = Date.now().toString(36);
const mk = async (name, role = "user") => (await sql`insert into app_users (email, display_name, role) values (${`${name}-${stamp}@example.test`}, ${name}, ${role}) returning id, role`)[0];
const call = async (fn, user, method, query = {}, body) => {
  const headers = {};
  if (user) {
    const { token } = await createSession(user.id);
    headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}`;
  }
  const res = await fn({ httpMethod: method, headers, queryStringParameters: query, body: body ? JSON.stringify(body) : undefined });
  return { status: res.statusCode, data: JSON.parse(res.body || "{}") };
};
const ids = data => [...(data.monsterCards || []), ...(data.spellCards || [])].map(c => c.id);

const draftId = `zt_${stamp}_d`;
const player = await mk("plain"), tester = await mk("tester"), admin = await mk("admin", "admin");
try {
  await saveCard(sql, { id: draftId, type: "monster", kind: "monster", name: "טיוטת בדיקה", cost: 3, rarity: "bronze", race: "x", war: "פיזי", attack: 3, defense: 2, hp: 5, speed: 50, abilities: ["act_strike1"] });

  // ---- who is a tester
  check("a new player is not a tester", (await isTester(sql, player)) === false);
  check("an admin always is", (await isTester(sql, admin)) === true);
  check("marked in the back office", (await setTester(sql, tester.id, true)) === true && (await isTester(sql, tester)) === true);
  check("the app is told", (await userWithProviders(sql, tester.id)).tester === true && (await userWithProviders(sql, player.id)).tester === false);

  // ---- the catalog
  const live = await call(cards, null, "GET");
  check("the live catalog has no drafts", live.status === 200 && !ids(live.data).includes(draftId));
  check("drafts need an account", (await call(cards, null, "GET", { drafts: "1" })).status === 401);
  check("a regular player cannot get drafts", (await call(cards, player, "GET", { drafts: "1" })).status === 403);
  const withDrafts = await call(cards, tester, "GET", { drafts: "1" });
  check("a tester gets the drafts, marked", withDrafts.status === 200 && withDrafts.data.monsterCards.find(c => c.id === draftId)?.draft === true);
  check("an admin too", (await call(cards, admin, "GET", { drafts: "1" })).status === 200);

  // ---- decks: a tester's deck may hold drafts it does not own
  await ensureStarter(sql, tester.id);
  await ensureStarter(sql, player.id);
  const starter = { ...ECONOMY.starter };
  const withDraft = { ...starter, [draftId]: 2 };
  const t1 = await call(deck, tester, "POST", {}, { action: "save", name: "Draft test", counts: withDraft });
  check("a tester saves a deck with a draft", t1.status === 200 && t1.data.decks.some(d => d.counts[draftId] === 2));
  check("the draft is not in the tester's collection", !((await loadState(sql, tester.id)).cards[draftId]));
  const p1 = await call(deck, player, "POST", {}, { action: "save", name: "Draft test", counts: withDraft });
  check("a regular player cannot use a draft", p1.status === 400 && p1.data.error === "unknown_card");
  const p2 = await call(deck, player, "POST", {}, { action: "save", name: "Plain", counts: starter });
  check("a regular player's deck is unchanged", p2.status === 200);

  // ---- unmarking
  check("unmarked", (await setTester(sql, tester.id, false)) === false);
  check("then no drafts", (await call(cards, tester, "GET", { drafts: "1" })).status === 403);
} finally {
  await sql`delete from user_deck_cards where card_id = ${draftId}`;
  await sql`delete from cards where id = ${draftId}`;
}
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
