-- =========================================================
-- トレードメモ：Supabase セットアップ用SQL
-- SQL Editor にこのファイルを全部貼って「Run」するだけ。
-- 何回実行しても壊れんように書いてある。
-- =========================================================


-- ---------------------------------------------------------
-- 1. トレード（1トレード = 1つのトーク）
-- ---------------------------------------------------------
create table if not exists public.trades (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  symbol          text,                                                  -- NQ / ES / ゴールド など
  direction       text check (direction in ('long', 'short')),           -- ロング / ショート
  result          text check (result in ('win', 'loss', 'be')),          -- 勝ち / 負け / 建値
  rule_kept       boolean,                                               -- ルールを守れたか
  rr              numeric,                                               -- RR（+2.4 / -1 など）
  tags            text[] not null default '{}',                          -- 根拠タグ
  preview         text not null default '',                              -- 一覧に出す最新メッセージ
  started_at      timestamptz not null default now(),                    -- いちばん古いメッセージの日時
  last_message_at timestamptz not null default now(),                    -- いちばん新しいメッセージの日時
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- 前のバージョンで作った人用：RR の列を足す（もうあれば何もしない）
alter table public.trades add column if not exists rr numeric;

create index if not exists trades_user_last_idx    on public.trades (user_id, last_message_at desc);
create index if not exists trades_user_created_idx on public.trades (user_id, created_at desc);


-- ---------------------------------------------------------
-- 2. メッセージ（LINEの1吹き出し = 1行）
-- ---------------------------------------------------------
create table if not exists public.messages (
  id         uuid primary key default gen_random_uuid(),
  trade_id   uuid not null references public.trades (id) on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  body       text not null default '',                                   -- 書いた文字
  images     text[] not null default '{}',                               -- 画像の保存場所（Storageのパス）
  sent_at    timestamptz not null default now(),                         -- 記録の日時（あとから変更できる）
  edited     boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists messages_trade_sent_idx on public.messages (trade_id, sent_at);
create index if not exists messages_user_sent_idx  on public.messages (user_id, sent_at);


-- ---------------------------------------------------------
-- 3. 設定（GalaxyとiPadで共有：根拠タグ・銘柄）
-- ---------------------------------------------------------
create table if not exists public.user_settings (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  tags       text[] not null default '{}',
  symbols    text[] not null default '{NQ,ES,ゴールド}',
  updated_at timestamptz not null default now()
);


-- ---------------------------------------------------------
-- 4. updated_at を自動で更新する
-- ---------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trades_touch on public.trades;
create trigger trades_touch before update on public.trades
  for each row execute function public.touch_updated_at();

drop trigger if exists messages_touch on public.messages;
create trigger messages_touch before update on public.messages
  for each row execute function public.touch_updated_at();

drop trigger if exists user_settings_touch on public.user_settings;
create trigger user_settings_touch before update on public.user_settings
  for each row execute function public.touch_updated_at();


-- ---------------------------------------------------------
-- 5. メッセージが変わったら、トレード側の
--    「最新メッセージ・開始日時・最終日時」を自動で更新する
-- ---------------------------------------------------------
create or replace function public.sync_trade_summary()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  t_id uuid;
begin
  if tg_op = 'DELETE' then
    t_id := old.trade_id;
  else
    t_id := new.trade_id;
  end if;

  update public.trades t
     set last_message_at = coalesce(s.last_at, t.created_at),
         started_at      = coalesce(s.first_at, t.created_at),
         preview         = coalesce(s.preview, '')
    from (
      select max(m.sent_at) as last_at,
             min(m.sent_at) as first_at,
             (select coalesce(nullif(left(m2.body, 80), ''),
                              case when cardinality(m2.images) > 0 then '[画像]' else '' end)
                from public.messages m2
               where m2.trade_id = t_id
               order by m2.sent_at desc
               limit 1) as preview
        from public.messages m
       where m.trade_id = t_id
    ) s
   where t.id = t_id;

  return null;
end;
$$;

drop trigger if exists messages_sync_trade on public.messages;
create trigger messages_sync_trade after insert or update or delete on public.messages
  for each row execute function public.sync_trade_summary();


-- ---------------------------------------------------------
-- 6. 自分のデータしか見れん・触れんようにする（RLS）
-- ---------------------------------------------------------
alter table public.trades        enable row level security;
alter table public.messages      enable row level security;
alter table public.user_settings enable row level security;

drop policy if exists "trades: own rows" on public.trades;
create policy "trades: own rows" on public.trades
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "messages: own rows" on public.messages;
create policy "messages: own rows" on public.messages
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.trades t
       where t.id = trade_id
         and t.user_id = (select auth.uid())
    )
  );

drop policy if exists "user_settings: own row" on public.user_settings;
create policy "user_settings: own row" on public.user_settings
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.trades, public.messages, public.user_settings to authenticated;
grant all on public.trades, public.messages, public.user_settings to service_role;


-- ---------------------------------------------------------
-- 7. 画像の置き場（非公開・1枚5MBまで）
-- ---------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('trade-images', 'trade-images', false, 5242880, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 画像は「自分のユーザーID/トレードID/ファイル名」に置く。
-- 自分のフォルダの中だけ読み書きできる。
drop policy if exists "trade-images: own folder" on storage.objects;
create policy "trade-images: own folder" on storage.objects
  for all to authenticated
  using (
    bucket_id = 'trade-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'trade-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
