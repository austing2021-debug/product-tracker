-- 商品紀錄與比價：Supabase 建表與權限
--
-- 用法：Supabase 後台 → SQL Editor → 貼上整份執行一次即可。
--
-- 設計與安全性取捨（重要）：
-- * 一組「家庭碼」對應一包商品資料（data jsonb）。
-- * 家庭碼即密碼：知道家庭碼的人就能讀寫這包資料，請用程式產生的
--   長代碼，不要用生日、電話、姓名，也不要公開分享。
-- * 資料表只存家庭碼的 sha256 雜湊（code_hash），不存明碼；
--   即使資料表內容外洩，也無法反推出家庭碼。
-- * 資料表本身不開放 anon 直接存取（RLS 開啟且無 anon policy，
--   並收回 anon 的表權限），只開放下面兩個函式：
--     product_tracker_get(家庭碼)       → 只回傳該家庭碼的那一包
--     product_tracker_upsert(...)       → 只寫入該家庭碼的那一包
--   這樣即使 publishable key 公開在 config.js，別人也無法列出所有
--   家庭碼逐一試，只能在已經知道家庭碼時存取。
-- * 寫入時伺服器端再擋一次：只有較新的 updated_at 能覆寫，
--   避免離線裝置的舊資料蓋掉另一台裝置的新資料。

create table if not exists public.product_tracker_state (
  code_hash text primary key
    check (char_length(code_hash) = 64),
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- 開啟 RLS 且不建立 anon policy：anon 直接查表會被擋下。
alter table public.product_tracker_state enable row level security;
revoke all on table public.product_tracker_state from anon, authenticated;

-- 依家庭碼讀取一包資料（以 sha256(家庭碼) 對應 code_hash）。
create or replace function public.product_tracker_get(p_code text)
returns table (data jsonb, updated_at timestamptz)
language sql
security definer
set search_path = public
as $$
  select s.data, s.updated_at
  from public.product_tracker_state s
  where s.code_hash = encode(sha256(convert_to(coalesce(p_code, ''), 'UTF8')), 'hex');
$$;

-- 依家庭碼寫入一包資料（只有較新的 updated_at 能覆寫），
-- 回傳資料庫裡最終的 updated_at，讓前端知道是否被較新資料擋下。
create or replace function public.product_tracker_upsert(
  p_code text,
  p_data jsonb,
  p_updated_at timestamptz
)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hash text;
  final_updated_at timestamptz;
begin
  if char_length(coalesce(p_code, '')) < 8
     or char_length(p_code) > 128 then
    raise exception 'family code length must be 8-128';
  end if;
  if p_data is null or pg_column_size(p_data) > 2097152 then
    raise exception 'data payload too large';
  end if;

  v_hash := encode(sha256(convert_to(p_code, 'UTF8')), 'hex');

  insert into public.product_tracker_state (code_hash, data, updated_at)
  values (v_hash, p_data, p_updated_at)
  on conflict (code_hash) do update
    set data = excluded.data,
        updated_at = excluded.updated_at
    where public.product_tracker_state.updated_at < excluded.updated_at;

  select s.updated_at into final_updated_at
  from public.product_tracker_state s
  where s.code_hash = v_hash;
  return final_updated_at;
end;
$$;

-- 只開放這兩個函式給 anon（前端 publishable key 使用的角色）。
revoke all on function public.product_tracker_get(text) from public;
revoke all on function public.product_tracker_upsert(text, jsonb, timestamptz) from public;
grant execute on function public.product_tracker_get(text) to anon;
grant execute on function public.product_tracker_upsert(text, jsonb, timestamptz) to anon;
