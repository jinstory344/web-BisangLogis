-- 세금계산서 반자동 발행 도우미 (설계서: _workspace/tax_helper_spec.md)
--
-- 팝빌 연동 없이, 앱이 손택스 입력값을 정리·알림하고 사용자가 직접 발행한 뒤 [발행함]으로 표시한다.
-- 기존 tax_invoices / tax_invoice_dispatches 표(배차 기반 옛 설계)는 쓰지 않으며 건드리지 않는다.
--
-- 1) clients.invoice_mode: PER_SALE(건별, 기본) / MONTHLY(월 합산) / NONE(발행 안 함)
--    이름에 '조은푸드'가 들어간 거래처만 MONTHLY로 바꾼다(감사 기록 UPDATE).
-- 2) sales.tax_invoice_issued_at / tax_invoice_notified_at / tax_invoice_reminded_at
-- 3) settings.tax_invoice_start_date (기본 2026-12-01)
-- 4) set_sales_tax_invoice_issued(p_sale_ids uuid[], p_issued boolean) → 바뀐 건수
--    발행함 표시/되돌리기. 실제로 바뀐 줄마다 audit_logs 에 UPDATE 기록.
-- 5) 대기 조회용 부분 인덱스
--
-- create_sale / update_sale 은 바꾸지 않는다: 반환값이 uuid 이고 update_sale 은 지정 컬럼만
-- 갱신하므로 새 컬럼 값(발행 시각 등)은 매출 수정 시 그대로 유지된다.
-- 거래처 저장은 RPC가 아니라 표 직접 insert/update(src/app/(app)/clients/actions.ts)라 RPC 변경 없음.
-- 금액 컬럼은 추가·변경하지 않는다(PRD 4.3: 공급가액·부가세는 매출에 저장된 값 그대로 사용).

begin;

-- 1) 거래처 발행 방식
alter table public.clients
  add column invoice_mode text not null default 'PER_SALE'
    constraint clients_invoice_mode_check check (invoice_mode in ('PER_SALE', 'MONTHLY', 'NONE'));

comment on column public.clients.invoice_mode is
  '세금계산서 발행 방식: PER_SALE(건별) / MONTHLY(월 합산, 말일자) / NONE(발행 안 함)';

do $$
declare
  r record;
begin
  for r in
    select c.id, to_jsonb(c) as before_data
    from public.clients c
    where c.name like '%조은푸드%'
  loop
    update public.clients set invoice_mode = 'MONTHLY' where id = r.id;
    perform public.write_audit_log(
      'clients', r.id, 'UPDATE', r.before_data,
      (select to_jsonb(c) from public.clients c where c.id = r.id)
    );
  end loop;
end;
$$;

-- 2) 매출 발행·알림 표시
alter table public.sales
  add column tax_invoice_issued_at timestamptz,
  add column tax_invoice_notified_at timestamptz,
  add column tax_invoice_reminded_at timestamptz;

comment on column public.sales.tax_invoice_issued_at is '손택스로 발행함 표시한 시각(되돌리기 = null)';
comment on column public.sales.tax_invoice_notified_at is '첫 텔레그램 계산서 알림을 보낸 시각(중복 방지)';
comment on column public.sales.tax_invoice_reminded_at is '미발행 재알림을 보낸 시각(한 번만)';

-- 3) 계산서 도우미 시작일
alter table public.settings
  add column tax_invoice_start_date date not null default date '2026-12-01';

comment on column public.settings.tax_invoice_start_date is '이 날짜 이후(포함) 매출만 계산서 도우미 대상';

-- 4) 발행함 표시 / 되돌리기
create function public.set_sales_tax_invoice_issued(p_sale_ids uuid[], p_issued boolean)
returns integer
language plpgsql
set search_path to 'public'
as $function$
declare
  r record;
  v_count integer := 0;
begin
  if p_issued is null then
    raise exception 'p_issued 값이 필요해요';
  end if;

  if p_sale_ids is null or cardinality(p_sale_ids) = 0 then
    return 0;
  end if;

  for r in
    select s.id, to_jsonb(s) as before_data
    from public.sales s
    where s.id = any (p_sale_ids)
      and s.deleted_at is null
      and (
        (p_issued and s.tax_invoice_issued_at is null)
        or (not p_issued and s.tax_invoice_issued_at is not null)
      )
    for update
  loop
    update public.sales
      set tax_invoice_issued_at = case when p_issued then now() else null end
      where id = r.id;

    perform public.write_audit_log(
      'sales', r.id, 'UPDATE', r.before_data,
      (select to_jsonb(s) from public.sales s where s.id = r.id)
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$function$;

comment on function public.set_sales_tax_invoice_issued(uuid[], boolean) is
  '매출 세금계산서 발행함 표시(true)/되돌리기(false). 이미 그 상태이거나 삭제된 매출은 건너뜀. 바뀐 건수 반환.';

grant execute on function public.set_sales_tax_invoice_issued(uuid[], boolean)
  to authenticated, service_role;

-- 5) 대기 조회용 부분 인덱스(미발행 계산서 매출)
create index sales_tax_invoice_pending_idx
  on public.sales (sale_date)
  where payment_method = 'TAX_INVOICE'
    and deleted_at is null
    and tax_invoice_issued_at is null;

commit;
