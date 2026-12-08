-- 세금계산서 도우미 2차: 거래처가 아닌 매출(청구처)의 사업자 정보 (설계서: _workspace/tax_helper_spec.md "2차")
--
-- 1) public.invoice_party_key(text): 청구처/거래처 이름 비교용 정규화 함수(immutable)
--    규칙(TS에서 똑같이 구현):
--      a. 공백 문자 모두 제거: 스페이스, \t, \n, \r, \v, \f, U+00A0(NBSP), U+3000(전각 공백), U+FEFF
--      b. '(주)', '㈜', '주식회사' 모두 제거(a 이후라 '( 주 )'도 제거됨)
--      c. lower()
--    null → null. 결과가 '' 일 수 있음(표에서는 check 로 거부).
-- 2) public.invoice_parties 표: 소프트 삭제, updated_at 트리거, name_key 는 트리거가 name 으로 항상 다시 채움
--    (프론트가 넣지 않아도 되고, 넣어도 무시됨). 살아 있는 행 중 name_key unique.
-- 3) soft_delete / restore_deleted 허용 표 목록에 'invoice_parties' 추가(본문은 현재 서울 DB 정의 그대로).
--    purge_deleted / 휴지통 연동은 이번에 하지 않음.
-- 금액 컬럼 없음. sales / clients 구조 변경 없음.

begin;

-- 1) 정규화 함수
create function public.invoice_party_key(p_name text)
returns text
language sql
immutable
parallel safe
set search_path to 'public'
as $function$
  select lower(
    replace(replace(replace(
      regexp_replace(p_name, E'[ \\t\\n\\r\\v\\f\\u00a0\\u3000\\ufeff]', '', 'g'),
    '(주)', ''), '㈜', ''), '주식회사', '')
  );
$function$;

comment on function public.invoice_party_key(text) is
  '청구처·거래처 이름 비교 키: 공백(스페이스·탭·줄바꿈·NBSP·전각공백·BOM) 제거 → (주)/㈜/주식회사 제거 → lower';

grant execute on function public.invoice_party_key(text) to anon, authenticated, service_role;

-- 2) 청구처 사업자 정보
create table public.invoice_parties (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 100),
  name_key text not null check (length(name_key) between 1 and 100),
  biz_no text check (biz_no is null or length(biz_no) <= 20),
  ceo_name text check (ceo_name is null or length(ceo_name) <= 50),
  address text check (address is null or length(address) <= 300),
  biz_type text check (biz_type is null or length(biz_type) <= 100),
  biz_item text check (biz_item is null or length(biz_item) <= 100),
  contact_email text check (contact_email is null or length(contact_email) <= 200),
  memo text check (memo is null or length(memo) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz
);

comment on table public.invoice_parties is
  '거래처가 아닌 매출(sales.billing_entity_name)의 세금계산서 받을 곳 사업자 정보. name_key 로 청구처 이름과 매칭';
comment on column public.invoice_parties.name_key is
  'invoice_party_key(name). 트리거가 항상 다시 채움 — 직접 넣지 말 것';

create unique index invoice_parties_name_key_live_uidx
  on public.invoice_parties (name_key)
  where deleted_at is null;

create function public.invoice_parties_set_name_key()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  new.name := btrim(new.name);
  new.name_key := public.invoice_party_key(new.name);
  return new;
end;
$function$;

create trigger invoice_parties_set_name_key
  before insert or update on public.invoice_parties
  for each row execute function public.invoice_parties_set_name_key();

create trigger invoice_parties_set_updated_at
  before update on public.invoice_parties
  for each row execute function public.set_updated_at();

alter table public.invoice_parties enable row level security;

create policy "authenticated_full_access" on public.invoice_parties
  for all to authenticated
  using (true)
  with check (true);

grant all on table public.invoice_parties to anon, authenticated, service_role;

-- 3) 소프트 삭제 / 복구 허용 목록에 invoice_parties 추가
create or replace function public.soft_delete(p_table_name text, p_record_id uuid)
returns void
language plpgsql
set search_path to 'public'
as $function$
declare
  v_before jsonb;
begin
  if p_table_name not in
    ('clients', 'vehicles', 'dispatches', 'sales', 'expenses', 'tax_invoices', 'purchase_invoices', 'car_logs',
     'invoice_parties')
  then
    raise exception '소프트 삭제를 지원하지 않는 테이블: %', p_table_name;
  end if;

  execute format(
    'select to_jsonb(t) from public.%I t where id = $1 and deleted_at is null',
    p_table_name
  ) into v_before using p_record_id;

  if v_before is null then
    raise exception '대상을 찾을 수 없거나 이미 삭제됨: % (%)', p_table_name, p_record_id;
  end if;

  execute format(
    'update public.%I set deleted_at = now() where id = $1',
    p_table_name
  ) using p_record_id;

  perform public.write_audit_log(p_table_name, p_record_id, 'DELETE', v_before, null);
end;
$function$;

create or replace function public.restore_deleted(p_table_name text, p_record_id uuid)
returns void
language plpgsql
set search_path to 'public'
as $function$
declare
  v_before jsonb;
  v_after jsonb;
begin
  if p_table_name not in
    ('clients', 'vehicles', 'dispatches', 'sales', 'expenses', 'tax_invoices', 'purchase_invoices', 'memos', 'car_logs',
     'invoice_parties')
  then
    raise exception '소프트 삭제를 지원하지 않는 테이블: %', p_table_name;
  end if;

  execute format(
    'select to_jsonb(t) from public.%I t where id = $1 and deleted_at is not null',
    p_table_name
  ) into v_before using p_record_id;

  if v_before is null then
    raise exception '대상을 찾을 수 없거나 삭제된 상태가 아님: % (%)', p_table_name, p_record_id;
  end if;

  execute format(
    'update public.%I set deleted_at = null where id = $1',
    p_table_name
  ) using p_record_id;

  execute format(
    'select to_jsonb(t) from public.%I t where id = $1',
    p_table_name
  ) into v_after using p_record_id;

  perform public.write_audit_log(p_table_name, p_record_id, 'RESTORE', v_before, v_after);
end;
$function$;

commit;
