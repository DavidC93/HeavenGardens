-- Testers: accounts that see the draft cards in the tester app version (set in the back office).
-- Additive only: every existing account stays a regular player.
alter table app_users add column if not exists tester boolean not null default false;
