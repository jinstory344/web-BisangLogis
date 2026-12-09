-- 배차 "상차 시간" 칸 (텔레그램 버튼 배차에서 00~23시 고르기, 거래처에 보낼 글의 날짜 아래 "09시").
--
-- 1) dispatches.load_hour smallint (0~23, null = 표기 안함)
-- 2) create_dispatch 끝에 p_load_hour(default null),
--    update_dispatch 끝에 p_load_hour(default -1 = 그대로 둠 — 앱 수정 화면은 아직 이 칸을 안 보내므로 지워지지 않게)
--    (기존 오버로드를 모두 지우고 다시 만든다. 나머지는 20261118000002와 동일)
--
-- 전체가 한 트랜잭션이라 중간에 실패하면 아무것도 바뀌지 않는다.

begin;

alter table public.dispatches
  add column load_hour smallint check (load_hour between 0 and 23);

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.proname in ('create_dispatch', 'update_dispatch')
  loop
    execute format('drop function %s', r.sig);
  end loop;
end $$;

create function public.create_dispatch(
  p_dispatch_date date,
  p_client_id uuid,
  p_origin text,
  p_destination text,
  p_dropoff_type text,
  p_pallet_count integer,
  p_weight_ton numeric,
  p_vehicle_id uuid,
  p_plate_no_snapshot text,
  p_driver_name_snapshot text,
  p_driver_phone_snapshot text,
  p_contact_name text,
  p_memo text default null,
  p_cargo_box_type text default null,
  p_freight_amount bigint default null,
  p_fee_amount bigint default 0,
  p_contact_phone text default null,
  p_cargo_note text default null,
  p_load_hour smallint default null
)
returns uuid
language plpgsql
set search_path to 'public'
as $function$
declare
  v_id uuid;
  v_fee_amount bigint;
begin
  if p_dropoff_type is null or p_dropoff_type not in ('SAME_DAY', 'NEXT_DAY') then
    raise exception '하차일 구분값이 올바르지 않습니다: %', p_dropoff_type;
  end if;

  if p_load_hour is not null and p_load_hour <> -1 and (p_load_hour < 0 or p_load_hour > 23) then
    raise exception '상차 시간이 올바르지 않습니다: %', p_load_hour;
  end if;

  if p_cargo_box_type is not null
     and p_cargo_box_type not in ('CARGO', 'BOX', 'WING', 'REFRIGERATED', 'OTHER')
  then
    raise exception '적재함 종류값이 올바르지 않습니다: %', p_cargo_box_type;
  end if;

  if p_freight_amount is not null
     and (p_freight_amount < 0 or p_freight_amount > 99999999999)
  then
    raise exception '운임이 허용 범위를 벗어났습니다: %', p_freight_amount;
  end if;

  v_fee_amount := coalesce(p_fee_amount, 0);
  if v_fee_amount < 0 or v_fee_amount > 99999999999 then
    raise exception '수수료가 허용 범위를 벗어났습니다: %', v_fee_amount;
  end if;

  insert into public.dispatches (
    dispatch_date, client_id, origin, destination, dropoff_type,
    pallet_count, weight_ton, cargo_box_type,
    vehicle_id, plate_no_snapshot, driver_name_snapshot, driver_phone_snapshot,
    contact_name, contact_phone, memo,
    freight_amount, fee_amount, cargo_note, load_hour
  ) values (
    p_dispatch_date, p_client_id, p_origin, p_destination, p_dropoff_type,
    p_pallet_count, p_weight_ton, p_cargo_box_type,
    p_vehicle_id, p_plate_no_snapshot, p_driver_name_snapshot, p_driver_phone_snapshot,
    p_contact_name, p_contact_phone, p_memo,
    p_freight_amount, v_fee_amount, nullif(btrim(p_cargo_note), ''), p_load_hour
  )
  returning id into v_id;

  perform public.write_audit_log(
    'dispatches',
    v_id,
    'CREATE',
    null,
    jsonb_build_object(
      'dispatch_date', p_dispatch_date,
      'client_id', p_client_id,
      'origin', p_origin,
      'destination', p_destination,
      'dropoff_type', p_dropoff_type,
      'pallet_count', p_pallet_count,
      'weight_ton', p_weight_ton,
      'cargo_box_type', p_cargo_box_type,
      'vehicle_id', p_vehicle_id,
      'plate_no_snapshot', p_plate_no_snapshot,
      'driver_name_snapshot', p_driver_name_snapshot,
      'driver_phone_snapshot', p_driver_phone_snapshot,
      'contact_name', p_contact_name,
      'contact_phone', p_contact_phone,
      'memo', p_memo,
      'freight_amount', p_freight_amount,
      'fee_amount', v_fee_amount,
      'cargo_note', nullif(btrim(p_cargo_note), ''),
      'load_hour', p_load_hour
    )
  );

  return v_id;
end;
$function$;

create function public.update_dispatch(
  p_id uuid,
  p_dispatch_date date,
  p_client_id uuid,
  p_origin text,
  p_destination text,
  p_dropoff_type text,
  p_pallet_count integer,
  p_weight_ton numeric,
  p_vehicle_id uuid,
  p_plate_no_snapshot text,
  p_driver_name_snapshot text,
  p_driver_phone_snapshot text,
  p_contact_name text,
  p_memo text default null,
  p_cargo_box_type text default null,
  p_freight_amount bigint default null,
  p_fee_amount bigint default 0,
  p_contact_phone text default null,
  p_cargo_note text default null,
  p_load_hour smallint default -1
)
returns void
language plpgsql
set search_path to 'public'
as $function$
declare
  v_before jsonb;
  v_fee_amount bigint;
begin
  select to_jsonb(t) into v_before
  from public.dispatches t
  where t.id = p_id and t.deleted_at is null;

  if v_before is null then
    raise exception '대상 배차를 찾을 수 없습니다: %', p_id;
  end if;

  if p_dropoff_type is null or p_dropoff_type not in ('SAME_DAY', 'NEXT_DAY') then
    raise exception '하차일 구분값이 올바르지 않습니다: %', p_dropoff_type;
  end if;

  if p_load_hour is not null and p_load_hour <> -1 and (p_load_hour < 0 or p_load_hour > 23) then
    raise exception '상차 시간이 올바르지 않습니다: %', p_load_hour;
  end if;

  if p_cargo_box_type is not null
     and p_cargo_box_type not in ('CARGO', 'BOX', 'WING', 'REFRIGERATED', 'OTHER')
  then
    raise exception '적재함 종류값이 올바르지 않습니다: %', p_cargo_box_type;
  end if;

  if p_freight_amount is not null
     and (p_freight_amount < 0 or p_freight_amount > 99999999999)
  then
    raise exception '운임이 허용 범위를 벗어났습니다: %', p_freight_amount;
  end if;

  v_fee_amount := coalesce(p_fee_amount, 0);
  if v_fee_amount < 0 or v_fee_amount > 99999999999 then
    raise exception '수수료가 허용 범위를 벗어났습니다: %', v_fee_amount;
  end if;

  update public.dispatches set
    dispatch_date = p_dispatch_date,
    client_id = p_client_id,
    origin = p_origin,
    destination = p_destination,
    dropoff_type = p_dropoff_type,
    pallet_count = p_pallet_count,
    weight_ton = p_weight_ton,
    cargo_box_type = p_cargo_box_type,
    vehicle_id = p_vehicle_id,
    plate_no_snapshot = p_plate_no_snapshot,
    driver_name_snapshot = p_driver_name_snapshot,
    driver_phone_snapshot = p_driver_phone_snapshot,
    contact_name = p_contact_name,
    contact_phone = p_contact_phone,
    memo = p_memo,
    freight_amount = p_freight_amount,
    fee_amount = v_fee_amount,
    cargo_note = nullif(btrim(p_cargo_note), ''),
    load_hour = case when p_load_hour = -1 then load_hour else p_load_hour end
  where id = p_id;

  perform public.write_audit_log(
    'dispatches',
    p_id,
    'UPDATE',
    v_before,
    (select to_jsonb(t) from public.dispatches t where t.id = p_id)
  );
end;
$function$;

commit;
