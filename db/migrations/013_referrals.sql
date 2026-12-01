-- Bring a friend: every player has a personal code; a new player (an account younger than newPlayerDays) enters a
-- friend's code once and gets a gift on the spot, and the friend gets theirs when the new player has finished a few
-- real games (gamesNeeded) — at most maxRewarded friends each. Every number is in app_settings 'referrals'.

alter table app_users add column if not exists referral_code text;
create unique index if not exists app_users_referral_code_idx on app_users(referral_code) where referral_code is not null;
-- the phone that last asked for its own code: a code entered from that same phone is refused (one person, two accounts)
alter table app_users add column if not exists referral_device text;

create table if not exists referrals (
  referee_id uuid primary key references app_users(id) on delete cascade,
  referrer_id uuid not null references app_users(id) on delete cascade,
  code text not null,
  device text,
  created_at timestamptz not null default now(),
  -- set when the friend's gift is granted (null: waiting for the new player's games, or the friend is at the limit)
  referrer_rewarded_at timestamptz,
  -- the friend has seen the news of this gift in the app
  referrer_seen boolean not null default false
);
create index if not exists referrals_referrer_idx on referrals(referrer_id, created_at desc);
create index if not exists referrals_device_idx on referrals(device) where device is not null;

insert into app_settings (key, value)
values ('referrals', '{"enabled": true, "newPlayerDays": 7, "refereeApples": 50, "referrerApples": 50, "maxRewarded": 10, "gamesNeeded": 3}'::jsonb)
on conflict (key) do nothing;
