import { httpError } from "./economy.mjs";
import { pushKeyVariable, pushProjectId, serviceAccountToken } from "./google.mjs";

// Push notifications through Firebase Cloud Messaging (HTTP v1). The service account is the JSON in the Netlify
// variable FCM_SERVICE_ACCOUNT (never in the code). Texts come in Hebrew and English; each phone gets the one in its
// language. Broadcasts go to the topics all_he / all_en; personal ones to the player's phones (dead tokens are dropped).

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const LANGS = ["he", "en"];

const text = (v, max) => String(v ?? "").trim().slice(0, max);
const texts = t => ({ title: text(t?.title, 80), body: text(t?.body, 240) });

export const DEFAULT_PUSH = {
  daily: { enabled: true, hour: 18,
    he: { title: "המתנה היומית מחכה לך!", body: "היכנסו לגני השמיים וקבלו את הבונוס היומי לפני שהרצף נשבר." },
    en: { title: "Your daily gift is waiting!", body: "Open Heaven Gardens and claim today's bonus before your streak breaks." } },
  referral: { enabled: true,
    he: { title: "חבר שהזמנת הצטרף!", body: "קיבלת {apples} תפוחי זהב. תודה שהבאת חבר!" },
    en: { title: "A friend you invited joined!", body: "You got {apples} golden apples. Thanks for bringing a friend!" } },
  season: { enabled: true, daysBefore: 3,
    he: { title: "העונה מסתיימת בעוד {days} ימים", body: "זה הזמן לטפס עוד ליגה לפני האיפוס!" },
    en: { title: "The season ends in {days} days", body: "Time to climb one more league before the reset!" } }
};

const int = (v, min, max, fallback) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

export function normalizePush(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const [k, d] of Object.entries(DEFAULT_PUSH)) {
    const g = r[k] && typeof r[k] === "object" ? r[k] : {};
    out[k] = { enabled: typeof g.enabled === "boolean" ? g.enabled : d.enabled };
    for (const l of LANGS) out[k][l] = (t => ({ title: t.title || d[l].title, body: t.body || d[l].body }))(texts(g[l]));
  }
  out.daily.hour = int(r.daily?.hour, 0, 23, DEFAULT_PUSH.daily.hour);
  out.season.daysBefore = int(r.season?.daysBefore, 1, 30, DEFAULT_PUSH.season.daysBefore);
  return out;
}

export async function loadPush(sql) {
  try {
    const [row] = await sql`select value from app_settings where key = 'push'`;
    return normalizePush(row?.value);
  } catch { return normalizePush(null); }
}

export async function savePush(sql, raw, adminId) {
  const cfg = normalizePush(raw);
  await sql`
    insert into app_settings (key, value, updated_at, updated_by)
    values ('push', ${JSON.stringify(cfg)}::jsonb, now(), ${adminId})
    on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by
  `;
  return cfg;
}

/** Push is set up when the Firebase service account is in the server's settings. */
export const pushReady = () => !!pushProjectId();

/** The app's phone token, kept per signed-in player with the language the app shows. */
export async function registerToken(sql, userId, token, lang) {
  const t = text(token, 400);
  if (t.length < 20) throw httpError(400, "bad_token");
  const l = lang === "he" ? "he" : "en";
  await sql`
    insert into push_tokens (token, user_id, lang) values (${t}, ${userId}, ${l})
    on conflict (token) do update set user_id = excluded.user_id, lang = excluded.lang, updated_at = now()
  `;
}

/** "{apples}" and the like in a text. */
export const fill = (s, vars = {}) => String(s).replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);

/** One FCM message; true when Google took it, "dead" for a token that no longer exists. */
async function sendOne(message, fetchImpl = fetch) {
  const project = pushProjectId();
  if (!project) throw httpError(503, "push_not_configured");
  const token = await serviceAccountToken(SCOPE, fetchImpl, pushKeyVariable(), "push_not_configured");
  const res = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${project}/messages:send`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ message })
  });
  if (res.ok) return true;
  const body = await res.text().catch(() => "");
  if (res.status === 404 || /UNREGISTERED|INVALID_ARGUMENT.*registration/i.test(body)) return "dead";
  console.warn("push failed", res.status, body.slice(0, 200));
  return false;
}

const message = (target, t, data) => ({
  ...target,
  notification: { title: t.title, body: t.body },
  android: { priority: "high", notification: { channel_id: "hg_general", icon: "hg_notification", color: "#F4B942" } },
  data: Object.fromEntries(Object.entries(data || {}).map(([k, v]) => [k, String(v)]))
});

/** To every phone (both languages, through the topics). Returns { sent, failed }. */
export async function sendToAll(t, data, fetchImpl = fetch) {
  let sent = 0, failed = 0;
  for (const l of LANGS) {
    if (!t[l]?.title) continue;
    (await sendOne(message({ topic: "all_" + l }, t[l], data), fetchImpl)) === true ? sent++ : failed++;
  }
  return { sent, failed };
}

/** To one player's phones, each in its language. Dead tokens are removed. Returns { sent, failed }. */
export async function sendToUser(sql, userId, t, data, fetchImpl = fetch) {
  const tokens = await sql`select token, lang from push_tokens where user_id = ${userId}`;
  let sent = 0, failed = 0;
  for (const row of tokens) {
    const tt = t[row.lang] || t.en;
    const r = await sendOne(message({ token: row.token }, tt, data), fetchImpl);
    if (r === true) sent++;
    else { failed++; if (r === "dead") await sql`delete from push_tokens where token = ${row.token}`; }
  }
  return { sent, failed };
}

export async function logPush(sql, kind, target, t, result, by = null) {
  await sql`
    insert into push_log (kind, target, title_he, title_en, body_he, body_en, sent, failed, sent_by)
    values (${kind}, ${target}, ${t.he?.title || null}, ${t.en?.title || null}, ${t.he?.body || null}, ${t.en?.body || null},
      ${result.sent}, ${result.failed}, ${by})
  `;
}

/** An automatic notification to a player, at most once per key (a day, a season). Never throws. */
export async function sendOnce(sql, userId, key, kind, t, data) {
  try {
    if (!pushReady()) return false;
    const fresh = await sql`insert into push_sent (user_id, key) values (${userId}, ${key}) on conflict do nothing returning 1`;
    if (!fresh.length) return false;
    const r = await sendToUser(sql, userId, t, data);
    if (r.sent || r.failed) await logPush(sql, kind, userId, t, r);
    return r.sent > 0;
  } catch (e) {
    console.warn("push failed", e?.message);
    return false;
  }
}

/** The back office: the settings, how many phones can receive, and the latest notifications. */
export async function adminPush(sql) {
  const [counts] = await sql`
    select count(*)::int as tokens, count(distinct user_id)::int as players,
      count(*) filter (where lang = 'he')::int as he, count(*) filter (where lang = 'en')::int as en
    from push_tokens
  `;
  const log = await sql`select kind, target, title_he, title_en, sent, failed, created_at from push_log order by created_at desc limit 30`;
  return { ready: pushReady(), counts, log };
}
