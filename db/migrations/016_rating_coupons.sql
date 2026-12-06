-- The "do you like the game?" question after a player's first real win, and coupons made in the back office.
-- New tables only: nothing existing changes, so older app versions are not affected.

-- One row per player: asked once, ever. liked / will_rate stay null until answered (closing the window answers nothing).
create table if not exists rating_prompts (
  user_id uuid primary key references app_users(id) on delete cascade,
  asked_at timestamptz not null default now(),
  liked boolean,
  will_rate boolean,
  -- did not like it: opened the message-to-support form from the question
  feedback boolean not null default false,
  answered_at timestamptz,
  app_version text,
  language text
);
create index if not exists rating_prompts_asked on rating_prompts (asked_at desc);

-- A coupon: a code and what it gives. Codes are stored in lower case (redeeming ignores case).
-- A batch of one-use codes shares batch_id (each code is its own row, max_uses 1).
create table if not exists coupons (
  id bigserial primary key,
  code text not null unique,
  batch_id uuid,
  -- { coins, apples, packs: { basic, big, premium }, cards: { card_id: n } }
  rewards jsonb not null default '{}'::jsonb,
  -- null: unlimited
  max_uses integer,
  uses integer not null default 0,
  expires_at timestamptz,
  -- only this player may use it (null: everyone)
  user_id uuid references app_users(id) on delete cascade,
  active boolean not null default true,
  note text,
  created_by uuid references app_users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists coupons_batch on coupons (batch_id) where batch_id is not null;
create index if not exists coupons_created on coupons (created_at desc);

create table if not exists coupon_redemptions (
  coupon_id bigint not null references coupons(id) on delete cascade,
  user_id uuid not null references app_users(id) on delete cascade,
  redeemed_at timestamptz not null default now(),
  primary key (coupon_id, user_id)
);
create index if not exists coupon_redemptions_user on coupon_redemptions (user_id, redeemed_at desc);
