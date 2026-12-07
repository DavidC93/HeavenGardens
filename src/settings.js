import { api } from "./api.js";
import { h, clear, icon, toast } from "./dom.js";
import { t } from "./i18n.js";

// The settings tab: a menu of categories, each opening its own page (#/settings/<key>). Coupons, the computer
// and leagues keep their own addresses (#/coupons, #/ai, #/ranks) and are reached from here too.
const CATEGORIES = [
  { key: "coupons", href: "#/coupons", icon: "ticket" },
  { key: "ai", href: "#/ai", icon: "sword" },
  { key: "ranks", href: "#/ranks", icon: "shield" },
  { key: "versions", icon: "refresh" },
  { key: "referrals", icon: "users" },
  { key: "daily", icon: "coin" },
  { key: "shopad", icon: "apple" },
];

export function renderSettings(root, sub) {
  const page = { versions: renderVersions, referrals: renderReferrals, daily: renderDaily, shopad: renderShopAdPage }[sub];
  if (!page) { renderSettingsMenu(root); return; }
  const box = h("section", { class: "panel" }, h("div", { class: "muted" }, t("loading")));
  clear(root).append(backToSettings(), box);
  page(box);
}

export function backToSettings() {
  return h("a", { class: "btn ghost back-settings", href: "#/settings" }, icon("back"), t("set.back"));
}

function renderSettingsMenu(root) {
  clear(root).append(
    h("h2", { class: "settings-title" }, t("settings")),
    h("div", { class: "settings-grid" }, ...CATEGORIES.map(c =>
      h("a", { class: "settings-tile", href: c.href || `#/settings/${c.key}` },
        h("span", { class: "settings-icon" }, icon(c.icon)),
        h("span", { class: "settings-text" },
          h("b", {}, t(`set.${c.key}`)),
          h("span", { class: "hint" }, t(`set.${c.key}Hint`)))))));
}

// App versions: the oldest Android build that may still play (older ones must update) and the build players are
// invited to update to. Build numbers are the versionCode shown in Play Console for each release.
async function renderVersions(box) {
  const res = await api.get("app-status");
  if (!res.ok) { clear(box).append(h("div", { class: "empty" }, t("networkError"))); return; }
  const v = res.data.versions?.android || { min: 0, recommended: 0 };
  const min = h("input", { class: "input", type: "number", min: "0", step: "1", dir: "ltr", value: String(v.min) });
  const recommended = h("input", { class: "input", type: "number", min: "0", step: "1", dir: "ltr", value: String(v.recommended) });
  const save = h("button", { type: "button", class: "btn primary", onclick: async () => {
    const minN = Math.max(0, Math.trunc(Number(min.value) || 0));
    const recN = Math.max(minN, Math.trunc(Number(recommended.value) || 0));
    if (minN > v.min && !confirm(t("minVersionConfirm", minN))) return;
    save.disabled = true;
    const out = await api.post("app-status", { versions: { android: { min: minN, recommended: recN } } });
    save.disabled = false;
    if (!out.ok) { toast(out.data.error || t("networkError"), "error"); return; }
    Object.assign(v, out.data.versions.android);
    min.value = String(v.min);
    recommended.value = String(v.recommended);
    toast(t("settingsSaved"));
  } }, icon("save"), t("save"));
  clear(box).append(
    h("h2", {}, t("versionsTitle")),
    h("p", { class: "hint" }, t("versionsHint")),
    h("label", { class: "field" }, h("span", { class: "field-label" }, t("minVersion")), min, h("span", { class: "hint" }, t("minVersionHint"))),
    h("label", { class: "field" }, h("span", { class: "field-label" }, t("recommendedVersion")), recommended, h("span", { class: "hint" }, t("recommendedVersionHint"))),
    h("div", { class: "toolbar" }, save));
}

async function renderShopAdPage(box) {
  const res = await api.get("daily?admin=1");
  renderShopAd(box, res.ok ? res.data.shopAd : null);
}

// The shop's daily ad: golden apples for one rewarded ad a day, at the top of the apples tab.
function renderShopAd(box, data) {
  if (!data) { clear(box).append(h("h2", {}, t("shopAdTitle")), h("div", { class: "empty" }, t("networkError"))); return; }
  const enabled = h("input", { type: "checkbox", checked: data.config.enabled });
  const apples = h("input", { class: "input", type: "number", min: "1", max: "1000", step: "1", dir: "ltr", value: String(data.config.apples) });
  const save = h("button", { type: "button", class: "btn primary", onclick: async () => {
    const n = Math.trunc(Number(apples.value));
    if (!Number.isFinite(n) || n < 1) { toast(t("ref.badNumber"), "error"); return; }
    save.disabled = true;
    const out = await api.post("daily", { action: "saveShopAd", config: { enabled: enabled.checked, apples: n } });
    save.disabled = false;
    if (!out.ok) { toast(out.data.error || t("networkError"), "error"); return; }
    apples.value = String(out.data.config.apples);
    enabled.checked = out.data.config.enabled;
    toast(t("settingsSaved"));
  } }, icon("save"), t("save"));
  clear(box).append(
    h("h2", {}, t("shopAdTitle")),
    h("p", { class: "hint" }, t("shopAdHint")),
    h("label", { class: "check" }, enabled, t("shopAdEnabled")),
    h("label", { class: "field" }, h("span", { class: "field-label" }, t("shopAdApples")), apples),
    h("div", { class: "toolbar" }, save),
    h("div", { class: "muted small" }, t("shopAdStats", data.stats?.today || 0)));
}

// The daily bonus: the gift of each day of the 7-day cycle (coins, golden apples, packs).
async function renderDaily(box) {
  const res = await api.get("daily?admin=1");
  if (!res.ok) { clear(box).append(h("h2", {}, t("dailyTitle")), h("div", { class: "empty" }, res.data?.error || t("networkError"))); return; }
  const PACKS = ["basic", "big", "premium"];
  const num = (v, max) => h("input", { class: "input", type: "number", min: "0", max: max || undefined, step: "1", dir: "ltr", value: String(v || 0) });
  const enabled = h("input", { type: "checkbox", checked: res.data.config.enabled });
  const days = res.data.config.days.map(d => ({ coins: num(d.coins), apples: num(d.apples), ...Object.fromEntries(PACKS.map(k => [k, num(d.packs?.[k], "10")])) }));
  const save = h("button", { type: "button", class: "btn primary", onclick: async () => {
    const config = { enabled: enabled.checked, days: days.map(f => ({ coins: +f.coins.value || 0, apples: +f.apples.value || 0, packs: Object.fromEntries(PACKS.map(k => [k, +f[k].value || 0])) })) };
    save.disabled = true;
    const out = await api.post("daily", { action: "saveConfig", config });
    save.disabled = false;
    if (!out.ok) { toast(out.data.error || t("networkError"), "error"); return; }
    toast(t("settingsSaved"));
  } }, icon("save"), t("save"));
  const st = res.data.stats || {};
  clear(box).append(
    h("h2", {}, t("dailyTitle")),
    h("p", { class: "hint" }, t("dailyHint")),
    h("label", { class: "check" }, enabled, t("dailyEnabled")),
    h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
      h("thead", {}, h("tr", {}, h("th", {}, t("dailyDay")), h("th", {}, t("ranksCoins")), h("th", {}, t("ranksApples")), ...PACKS.map(k => h("th", {}, t("pack." + k))))),
      h("tbody", {}, days.map((f, i) => h("tr", {}, h("td", {}, h("b", {}, String(i + 1))), h("td", {}, f.coins), h("td", {}, f.apples), ...PACKS.map(k => h("td", {}, f[k]))))))),
    h("div", { class: "toolbar" }, save),
    h("div", { class: "muted small" }, t("dailyStats", st.today || 0, st.active || 0, st.best_run || 0)));
}

// Bring a friend: the gifts and limits, and the latest friends who came with a code.
async function renderReferrals(box) {
  const res = await api.get("referral?admin=1");
  if (!res.ok) { clear(box).append(h("h2", {}, t("refTitle")), h("div", { class: "empty" }, res.data?.error || t("networkError"))); return; }
  const c = res.data.config;
  const num = (v, min = "0") => h("input", { class: "input", type: "number", min, step: "1", dir: "ltr", value: String(v) });
  const f = {
    enabled: h("input", { type: "checkbox", checked: c.enabled }),
    refereeApples: num(c.refereeApples), referrerApples: num(c.referrerApples),
    maxRewarded: num(c.maxRewarded), newPlayerDays: num(c.newPlayerDays, "1"), gamesNeeded: num(c.gamesNeeded)
  };
  const field = (key, input) => h("label", { class: "field" }, h("span", { class: "field-label" }, t("ref." + key)), input, h("span", { class: "hint" }, t("ref." + key + "Hint")));
  const save = h("button", { type: "button", class: "btn primary", onclick: async () => {
    const config = { enabled: f.enabled.checked };
    for (const k of ["refereeApples", "referrerApples", "maxRewarded", "newPlayerDays", "gamesNeeded"]) {
      if (f[k].value === "" || !Number.isFinite(Number(f[k].value))) { toast(t("ref.badNumber"), "error"); return; }
      config[k] = Math.trunc(Number(f[k].value));
    }
    save.disabled = true;
    const out = await api.post("referral", { action: "saveConfig", config });
    save.disabled = false;
    if (!out.ok) { toast(out.data.error || t("networkError"), "error"); return; }
    for (const k of Object.keys(f)) if (k !== "enabled") f[k].value = String(out.data.config[k]);
    f.enabled.checked = out.data.config.enabled;
    toast(t("settingsSaved"));
  } }, icon("save"), t("save"));
  const who = p => p.name || p.email || p.id.slice(0, 8);
  const when = d => d ? new Date(d).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) : "—";
  const rows = res.data.recent.map(r => h("tr", {},
    h("td", {}, when(r.at)), h("td", {}, who(r.referrer)), h("td", { dir: "ltr" }, r.code), h("td", {}, who(r.referee)),
    h("td", {}, r.rewardedAt ? when(r.rewardedAt) : t("ref.waiting"))));
  clear(box).append(
    h("h2", {}, t("refTitle")),
    h("p", { class: "hint" }, t("refHint")),
    h("label", { class: "check" }, f.enabled, t("ref.enabled")),
    field("refereeApples", f.refereeApples), field("referrerApples", f.referrerApples), field("maxRewarded", f.maxRewarded),
    field("newPlayerDays", f.newPlayerDays), field("gamesNeeded", f.gamesNeeded),
    h("div", { class: "toolbar" }, save),
    h("h3", {}, t("ref.recent", res.data.totals.total, res.data.totals.rewarded)),
    rows.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
      h("thead", {}, h("tr", {}, ...["ref.colAt", "ref.colReferrer", "ref.colCode", "ref.colReferee", "ref.colRewarded"].map(k => h("th", {}, t(k))))),
      h("tbody", {}, ...rows))) : h("div", { class: "empty" }, t("ref.none")));
}
