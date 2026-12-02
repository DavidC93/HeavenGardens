import { api } from "./api.js";
import { h, clear, icon, toast, fmt } from "./dom.js";
import { t } from "./i18n.js";

// Push notifications: whether they are set up, how many phones can receive them, a form to send one (to everyone or
// to one player, in Hebrew and English), the automatic ones (texts, on/off, the hour), and the latest sent.
export async function renderPush(root) {
  clear(root).append(h("div", { class: "muted" }, t("loading")));
  const res = await api.get("push?admin=1");
  if (!res.ok) { clear(root).append(h("div", { class: "empty" }, res.data?.error || t("networkError"))); return; }
  const { config, ready, counts, log } = res.data;

  const input = (v, attrs = {}) => h("input", { class: "input", value: v || "", ...attrs });
  const area = v => { const a = h("textarea", { class: "input", rows: "2" }); a.value = v || ""; return a; };
  const field = (label, el, hint) => h("label", { class: "field" }, h("span", { class: "field-label" }, label), el, hint ? h("span", { class: "hint" }, hint) : null);

  // ---- send now
  const targetAll = h("input", { type: "radio", name: "push-target", checked: true });
  const targetOne = h("input", { type: "radio", name: "push-target" });
  const playerId = input("", { dir: "ltr", placeholder: "HG-…" });
  const msg = { he: { title: input(""), body: area("") }, en: { title: input("", { dir: "ltr" }), body: area("") } };
  msg.en.body.setAttribute("dir", "ltr");
  const send = h("button", { type: "button", class: "btn primary", onclick: async () => {
    const body = { action: "send", target: targetAll.checked ? "all" : playerId.value.trim() };
    for (const l of ["he", "en"]) body[l] = { title: msg[l].title.value.trim(), body: msg[l].body.value.trim() };
    if (!body.he.title && !body.en.title) { toast(t("push.oneLangHint"), "error"); return; }
    if (body.target === "all" && !confirm(t("push.confirmAll"))) return;
    if (!body.target) { toast(t("push.playerId"), "error"); return; }
    send.disabled = true;
    const out = await api.post("push", body);
    send.disabled = false;
    if (!out.ok) { toast(out.data.error || t("networkError"), "error"); return; }
    toast(t("push.sent", out.data.sent, out.data.failed));
    renderPush(root);
  } }, icon("bell"), t("push.send"));

  // ---- automatic
  const auto = {};
  const autoBlock = (key, extra) => {
    const c = config[key];
    auto[key] = { enabled: h("input", { type: "checkbox", checked: c.enabled }), he: { title: input(c.he.title), body: area(c.he.body) },
      en: { title: input(c.en.title, { dir: "ltr" }), body: area(c.en.body) }, ...extra };
    auto[key].en.body.setAttribute("dir", "ltr");
    const a = auto[key];
    return h("div", { class: "push-auto" },
      h("h3", { class: "section" }, h("label", { class: "check" }, a.enabled, t("push." + key))),
      h("p", { class: "hint" }, t("push." + key + "Hint")),
      extra?.hour ? field(t("push.hour"), extra.hour) : null,
      extra?.daysBefore ? field(t("push.daysBefore"), extra.daysBefore) : null,
      h("div", { class: "push-langs" },
        h("div", {}, h("div", { class: "muted small" }, t("push.he")), field(t("push.msgTitle"), a.he.title), field(t("push.msgBody"), a.he.body)),
        h("div", {}, h("div", { class: "muted small" }, t("push.en")), field(t("push.msgTitle"), a.en.title), field(t("push.msgBody"), a.en.body))));
  };
  const num = (v, min, max) => h("input", { class: "input", type: "number", min, max, step: "1", dir: "ltr", value: String(v) });
  const blocks = [
    autoBlock("daily", { hour: num(config.daily.hour, "0", "23") }),
    autoBlock("referral"),
    autoBlock("season", { daysBefore: num(config.season.daysBefore, "1", "30") })
  ];
  const saveAuto = h("button", { type: "button", class: "btn primary", onclick: async () => {
    const out = {};
    for (const [k, a] of Object.entries(auto)) {
      out[k] = { enabled: a.enabled.checked, he: { title: a.he.title.value, body: a.he.body.value }, en: { title: a.en.title.value, body: a.en.body.value } };
      if (a.hour) out[k].hour = Number(a.hour.value);
      if (a.daysBefore) out[k].daysBefore = Number(a.daysBefore.value);
    }
    saveAuto.disabled = true;
    const r = await api.post("push", { action: "saveConfig", config: out });
    saveAuto.disabled = false;
    if (!r.ok) { toast(r.data.error || t("networkError"), "error"); return; }
    toast(t("settingsSaved"));
  } }, icon("save"), t("save"));

  // ---- the log
  const when = d => new Date(d).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });
  const rows = log.map(r => h("tr", {},
    h("td", {}, when(r.created_at)), h("td", {}, t("push.kind")[r.kind] || r.kind),
    h("td", { dir: "ltr" }, r.target === "all" ? t("push.all") : r.target.slice(0, 8) + "…"),
    h("td", {}, r.title_he || r.title_en || ""), h("td", {}, fmt(r.sent) + (r.failed ? ` / ✗${fmt(r.failed)}` : ""))));

  clear(root).append(
    h("section", { class: "panel" },
      h("h2", {}, t("push.title")),
      h("div", { class: ready ? "hint" : "empty" }, ready ? t("push.ready") : t("push.notReady")),
      h("div", { class: "muted small" }, t("push.counts", fmt(counts.tokens), fmt(counts.players), fmt(counts.he), fmt(counts.en)))),
    h("section", { class: "panel" },
      h("h3", { class: "section" }, t("push.sendTitle")),
      h("div", { class: "toolbar wrap" },
        h("label", { class: "check" }, targetAll, t("push.targetAll")),
        h("label", { class: "check" }, targetOne, t("push.targetOne")),
        playerId),
      h("div", { class: "push-langs" },
        h("div", {}, h("div", { class: "muted small" }, t("push.he")), field(t("push.msgTitle"), msg.he.title), field(t("push.msgBody"), msg.he.body)),
        h("div", {}, h("div", { class: "muted small" }, t("push.en")), field(t("push.msgTitle"), msg.en.title), field(t("push.msgBody"), msg.en.body))),
      h("p", { class: "hint" }, t("push.oneLangHint")),
      h("div", { class: "toolbar" }, send)),
    h("section", { class: "panel" },
      h("h3", { class: "section" }, t("push.autoTitle")),
      h("p", { class: "hint" }, t("push.autoHint")),
      ...blocks,
      h("div", { class: "toolbar" }, saveAuto)),
    h("section", { class: "panel" },
      h("h3", { class: "section" }, t("push.logTitle")),
      rows.length ? h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
        h("thead", {}, h("tr", {}, ...["colWhen", "colKind", "colTarget", "colTitle", "colSent"].map(k => h("th", {}, t("push." + k))))),
        h("tbody", {}, ...rows))) : h("div", { class: "empty" }, t("push.none"))));
}
