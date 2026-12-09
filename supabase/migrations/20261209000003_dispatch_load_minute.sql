-- 배차 상차 시간의 분(0~59). 시는 load_hour. 비어 있으면 정각.
-- 텔레그램 버튼 배차가 create_dispatch 뒤에 이 칸만 따로 적는다(함수는 그대로).
alter table public.dispatches
  add column if not exists load_minute smallint
  check (load_minute between 0 and 59);

notify pgrst, 'reload schema';
