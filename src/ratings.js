import { api } from "./api.js";
import { h, clear, fmt } from "./dom.js";
import { t } from "./i18n.js";

// "Do you like the game?" — asked once per player after their first real win. Yes: asked to rate (yes opens the
// game's Google Play page). No: offered the message-to-support form. Google never tells us whether a rating was left.
const when = d => d ? new Date(d).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Jerusalem" }) : "—";

export const yesNo = (v, yes, no) => v === true ? h("span", { class: "badge paid" }, yes) : v === false ? h("span", { class: "badge lose" }, no) : h("span", { class: "muted" }, "—");

export async function renderRatings(root) {
  clear(root).append(h("div", { class: "muted" }, t("loading")));
  const res = await api.get("rating?admin=1");
  if (!res.ok) { clear(root).append(h("div", { class: "empty" }, res.data?.error || t("networkError"))); return; }
  const { totals: s, recent } = res.data;
  const pct = (a, b) => (b ? ` (${Math.round((a / b) * 100)}%)` : "");
  const stat = (value, label) => h("div", { class: "mini-stat" }, h("b", {}, value), h("span", { class: "muted small" }, label));
  const answered = s.liked + s.disliked;
  clear(root).append(
    h("section", { class: "panel" },
      h("h2", {}, t("rating.title")),
      h("p", { class: "hint" }, t("rating.hint")),
      h("div", { class: "mini-stats" },
        stat(fmt(s.asked), t("rating.asked")),
        stat(fmt(s.liked) + pct(s.liked, answered), t("rating.liked")),
        stat(fmt(s.disliked) + pct(s.disliked, answered), t("rating.disliked")),
        stat(fmt(s.no_answer), t("rating.noAnswer")),
        stat(fmt(s.will_rate) + pct(s.will_rate, s.liked), t("rating.willRate")),
        stat(fmt(s.wont_rate), t("rating.wontRate")),
        stat(fmt(s.feedback), t("rating.feedback")))),
    h("section", { class: "panel" },
      h("h3", { class: "section" }, t("rating.recent")),
      recent.length === 0 ? h("div", { class: "empty" }, t("rating.none")) :
        h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, ...["colWhen", "colPlayer", "colLiked", "colRate", "colFeedback", "colVersion"].map(k => h("th", {}, t("rating." + k))))),
          h("tbody", {}, recent.map(r => h("tr", {},
            h("td", { dir: "ltr", class: "nowrap" }, when(r.asked_at)),
            h("td", {}, h("a", { href: `#/players/${encodeURIComponent(r.user_id)}` }, r.nickname || r.display_name || r.email || r.user_id.slice(0, 8))),
            h("td", {}, yesNo(r.liked, t("rating.yesLiked"), t("rating.noLiked"))),
            h("td", {}, yesNo(r.will_rate, t("rating.yesRate"), t("rating.noRate"))),
            h("td", {}, r.feedback ? h("span", { class: "badge test" }, t("rating.openedForm")) : h("span", { class: "muted" }, "—")),
            h("td", { dir: "ltr", class: "small muted" }, r.app_version || "—"))))))));
}
