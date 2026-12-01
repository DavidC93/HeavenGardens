import { api } from "./api.js";
import { h, clear, icon, toast } from "./dom.js";
import { t } from "./i18n.js";

// App versions: the oldest Android build that may still play (older ones must update) and the build players are
// invited to update to. Build numbers are the versionCode shown in Play Console for each release.
export async function renderSettings(root) {
  clear(root).append(h("div", { class: "muted" }, t("loading")));
  const res = await api.get("app-status");
  if (!res.ok) { clear(root).append(h("div", { class: "empty" }, t("networkError"))); return; }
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
  clear(root).append(
    h("section", { class: "panel" },
      h("h2", {}, t("versionsTitle")),
      h("p", { class: "hint" }, t("versionsHint")),
      h("label", { class: "field" }, h("span", { class: "field-label" }, t("minVersion")), min, h("span", { class: "hint" }, t("minVersionHint"))),
      h("label", { class: "field" }, h("span", { class: "field-label" }, t("recommendedVersion")), recommended, h("span", { class: "hint" }, t("recommendedVersionHint"))),
      h("div", { class: "toolbar" }, save)));
  const referrals = h("section", { class: "panel" }, h("div", { class: "muted" }, t("loading")));
  root.append(referrals);
  renderReferrals(referrals);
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
