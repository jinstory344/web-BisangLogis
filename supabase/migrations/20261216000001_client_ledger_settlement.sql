-- 월말 정산 (거래처 원장 + 기사 입금 체크)
--
-- 1) clients.monthly_ledger: 매달 거래처 원장을 보내는 곳 (정산 화면·말일 알림에 나온다)
--    clients.ledger_name: 원장 '거래처명' 칸에 쓰는 정식 상호 (없으면 거래처 이름)
-- 2) dispatches.driver_paid_at: 기사에게 운임(운임 − 수수료)을 입금한 때. null = 아직
-- 3) ledger_place_names: 원장에 쓰는 장소 표기 (배차에 적은 '동탄CJ 2센터' → 'CJ프레시웨이 동탄2센터')
--    11월 마감원장과 배차 기록을 맞춰 본 표기를 미리 넣는다.
-- 금액 컬럼 없음. 기존 금액 규칙(PRD 4.3) 변경 없음.

begin;

alter table public.clients
  add column monthly_ledger boolean not null default false,
  add column ledger_name text check (ledger_name is null or length(btrim(ledger_name)) between 1 and 100);

comment on column public.clients.monthly_ledger is '매달 말일 거래처 원장을 보내는 거래처 (월말 정산 화면·말일 알림)';
comment on column public.clients.ledger_name is '거래처 원장의 거래처명(정식 상호). null 이면 거래처 이름';

alter table public.dispatches
  add column driver_paid_at timestamptz;

comment on column public.dispatches.driver_paid_at is '기사에게 운임(freight_amount − fee_amount)을 입금한 때. null = 미입금';

create table public.ledger_place_names (
  raw text primary key check (length(btrim(raw)) between 1 and 200),
  display text not null check (length(btrim(display)) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz
);

comment on table public.ledger_place_names is '거래처 원장 장소 표기: 배차에 적은 출발지·도착지(raw, 앞뒤 공백 뺀 그대로) → 원장 표기(display)';

create trigger ledger_place_names_set_updated_at
  before update on public.ledger_place_names
  for each row execute function public.set_updated_at();

alter table public.ledger_place_names enable row level security;

create policy "authenticated_full_access" on public.ledger_place_names
  for all to authenticated
  using (true)
  with check (true);

grant all on table public.ledger_place_names to anon, authenticated, service_role;

-- 조은푸드 두 곳: 매달 원장, 정식 상호
update public.clients set monthly_ledger = true, ledger_name = '주식회사 육대장'
  where name = '조은푸드 육대장' and deleted_at is null;
update public.clients set monthly_ledger = true, ledger_name = '이화수 주식회사'
  where name = '조은푸드 이화수' and deleted_at is null;

-- 11월 마감원장에서 쓴 표기
insert into public.ledger_place_names (raw, display) values
  ('인천남동 조은푸드', '조은푸드'),
  ('동탄CJ 2센터', 'CJ프레시웨이 동탄2센터'),
  ('인천 에스지씨이엔씨', '인천 에스지씨이앤씨'),
  ('인천원창', '인천 에스지씨이앤씨'),
  ('음성금왕 태성푸드', '음성 태성푸드'),
  ('경광주 썬스로드', '광주 썬스로드'),
  ('이천CJ프레시웨이', 'CJ프레시웨이 이천센터'),
  ('수원CJ2센터', 'CJ프레시웨이 수원2센터')
on conflict (raw) do nothing;

commit;
