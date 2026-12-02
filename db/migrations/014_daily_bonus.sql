-- Daily bonus: one gift a day (days run midnight to midnight, Israel time), growing over a 7-day cycle while the
-- player comes back every day; a missed day starts the cycle again at day 1. The gifts are in app_settings
-- 'daily_bonus' (edited in the back office).

create table if not exists daily_bonus (
  user_id uuid primary key references app_users(id) on delete cascade,
  -- the cycle day of the last claim (1..7) and the Israel date it was claimed on
  streak integer not null default 0,
  last_day date,
  -- days in a row, all cycles together (for the statistics)
  total_days integer not null default 0,
  updated_at timestamptz not null default now()
);

insert into app_settings (key, value)
values ('daily_bonus', '{"enabled": true, "days": [
  {"coins": 200}, {"coins": 300}, {"coins": 400}, {"apples": 5}, {"coins": 600}, {"coins": 800}, {"packs": {"basic": 1}}
]}'::jsonb)
on conflict (key) do nothing;
