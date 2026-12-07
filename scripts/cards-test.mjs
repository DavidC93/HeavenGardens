// Checks draft cards and series on a test branch: a new card is a draft that only the back office sees, saving
// never changes the status, activation is one way, and drafts stay out of packs, coupons, decks and the computer.
//   DATABASE_URL=<test branch> node scripts/cards-test.mjs
import { neon } from "@neondatabase/serverless";
import { activateCards, listCards, saveCard } from "../netlify/functions/_lib/cards.mjs";
import { loadCatalog } from "../netlify/functions/_lib/economy.mjs";
import { normalizeRewards } from "../netlify/functions/_lib/coupons.mjs";

const sql = neon(process.env.DATABASE_URL);
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };
const err = async p => { try { await p; return null; } catch (e) { return e.publicCode || e.message; } };
const flat = data => [...data.monsterCards, ...data.spellCards];
const row = async id => (await sql`select active, version, payload from cards where id = ${id}`)[0];

const stamp = Date.now().toString(36);
const a = `zt_${stamp}_a`, b = `zt_${stamp}_b`, solo = `zt_${stamp}_c`;
const monster = (id, extra = {}) => ({ id, type: "monster", kind: "monster", name: "בדיקה " + id, cost: 3, rarity: "bronze", race: "x", war: "fire", attack: 3, defense: 2, hp: 5, speed: 50, abilities: [], ...extra });
const liveBefore = flat(await listCards(sql)).length;

try {
  // ---- a new card is a draft
  check("new card saved", (await saveCard(sql, monster(a, { series: "  סדרת בדיקה  ", draft: false }))).ok === true);
  let r = await row(a);
  check("new card is a draft", r.active === false);
  check("series stored trimmed", r.payload.series === "סדרת בדיקה");
  check("draft flag not stored in the card data", !("draft" in r.payload));
  check("the game does not see the draft", !flat(await listCards(sql)).some(c => c.id === a));
  check("live catalog size unchanged", flat(await listCards(sql)).length === liveBefore);
  const all = flat(await listCards(sql, { drafts: true }));
  check("the back office sees the draft, marked", all.find(c => c.id === a)?.draft === true);
  check("live cards are marked not draft", all.filter(c => c.id !== a).every(c => c.draft === false || c.id.startsWith("zt_")));
  check("packs, coupons and the computer ignore drafts", !(await loadCatalog(sql)).some(c => c.id === a));
  check("a coupon cannot give a draft", await err((async () => normalizeRewards({ cards: { [a]: 1 } }, new Set((await loadCatalog(sql)).map(c => c.id))))()) === "unknown_card");

  // ---- saving keeps the status
  check("draft edited", (await saveCard(sql, monster(a, { cost: 4, series: "סדרת בדיקה", version: r.version }))).ok === true);
  r = await row(a);
  check("still a draft after editing", r.active === false && r.version === 2);
  check("stale version refused", (await saveCard(sql, monster(a, { version: 1 }))).conflict === 2);
  check("a series can be removed", (await saveCard(sql, monster(a, { series: "  ", version: 2 }))).ok === true && !("series" in (await row(a)).payload));
  await saveCard(sql, monster(a, { series: "סדרת בדיקה" }));
  await saveCard(sql, monster(b, { series: "סדרת בדיקה" }));
  await saveCard(sql, monster(solo));

  // ---- activation: a whole series, final
  check("activating nothing refused", await err(activateCards(sql, [])) === "no_cards");
  const done = await activateCards(sql, [a, b, a, "nope_404"]);
  check("series activated (duplicates and unknown ids ignored)", JSON.stringify(done) === JSON.stringify([a, b].sort()));
  const live = flat(await listCards(sql)).map(c => c.id);
  check("the game now sees the series", live.includes(a) && live.includes(b));
  check("other drafts stay drafts", !live.includes(solo) && (await row(solo)).active === false);
  check("packs now include the series", (await loadCatalog(sql)).some(c => c.id === a));
  check("activating again changes nothing", (await activateCards(sql, [a])).length === 0);
  const vBefore = (await row(a)).version;
  check("saving a live card keeps it live", (await saveCard(sql, monster(a, { draft: true, series: "סדרת בדיקה" }))).ok === true && (await row(a)).active === true);
  check("the save bumped the version once", (await row(a)).version === vBefore + 1);
} finally {
  // the test's own cards only (nobody owns them on the test branch)
  await sql`delete from cards where id = any(${[a, b, solo]})`;
}
check("test cards removed", (await sql`select count(*)::int as n from cards where id like ${"zt_" + stamp + "%"}`)[0].n === 0);
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
