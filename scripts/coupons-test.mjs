// Checks coupons (create, redeem once per player, limits, end dates, one player only, batches, single cards) and the
// "do you like the game?" answers on a test branch.
//   DATABASE_URL=<test branch> node scripts/coupons-test.mjs
import { neon } from "@neondatabase/serverless";
import { ECONOMY, ensureStarter, grantBundle, loadCatalog, loadState } from "../netlify/functions/_lib/economy.mjs";
import { couponRedemptions, createCoupons, deleteCoupon, listCoupons, normalizeCode, normalizeRewards, redeemCoupon, setCouponActive } from "../netlify/functions/_lib/coupons.mjs";
import { adminRatings, ratingStatus, recordRating } from "../netlify/functions/_lib/rating.mjs";

const sql = neon(process.env.DATABASE_URL);
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };
const err = async p => { try { await p; return null; } catch (e) { return e.publicCode || e.message; } };

const catalog = await loadCatalog(sql);
const ids = new Set(catalog.map(c => c.id));
const plain = catalog.find(c => !c.god);
const god = catalog.find(c => c.god);

// ---- pure rules
check("codes ignore case and spaces", normalizeCode("  ILove HG2027 ") === "ilovehg2027");
check("rewards cleaned", JSON.stringify(normalizeRewards({ coins: "500", apples: -3, packs: { basic: 2, nope: 1 }, cards: { [plain.id]: 2 } }, ids)) === JSON.stringify({ coins: 500, packs: { basic: 2 }, cards: { [plain.id]: 2 } }));
check("empty rewards refused", await err((async () => normalizeRewards({ coins: 0 }, ids))()) === "empty_rewards");
check("unknown card refused", await err((async () => normalizeRewards({ cards: { zz_999: 1 } }, ids))()) === "unknown_card");

const stamp = Date.now();
const mk = async name => (await sql`insert into app_users (email, display_name, role) values (${`${name}-${stamp}@example.test`}, ${name}, 'user') returning id, email`)[0];
const a = await mk("cpa"), b = await mk("cpb"), c = await mk("cpc");
const admin = await mk("cpadmin");
const made = [];
try {
  for (const u of [a, b, c]) await ensureStarter(sql, u.id);

  // ---- a chosen code, for everyone
  const code = `ilovehg${stamp}`.slice(0, 32);
  const r1 = await createCoupons(sql, admin.id, { code: code.toUpperCase(), rewards: { coins: 700, apples: 9 } });
  made.push(r1);
  check("chosen code stored in lower case", r1.codes[0] === code);
  check("the same code again: taken", await err(createCoupons(sql, admin.id, { code, rewards: { coins: 1 } })) === "code_taken");
  const before = await loadState(sql, a.id);
  const p1 = await redeemCoupon(sql, a.id, code.toUpperCase());
  const after = await loadState(sql, a.id);
  check("redeem (any case): +700 coins +9 apples", p1.paid.coins === 700 && after.coins === before.coins + 700 && after.apples === before.apples + 9);
  check("the same player again: already used", await err(redeemCoupon(sql, a.id, code)) === "already_redeemed");
  check("another player: works", (await redeemCoupon(sql, b.id, code)).paid.coins === 700);
  check("unknown code", await err(redeemCoupon(sql, a.id, "nosuchcode123")) === "unknown_coupon");

  // ---- a total limit
  const r2 = await createCoupons(sql, admin.id, { rewards: { apples: 1 }, maxUses: 1 });
  made.push(r2);
  check("random code: 10 letters", /^[a-z2-9]{10}$/.test(r2.codes[0]));
  await redeemCoupon(sql, a.id, r2.codes[0]);
  check("limit reached: used up", await err(redeemCoupon(sql, b.id, r2.codes[0])) === "coupon_used_up");

  // ---- limit exact under a rush of different players
  const r3 = await createCoupons(sql, admin.id, { rewards: { coins: 5 }, maxUses: 2 });
  made.push(r3);
  const rush = await Promise.all([a, b, c].map(u => redeemCoupon(sql, u.id, r3.codes[0]).then(() => 1, () => 0)));
  const [row3] = await sql`select uses from coupons where code = ${r3.codes[0]}`;
  check("three at once, limit 2: exactly 2", rush.reduce((s, x) => s + x, 0) === 2 && row3.uses === 2);

  // ---- the same player twice at once pays once
  const r4 = await createCoupons(sql, admin.id, { rewards: { coins: 11 } });
  made.push(r4);
  const twice = await Promise.all([1, 2].map(() => redeemCoupon(sql, c.id, r4.codes[0]).then(() => 1, () => 0)));
  const [row4] = await sql`select uses from coupons where code = ${r4.codes[0]}`;
  check("double tap: paid once, counted once", twice.reduce((s, x) => s + x, 0) === 1 && row4.uses === 1);

  // ---- end date, off, one player only
  check("end date in the past refused", await err(createCoupons(sql, admin.id, { rewards: { coins: 1 }, expiresAt: "2020-01-01" })) === "date_in_past");
  const r5 = await createCoupons(sql, admin.id, { rewards: { coins: 1 }, expiresAt: new Date(Date.now() + 86400000).toISOString() });
  made.push(r5);
  await sql`update coupons set expires_at = now() - interval '1 minute' where code = ${r5.codes[0]}`;
  check("expired", await err(redeemCoupon(sql, a.id, r5.codes[0])) === "coupon_expired");
  const r6 = await createCoupons(sql, admin.id, { rewards: { coins: 1 } });
  made.push(r6);
  const [c6] = await sql`select id from coupons where code = ${r6.codes[0]}`;
  await setCouponActive(sql, { id: c6.id, active: false });
  check("turned off", await err(redeemCoupon(sql, a.id, r6.codes[0])) === "coupon_inactive");
  await setCouponActive(sql, { id: c6.id, active: true });
  check("turned on again: works", (await redeemCoupon(sql, a.id, r6.codes[0])).paid.coins === 1);
  const hgCode = "HG-" + b.id.replace(/-/g, "").slice(0, 10).toUpperCase();
  const r7 = await createCoupons(sql, admin.id, { rewards: { coins: 3 }, player: hgCode });
  made.push(r7);
  check("one player only: another player sees an unknown code", await err(redeemCoupon(sql, a.id, r7.codes[0])) === "unknown_coupon");
  check("one player only: that player gets it", (await redeemCoupon(sql, b.id, r7.codes[0])).paid.coins === 3);
  check("player not found", await err(createCoupons(sql, admin.id, { rewards: { coins: 1 }, player: "nobody@nowhere.test" })) === "player_not_found");

  // ---- single cards and packs
  const r8 = await createCoupons(sql, admin.id, { rewards: { cards: { [plain.id]: 6, ...(god ? { [god.id]: 2 } : {}) }, packs: { basic: 1 } } });
  made.push(r8);
  const s8 = await loadState(sql, c.id);
  const p8 = await redeemCoupon(sql, c.id, r8.codes[0]);
  const t8 = await loadState(sql, c.id);
  const gotPlain = p8.paid.cards.filter(x => x.cardId === plain.id);
  check("cards: 6 copies given, beyond 4 as shards", gotPlain.length === 6 && (t8.cards[plain.id]?.count || 0) <= ECONOMY.maxCopies
    && gotPlain.filter(x => x.shards > 0).length === 6 - (ECONOMY.maxCopies - (s8.cards[plain.id]?.count || 0)));
  if (god) check("a god: one copy at most", (t8.cards[god.id]?.count || 0) <= 1);
  check("a pack is opened too", p8.paid.packs.length === 1 && p8.paid.packs[0].cards.length > 0);
  check("old gifts without cards are unchanged", !("cards" in (await grantBundle(sql, c.id, "cp-test-" + stamp, { coins: 1 }, "test"))));

  // ---- a batch of one-use codes
  check("a batch cannot have a chosen code", await err(createCoupons(sql, admin.id, { code: "abcde", count: 3, rewards: { coins: 1 } })) === "batch_is_random");
  const r9 = await createCoupons(sql, admin.id, { count: 25, rewards: { apples: 2 }, note: "test batch" });
  made.push(r9);
  check("batch: 25 different codes", r9.codes.length === 25 && new Set(r9.codes).size === 25 && !!r9.batchId);
  await redeemCoupon(sql, a.id, r9.codes[0]);
  check("batch code: one use only", await err(redeemCoupon(sql, b.id, r9.codes[0])) === "coupon_used_up");
  check("batch: another code still works", (await redeemCoupon(sql, b.id, r9.codes[1])).paid.apples === 2);
  const list = await listCoupons(sql);
  const bl = list.batches.find(x => x.batch_id === r9.batchId);
  check("list: the batch on one line (25 codes, 2 used)", bl && bl.codes === 25 && bl.used === 2);
  check("batch redemptions list every code", (await couponRedemptions(sql, { batchId: r9.batchId })).length === 25);
  check("a used coupon cannot be deleted", await err(deleteCoupon(sql, { batchId: r9.batchId })) === "coupon_used");
  const r10 = await createCoupons(sql, admin.id, { rewards: { coins: 1 } });
  const [c10] = await sql`select id from coupons where code = ${r10.codes[0]}`;
  check("an unused coupon can be deleted", (await deleteCoupon(sql, { id: c10.id })).deleted === 1);

  // ---- "do you like the game?"
  check("not asked yet", !(await ratingStatus(sql, a.id)).asked);
  await recordRating(sql, a.id, { action: "shown", appVersion: "1.001.002" });
  check("shown: asked", (await ratingStatus(sql, a.id)).asked);
  await recordRating(sql, a.id, { action: "answer", liked: true });
  await recordRating(sql, a.id, { action: "answer", rate: true });
  await recordRating(sql, b.id, { action: "answer", liked: false, feedback: true });
  const [ra] = await sql`select liked, will_rate, feedback from rating_prompts where user_id = ${a.id}`;
  const [rb] = await sql`select liked, will_rate, feedback from rating_prompts where user_id = ${b.id}`;
  check("answers kept step by step", ra.liked === true && ra.will_rate === true && !ra.feedback && rb.liked === false && rb.will_rate === null && rb.feedback);
  check("an empty answer refused", await err(recordRating(sql, c.id, { action: "answer" })) === "nothing_to_record");
  const adm = await adminRatings(sql);
  check("back office: totals and the list", adm.totals.asked >= 2 && adm.recent.some(r => r.user_id === a.id));
} finally {
  for (const r of made) await sql`delete from coupons where code in (select jsonb_array_elements_text(${JSON.stringify(r.codes)}::jsonb))`;
  await sql`delete from app_users where id in (${a.id}, ${b.id}, ${c.id}, ${admin.id})`;
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
