// Testers: accounts that see the draft cards (app_users.tester, set in the back office; admins always count).
// A tester's app version asks for the catalog with drafts and may put drafts in decks without owning them. Drafts
// are never written to anyone's collection, and players who are not testers never see them.

/** Whether the account is a tester. Safe before migration 017 (no column yet: nobody but admins). */
export async function isTester(sql, user) {
  if (!user) return false;
  if (user.role === "admin") return true;
  const [row] = await sql`select coalesce((to_jsonb(u) ->> 'tester')::boolean, false) as tester from app_users u where id = ${user.id}`;
  return row?.tester === true;
}

/** Back office: mark or unmark a tester. Returns the new value. */
export async function setTester(sql, userId, on) {
  const rows = await sql`update app_users set tester = ${on === true} where id::text = ${String(userId)} returning tester`;
  if (rows.length === 0) {
    const err = new Error("player not found");
    err.statusCode = 404;
    err.publicCode = "player_not_found";
    throw err;
  }
  return rows[0].tester === true;
}
