// The card catalog. A card starts as a draft (active = false): only the back office sees it, and the game, packs,
// coupons, decks and the computer ignore it. Activating it (one card or a whole series) is final: a live card is
// never switched off again, so nobody loses a card they own or a deck they built.

function defaultImageUrlForCardId(id) {
  const value = String(id || "").trim();
  if (!/^[a-z0-9_-]+$/i.test(value)) return "";
  return `assets/cards/${value}.png`;
}

function normalizedCardImageUrl(card) {
  return String(card.imageUrl || card.image_url || "").trim() || defaultImageUrlForCardId(card.id);
}

function rowToCard(row, withStatus) {
  const card = {
    ...(row.payload || {}),
    type: row.kind,
    id: row.id,
    imageUrl: row.image_url || row.payload?.imageUrl || "",
    emoji: row.emoji || row.payload?.emoji || "",
    accent: row.accent || row.payload?.accent || "",
    name: row.name,
    cost: Number(row.cost || 0),
    race: row.race || "",
    war: row.war || "",
    attack: row.attack ?? undefined,
    defense: row.defense ?? undefined,
    hp: row.hp ?? undefined,
    speed: row.speed ?? undefined,
    target: row.target || undefined,
    effect: row.effect || undefined,
    amount: row.amount ?? undefined,
    desc: row.description || row.payload?.desc || "",
    abilities: Array.isArray(row.abilities) ? row.abilities : [],
    version: row.version,
    updatedAt: row.updated_at
  };
  if (withStatus) card.draft = row.active !== true;
  return card;
}

/** The series name a card belongs to ("" = none): trimmed, at most 40 characters. */
export function seriesOf(card) {
  return String(card?.series ?? "").trim().slice(0, 40);
}

function cardToColumns(card) {
  const kind = card.kind || card.type || "monster";
  const payload = { ...card };
  delete payload.draft; // the status lives in the "active" column only
  const series = seriesOf(card);
  if (series) payload.series = series; else delete payload.series;
  return {
    id: String(card.id || "").trim(),
    kind,
    name: String(card.name || "").trim(),
    cost: Number(card.cost || 0),
    imageUrl: normalizedCardImageUrl(card),
    emoji: card.emoji || "",
    accent: card.accent || "",
    race: kind === "monster" ? card.race || "" : null,
    war: kind === "monster" ? card.war || "" : null,
    attack: kind === "monster" ? Number(card.attack || 1) : null,
    defense: kind === "monster" ? Number(card.defense || 0) : null,
    hp: kind === "monster" ? Number(card.hp || 1) : null,
    speed: kind === "monster" ? Number(card.speed || 1) : null,
    target: kind === "spell" ? card.target || "none" : null,
    effect: kind === "spell" ? card.effect || "draw" : null,
    amount: kind === "spell" ? Number(card.amount || 0) : null,
    description: card.desc || card.description || "",
    abilities: JSON.stringify(Array.isArray(card.abilities) ? card.abilities : []),
    payload: JSON.stringify(payload)
  };
}

/** The catalog: live cards only (what the game sees), or with drafts too, each marked draft: true|false (back office). */
export async function listCards(sql, { drafts = false } = {}) {
  const rows = drafts
    ? await sql`select * from cards order by kind, id`
    : await sql`select * from cards where active = true order by kind, id`;
  const cards = rows.map(row => rowToCard(row, drafts));
  return {
    monsterCards: cards.filter(card => card.type === "monster"),
    spellCards: cards.filter(card => card.type === "spell")
  };
}

/**
 * Creates or updates a card. A new card is a draft; an existing one keeps its status (a save never activates or
 * deactivates). Returns { ok: true } or { conflict: version } when the card changed since the editor loaded it.
 */
export async function saveCard(sql, raw) {
  const card = { ...raw };
  // The version the editor started from. Saving over a newer card would silently drop fields added since
  // (e.g. translations), so such a save is refused. Clients that don't send a version are not checked.
  const baseVersion = Number.isInteger(Number(card.version)) && Number(card.version) > 0 ? Number(card.version) : null;
  delete card.version;
  delete card.updatedAt;
  const c = cardToColumns(card);
  if (!c.id || !c.name) {
    const err = new Error("invalid card");
    err.statusCode = 400;
    err.publicCode = "invalid_card";
    throw err;
  }
  const saved = await sql`
    insert into cards (
      id, kind, name, cost, image_url, emoji, accent, race, war,
      attack, defense, hp, speed, target, effect, amount, description,
      abilities, payload, active, version
    )
    values (
      ${c.id}, ${c.kind}, ${c.name}, ${c.cost}, ${c.imageUrl}, ${c.emoji}, ${c.accent},
      ${c.race}, ${c.war}, ${c.attack}, ${c.defense}, ${c.hp}, ${c.speed},
      ${c.target}, ${c.effect}, ${c.amount}, ${c.description},
      ${c.abilities}::jsonb, ${c.payload}::jsonb, false, 1
    )
    on conflict (id) do update set
      kind = excluded.kind,
      name = excluded.name,
      cost = excluded.cost,
      image_url = excluded.image_url,
      emoji = excluded.emoji,
      accent = excluded.accent,
      race = excluded.race,
      war = excluded.war,
      attack = excluded.attack,
      defense = excluded.defense,
      hp = excluded.hp,
      speed = excluded.speed,
      target = excluded.target,
      effect = excluded.effect,
      amount = excluded.amount,
      description = excluded.description,
      abilities = excluded.abilities,
      payload = excluded.payload,
      version = cards.version + 1
    where ${baseVersion}::int is null or cards.version <= ${baseVersion}::int
    returning id
  `;
  if (saved.length > 0) return { ok: true };
  const [current] = await sql`select version from cards where id = ${c.id}`;
  return { conflict: current?.version ?? null };
}

/** Makes drafts live (one card or a whole series). Live cards are left as they are. Returns the ids activated. */
export async function activateCards(sql, rawIds) {
  const ids = [...new Set((Array.isArray(rawIds) ? rawIds : []).map(id => String(id || "").trim()).filter(Boolean))].slice(0, 500);
  if (ids.length === 0) {
    const err = new Error("no cards");
    err.statusCode = 400;
    err.publicCode = "no_cards";
    throw err;
  }
  const rows = await sql`
    update cards set active = true
    where id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) and active = false
    returning id
  `;
  return rows.map(r => r.id).sort();
}
