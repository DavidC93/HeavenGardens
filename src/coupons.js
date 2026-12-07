import { api } from "./api.js";
import { h, clear, icon, toast, fmt } from "./dom.js";
import { t } from "./i18n.js";
import { allCards, liveCards } from "./cards.js";

// Coupons: make a code (chosen or random, or a batch of random one-use codes) that gives coins, golden apples,
// packs and single cards; the list shows how many used each one, who, and lets an admin turn one off.
const PACKS = ["basic", "big", "premium"];
const when = d => d ? new Date(d).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Jerusalem" }) : "—";

export function giftText(r) {
  if (!r) return "—";
  const byId = Object.fromEntries(allCards().map(c => [c.id, c]));
  const bits = [];
  if (r.coins) bits.push(`${fmt(r.coins)} ${t("coins")}`);
  if (r.apples) bits.push(`${fmt(r.apples)} ${t("apples")}`);
  for (const p of PACKS) if (r.packs?.[p]) bits.push(`${r.packs[p]} × ${t("pack." + p)}`);
  for (const [id, n] of Object.entries(r.cards || {})) bits.push(`${n} × ${byId[id]?.name || id}`);
  return bits.join(" · ") || "—";
}

export async function renderCoupons(root) {
  clear(root).append(h("div", { class: "muted" }, t("loading")));
  const res = await api.get("admin-coupons");
  if (!res.ok) { clear(root).append(h("div", { class: "empty" }, res.data?.error || t("networkError"))); return; }
  clear(root).append(createPanel(() => renderCoupons(root)), listPanel(res.data, () => renderCoupons(root)));
}

// ------------------------------------------------------------------ create

function createPanel(refresh) {
  const num = (min = "0", max) => h("input", { class: "input num", type: "number", inputmode: "numeric", min, max: max || undefined, step: "1", dir: "ltr", value: "", placeholder: "0" });
  const kindName = "coupon-kind-" + Math.random().toString(36).slice(2);
  const radio = (value, checked) => h("input", { type: "radio", name: kindName, value, checked, onchange: sync });
  const kinds = { custom: radio("custom", true), random: radio("random"), batch: radio("batch") };
  const code = h("input", { class: "input", dir: "ltr", maxlength: "32", placeholder: "ilovehg2027", autocomplete: "off", spellcheck: "false" });
  const count = num("2", "1000");
  count.value = "50";
  const coins = num(), apples = num();
  const packs = Object.fromEntries(PACKS.map(p => [p, num("0", "10")]));
  const cardRows = h("div", { class: "grant-cards" });
  const cards = liveCards().slice().sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  const maxUses = num("1");
  maxUses.placeholder = t("coupon.unlimited");
  const expires = h("input", { class: "input", type: "datetime-local", dir: "ltr" });
  const player = h("input", { class: "input", dir: "ltr", placeholder: t("coupon.playerPlaceholder"), autocomplete: "off" });
  const note = h("input", { class: "input", maxlength: "200", placeholder: t("note") });
  const codeField = h("label", { class: "field" }, h("span", { class: "field-label" }, t("coupon.code")), code, h("span", { class: "hint" }, t("coupon.codeHint")));
  const countField = h("label", { class: "field" }, h("span", { class: "field-label" }, t("coupon.count")), count, h("span", { class: "hint" }, t("coupon.countHint")));
  const maxField = h("label", { class: "field" }, h("span", { class: "field-label" }, t("coupon.maxUses")), maxUses, h("span", { class: "hint" }, t("coupon.maxUsesHint")));
  const result = h("div");

  function sync() {
    codeField.style.display = kinds.custom.checked ? "" : "none";
    countField.style.display = kinds.batch.checked ? "" : "none";
    maxField.style.display = kinds.batch.checked ? "none" : "";
  }

  function addCardRow() {
    const select = h("select", { class: "input grow" }, h("option", { value: "" }, t("pickCard")),
      cards.map(c => h("option", { value: c.id }, `${c.name || c.id} (${c.id})`)));
    const qty = h("input", { class: "input num", type: "number", inputmode: "numeric", min: "1", max: "20", value: "1" });
    const row = h("div", { class: "grant-card-row" }, select, qty, h("span", { class: "muted small" }, t("copies")),
      h("button", { type: "button", class: "btn ghost sq", onclick: () => row.remove(), "aria-label": "remove" }, icon("close")));
    cardRows.append(row);
  }

  const go = h("button", { type: "button", class: "btn primary" }, icon("plus"), t("coupon.create"));
  go.addEventListener("click", async () => {
    const n = el => Math.trunc(Number(el.value) || 0);
    const rewards = { coins: n(coins), apples: n(apples), packs: {}, cards: {} };
    for (const p of PACKS) if (n(packs[p]) > 0) rewards.packs[p] = n(packs[p]);
    for (const row of cardRows.children) {
      const [sel, qty] = row.querySelectorAll("select, input");
      if (sel.value && n(qty) > 0) rewards.cards[sel.value] = (rewards.cards[sel.value] || 0) + n(qty);
    }
    if (!rewards.coins && !rewards.apples && !Object.keys(rewards.packs).length && !Object.keys(rewards.cards).length) { toast(t("coupon.err.empty_rewards"), "error"); return; }
    const body = { action: "create", rewards, note: note.value, player: player.value.trim() || undefined };
    if (kinds.custom.checked) {
      body.code = code.value.trim();
      if (!/^[a-zA-Z0-9_-]{3,32}$/.test(body.code)) { toast(t("coupon.err.bad_code"), "error"); return; }
    }
    if (kinds.batch.checked) {
      body.count = n(count);
      if (body.count < 2 || body.count > 1000) { toast(t("coupon.err.bad_count"), "error"); return; }
    } else if (maxUses.value !== "") body.maxUses = n(maxUses);
    if (expires.value) body.expiresAt = new Date(expires.value).toISOString();
    const what = kinds.batch.checked ? t("coupon.confirmBatch", body.count) : kinds.custom.checked ? body.code.toLowerCase() : t("coupon.randomCode");
    if (!confirm(t("coupon.confirm", what, giftText(rewards)))) return;
    go.disabled = true;
    const out = await api.post("admin-coupons", body);
    go.disabled = false;
    if (!out.ok) { toast(t("coupon.err." + out.data.error) === "coupon.err." + out.data.error ? (out.data.message || out.data.error || t("networkError")) : t("coupon.err." + out.data.error), "error"); return; }
    toast(t("coupon.created"));
    clear(result).append(codesBox(out.data.codes, t("coupon.newCodes")));
    // the list below shows it too
    setTimeout(refresh, 50);
    navigator.clipboard?.writeText(out.data.codes.join("\n")).catch(() => {});
  });

  sync();
  return h("section", { class: "panel" },
    h("h2", {}, t("coupon.title")),
    h("p", { class: "hint" }, t("coupon.hint")),
    h("div", { class: "toolbar wrap" },
      h("label", { class: "check" }, kinds.custom, t("coupon.kindCustom")),
      h("label", { class: "check" }, kinds.random, t("coupon.kindRandom")),
      h("label", { class: "check" }, kinds.batch, t("coupon.kindBatch"))),
    codeField, countField,
    h("h3", { class: "section" }, t("coupon.gift")),
    h("div", { class: "row2" },
      h("label", { class: "field" }, h("span", { class: "field-label" }, t("coins")), coins),
      h("label", { class: "field" }, h("span", { class: "field-label" }, t("apples")), apples)),
    h("div", { class: "row2" }, PACKS.map(p => h("label", { class: "field" }, h("span", { class: "field-label" }, t("pack." + p)), packs[p]))),
    h("div", { class: "field-label" }, t("coupon.cards")),
    cardRows,
    h("button", { type: "button", class: "btn ghost", onclick: addCardRow }, icon("plus"), t("addCardRow")),
    h("div", { class: "hint" }, t("coupon.cardsHint")),
    h("h3", { class: "section" }, t("coupon.limits")),
    maxField,
    h("label", { class: "field" }, h("span", { class: "field-label" }, t("coupon.expires")), expires, h("span", { class: "hint" }, t("coupon.expiresHint"))),
    h("label", { class: "field" }, h("span", { class: "field-label" }, t("coupon.player")), player, h("span", { class: "hint" }, t("coupon.playerHint"))),
    note,
    h("div", { class: "actions" }, go),
    result);
}

/** Codes to copy or download. */
function codesBox(codes, title) {
  const text = codes.join("\n");
  const download = () => {
    const blob = new Blob(["code\n" + text + "\n"], { type: "text/csv" });
    const a = h("a", { href: URL.createObjectURL(blob), download: `coupons-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
  };
  return h("div", { class: "panel inner" },
    h("h3", { class: "section" }, title, " ", h("span", { class: "muted small" }, `(${codes.length})`)),
    h("textarea", { class: "input codes", dir: "ltr", readonly: true, rows: String(Math.min(10, Math.max(2, codes.length))) }, text),
    h("div", { class: "toolbar" },
      h("button", { type: "button", class: "btn ghost", onclick: () => { navigator.clipboard?.writeText(text); toast(t("copied")); } }, icon("copy"), t("coupon.copyAll")),
      codes.length > 1 ? h("button", { type: "button", class: "btn ghost", onclick: download }, icon("save"), t("coupon.download")) : null));
}

// ------------------------------------------------------------------ list

function listPanel(data, refresh) {
  const { coupons, batches, totals } = data;
  const toggle = (target, active) => h("button", { type: "button", class: `btn ${active ? "ghost" : "primary"} small`, onclick: async e => {
    e.target.disabled = true;
    const out = await api.post("admin-coupons", { action: "setActive", ...target, active: !active });
    if (!out.ok) { e.target.disabled = false; toast(out.data.error || t("networkError"), "error"); return; }
    refresh();
  } }, active ? t("coupon.turnOff") : t("coupon.turnOn"));
  const del = target => h("button", { type: "button", class: "btn ghost small", onclick: async e => {
    if (!confirm(t("coupon.deleteConfirm"))) return;
    e.target.disabled = true;
    const out = await api.post("admin-coupons", { action: "delete", ...target });
    if (!out.ok) { e.target.disabled = false; toast(t("coupon.err." + out.data.error) === "coupon.err." + out.data.error ? t("networkError") : t("coupon.err." + out.data.error), "error"); return; }
    toast(t("coupon.deleted"));
    refresh();
  } }, t("coupon.delete"));
  const status = c => {
    if (!c.active) return h("span", { class: "badge lose" }, t("coupon.off"));
    if (c.expires_at && new Date(c.expires_at) <= new Date()) return h("span", { class: "badge lose" }, t("coupon.expired"));
    if (c.max_uses != null && c.uses >= c.max_uses) return h("span", { class: "badge test" }, t("coupon.usedUp"));
    return h("span", { class: "badge paid" }, t("coupon.on"));
  };
  const usedBox = h("div");
  const showUsed = async (target, title) => {
    clear(usedBox).append(h("div", { class: "muted" }, t("loading")));
    const q = target.batchId ? `batch=${encodeURIComponent(target.batchId)}` : `id=${target.id}`;
    const out = await api.get(`admin-coupons?${q}`);
    if (!out.ok) { clear(usedBox).append(h("div", { class: "empty" }, t("networkError"))); return; }
    const rows = out.data.redemptions;
    const who = r => r.user_id ? h("a", { href: `#/players/${encodeURIComponent(r.user_id)}` }, r.nickname || r.display_name || r.email || r.user_id.slice(0, 8)) : "—";
    clear(usedBox).append(h("div", { class: "panel inner" },
      h("h3", { class: "section" }, title),
      target.batchId ? codesBox(rows.map(r => r.code), t("coupon.batchCodes")) : null,
      !rows.some(r => r.user_id) ? h("div", { class: "muted" }, t("coupon.nobodyYet")) :
        h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, target.batchId ? h("th", {}, t("coupon.code")) : null, h("th", {}, t("coupon.colPlayer")), h("th", {}, t("coupon.colWhen")))),
          h("tbody", {}, rows.filter(r => r.user_id).map(r => h("tr", {},
            target.batchId ? h("td", { dir: "ltr" }, r.code) : null, h("td", {}, who(r)), h("td", { dir: "ltr" }, when(r.redeemed_at)))))))));
    usedBox.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const singleRows = coupons.map(c => h("tr", {},
    h("td", { dir: "ltr" }, h("button", { type: "button", class: "btn ghost small", title: t("copied"), onclick: () => { navigator.clipboard?.writeText(c.code); toast(t("copied")); } }, icon("copy", 14), " ", h("b", {}, c.code))),
    h("td", {}, giftText(c.rewards), c.note ? h("div", { class: "muted small" }, c.note) : null),
    h("td", { class: "nowrap" }, h("a", { href: "javascript:void 0", onclick: () => showUsed({ id: c.id }, t("coupon.usedBy", c.code)) }, `${fmt(c.uses)} / ${c.max_uses == null ? "∞" : fmt(c.max_uses)}`)),
    h("td", { dir: "ltr", class: "nowrap" }, when(c.expires_at)),
    h("td", {}, c.user_id ? h("a", { href: `#/players/${encodeURIComponent(c.user_id)}`, dir: "ltr" }, c.player_email || c.player_name || c.user_id.slice(0, 8)) : t("coupon.everyone")),
    h("td", {}, status(c)),
    h("td", { class: "nowrap" }, toggle({ id: c.id }, c.active), c.uses === 0 ? del({ id: c.id }) : null)));

  const batchRows = batches.map(b => h("tr", {},
    h("td", {}, b.note || h("span", { class: "muted" }, t("coupon.batch")), h("div", { class: "muted small", dir: "ltr" }, when(b.created_at))),
    h("td", {}, giftText(b.rewards)),
    h("td", { class: "nowrap" }, h("a", { href: "javascript:void 0", onclick: () => showUsed({ batchId: b.batch_id }, t("coupon.batchUsed", b.note || t("coupon.batch"))) }, `${fmt(b.used)} / ${fmt(b.codes)}`)),
    h("td", { dir: "ltr", class: "nowrap" }, when(b.expires_at)),
    h("td", {}, b.active ? h("span", { class: "badge paid" }, t("coupon.on")) : h("span", { class: "badge lose" }, t("coupon.off"))),
    h("td", { class: "nowrap" }, toggle({ batchId: b.batch_id }, b.active), b.used === 0 ? del({ batchId: b.batch_id }) : null)));

  return h("section", { class: "panel" },
    h("h2", {}, t("coupon.listTitle")),
    h("div", { class: "muted small" }, t("coupon.totals", totals?.redemptions || 0, totals?.players || 0)),
    h("h3", { class: "section" }, t("coupon.singles")),
    singleRows.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
      h("thead", {}, h("tr", {}, ...["code", "colGift", "colUses", "colExpires", "colFor", "colStatus", "colActions"].map(k => h("th", {}, t("coupon." + k))))),
      h("tbody", {}, singleRows))) : h("div", { class: "empty" }, t("coupon.none")),
    h("h3", { class: "section" }, t("coupon.batches")),
    batchRows.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
      h("thead", {}, h("tr", {}, ...["colBatch", "colGift", "colBatchUses", "colExpires", "colStatus", "colActions"].map(k => h("th", {}, t("coupon." + k))))),
      h("tbody", {}, batchRows))) : h("div", { class: "empty" }, t("coupon.noBatches")),
    usedBox);
}
