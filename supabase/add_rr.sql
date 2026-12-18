-- トレードメモ v1.5：RR（リスクリワード）を保存する列を足す。
-- Supabase の SQL Editor に貼って Run するだけ。何回実行しても大丈夫。
alter table public.trades add column if not exists rr numeric;
