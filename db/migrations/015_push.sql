-- Push notifications (Firebase Cloud Messaging). The app registers its phone's token (one per installed app; a
-- player may have several phones) with the language it shows. Broadcasts go to the topics all_he / all_en, which the
-- app subscribes to by itself. Every sent notification is logged. Settings for the automatic ones: app_settings 'push'.

create table if not exists push_tokens (
  token text primary key,
  user_id uuid references app_users(id) on delete cascade,
  lang text not null default 'en',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_tokens_user_idx on push_tokens(user_id);

create table if not exists push_log (
  id bigserial primary key,
  kind text not null,              -- admin | daily | referral | season
  target text not null,            -- all | a user id
  title_he text,
  title_en text,
  body_he text,
  body_en text,
  sent integer not null default 0,
  failed integer not null default 0,
  sent_by uuid references app_users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists push_log_time_idx on push_log(created_at desc);

-- the automatic ones sent to a player, so each goes out once (daily: once a day; season: once a season)
create table if not exists push_sent (
  user_id uuid not null references app_users(id) on delete cascade,
  key text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

insert into app_settings (key, value)
values ('push', '{
  "daily": {"enabled": true, "hour": 18,
    "he": {"title": "המתנה היומית מחכה לך!", "body": "היכנסו לגני השמיים וקבלו את הבונוס היומי לפני שהרצף נשבר."},
    "en": {"title": "Your daily gift is waiting!", "body": "Open Heaven Gardens and claim today''s bonus before your streak breaks."}},
  "referral": {"enabled": true,
    "he": {"title": "חבר שהזמנת הצטרף!", "body": "קיבלת {apples} תפוחי זהב. תודה שהבאת חבר!"},
    "en": {"title": "A friend you invited joined!", "body": "You got {apples} golden apples. Thanks for bringing a friend!"}},
  "season": {"enabled": true, "daysBefore": 3,
    "he": {"title": "העונה מסתיימת בעוד {days} ימים", "body": "זה הזמן לטפס עוד ליגה לפני האיפוס!"},
    "en": {"title": "The season ends in {days} days", "body": "Time to climb one more league before the reset!"}}
}'::jsonb)
on conflict (key) do nothing;
