/**
 * 비상로지스 데이터 모델 타입 (PRD 5장 기준 수기 작성).
 * 실제 Supabase 프로젝트 연결 후 `supabase gen types typescript`로 재생성해도
 * 이 파일과 필드명·타입이 일치해야 한다 (PRD 지시문 #3).
 *
 * 주의: Row 타입은 반드시 `type` 별칭(객체 리터럴)으로 선언한다.
 * `interface`로 선언하면 Record<string, unknown>에 구조적으로 대입되지 않아
 * SupabaseClient의 제네릭 추론(Schema, rpc Args 등)이 깨진다.
 */

export type PaymentMethod = "TAX_INVOICE" | "TRANSFER" | "CASH"
export type ExpensePaymentMethod = "CARD" | "TRANSFER" | "CASH" | "TOSS_PAY" | "KAKAO_PAY"
export type PaymentStatus = "UNPAID" | "PAID"
export type TaxInvoiceMode = "MANUAL" | "POPBILL"
export type TaxInvoiceStatus =
  | "RECORDED"
  | "ISSUED"
  | "SENT"
  | "FAILED"
  | "CANCELLED"
export type PurchaseInvoiceSource = "POPBILL" | "MANUAL"
export type AuditAction = "CREATE" | "UPDATE" | "DELETE" | "RESTORE" | "PURGE"
export type DropoffType = "SAME_DAY" | "NEXT_DAY"
export type CargoBoxType =
  | "CARGO"
  | "BOX"
  | "WING"
  | "REFRIGERATED"
  | "OTHER"

type BaseColumns = {
  id: string
  created_at: string
  updated_at: string | null
  deleted_at: string | null
}

/** 거래처 구분: MINE = 내 거래처, OTHER = 타 거래처 (보기 편하게 걸러 주는 표시) */
export type ClientCategory = "MINE" | "OTHER"

/**
 * 거래처 세금계산서 발행 방식(반자동 발행 도우미).
 * PER_SALE = 건별(기본), MONTHLY = 월 합산(그달 말일자), NONE = 발행 안 함.
 * (옛 tax_invoices 표의 TaxInvoiceMode와는 다른 것)
 */
export type ClientInvoiceMode = "PER_SALE" | "MONTHLY" | "NONE"

export type ClientRow = BaseColumns & {
  name: string
  category: ClientCategory
  biz_no: string | null
  ceo_name: string | null
  address: string | null
  biz_type: string | null
  biz_item: string | null
  contact_name: string | null
  contact_phone: string | null
  contact_email: string | null
  memo: string | null
  /** 거래처 목록 상단 고정 순서(1~10). null이면 고정 안 함. */
  pin_order: number | null
  /** 세금계산서 발행 방식. DB 기본값 PER_SALE. */
  invoice_mode: ClientInvoiceMode
  /** 매달 말일 거래처 원장을 보내는 곳 (월말 정산 화면·말일 알림). DB 기본값 false. */
  monthly_ledger: boolean
  /** 거래처 원장의 거래처명(정식 상호). null이면 name */
  ledger_name: string | null
}

/** 거래처 담당자 (거래처마다 여러 명). clients.contact_name/phone은 첫 번째 담당자로 맞춰 둔다. */
export type ClientContactRow = BaseColumns & {
  client_id: string
  name: string
  phone: string | null
  sort_order: number
}

export type VehicleRow = BaseColumns & {
  plate_no: string
  driver_name: string
  driver_phone: string | null
  carrier_name: string | null
  vehicle_type: string | null
  memo: string | null
  /** 파렛수(예: 3 = 3p) */
  pallet_count: number | null
  /** 차량 정보 상단 고정 순서(1~10). null이면 고정 안 함. */
  pin_order: number | null
}

/**
 * 배차 = 차량 섭외/중개(물류 운영 정보) 전용. 금액은 다루지 않는다.
 * 실제 수익은 별도 테이블인 sales가 담당한다 (배차 1건 = 매출 1건이 아님).
 */
export type DispatchRow = BaseColumns & {
  dispatch_date: string
  client_id: string | null
  contact_name: string | null
  /** 담당자 연락처 — 담당자가 건마다 달라 건별로 적는다. */
  contact_phone: string | null
  origin: string
  destination: string
  dropoff_type: DropoffType
  pallet_count: number | null
  weight_ton: number | null
  cargo_box_type: CargoBoxType | null
  /** 물량(화물): 이 배차에 싣는 것. 예: "냉동 3p". 차종·파렛(차량 쪽)과 다르다. */
  cargo_note: string | null
  /** 상차 시간(0~23시, null = 표기 안함). 거래처에 보낼 글의 날짜 아래 "09시" */
  load_hour: number | null
  load_minute: number | null
  vehicle_id: string | null
  plate_no_snapshot: string | null
  driver_name_snapshot: string | null
  driver_phone_snapshot: string | null
  dispatcher_name: string | null
  /** 운임 — 배차 완료 후 기사/차량에게 지급할 금액. 부가세 분리 계산 대상이 아니다. */
  freight_amount: number | null
  /** 수수료 — 일부 거래처에 한해 발생. 단순 기록용이며 매출과 자동 연결되지 않는다. */
  fee_amount: number
  memo: string | null
  /** 기사에게 운임(운임 − 수수료)을 입금한 때. null = 미입금 (월말 정산 체크) */
  driver_paid_at: string | null
}

/**
 * 매출 = 실제 수익(직접 운행 또는 일부 업체 수수료) 전용.
 * dispatches와 완전히 독립된 테이블이며 거래처/차량/기사 정보를 갖지 않는다.
 */
export type SaleRow = BaseColumns & {
  sale_date: string
  origin: string
  destination: string
  supply_amount: number
  vat_amount: number
  total_amount: number
  is_vat_exempt: boolean
  payment_method: PaymentMethod
  payment_status: PaymentStatus
  paid_at: string | null
  source_major: string | null
  /** 출처 하위분류 (예: 카카오톡 › 스마일의 "스마일"). 오더자 이름은 source_minor. */
  source_sub: string | null
  source_minor: string | null
  source_note: string | null
  /** 계산서정보 — 직접 운송 건에서 운임을 지급하고 계산서를 받을 상대 상호명(FK 아님). */
  billing_entity_name: string | null
  /** 오더자 전화번호 — source_minor(오더자)와 짝을 이루는 연락처. */
  order_contact_phone: string | null
  /**
   * 연결된 거래처 — 출처 대분류가 "거래처"일 때 소분류를 거래처 명단에서 고른 건에만 있다(그 외 null).
   * source_minor에 이름을 그대로 남기므로 거래처 이름을 나중에 바꿔도 지난 매출 표시는 변하지 않는다.
   */
  client_id: string | null
  memo: string | null
  /** 물량(화물). 예: "냉동3p". 매출은 늘 내 차라 차종 칸은 없다. */
  cargo_note: string | null
  /** 중량(톤) */
  weight_ton: number | null
  /** 담당자 이름 — 거래처 출처면 source_minor에 거래처 이름이 들어가서 따로 둔다 */
  contact_name: string | null
  /** 손택스로 발행함 표시한 시각(ISO). null = 미발행. 바꿀 때는 set_sales_tax_invoice_issued RPC. */
  tax_invoice_issued_at: string | null
  /** 첫 텔레그램 계산서 알림 보낸 시각(중복 방지). 서버가 직접 update. */
  tax_invoice_notified_at: string | null
  /** 미발행 재알림 보낸 시각(한 번만). 서버가 직접 update. */
  tax_invoice_reminded_at: string | null
}

export type ExpenseRow = BaseColumns & {
  expense_date: string
  category_major: string
  category_minor: string
  amount: number
  payment_method: ExpensePaymentMethod | null
  installment_months: number | null
  /** 같은 할부의 회차 줄끼리 같은 값 (일시불은 null) */
  installment_group_id: string | null
  /** 할부 회차 1..installment_months (일시불은 null) */
  installment_no: number | null
  /** 결제방법이 카드일 때 고른 카드 이름 (expense_cards 목록의 이름을 글자로 저장) */
  card_name: string | null
  /** 주유비·요소수에 넣은 양(리터, 소수 첫째 자리). 안 적으면 null */
  liters: number | null
  /** 주행거리(km). 차량 › 정비·주유비·요소수에 적는다. 안 적으면 null */
  odometer_km: number | null
  vendor: string | null
  has_tax_invoice: boolean
  memo: string | null
}

/**
 * 지출 분류. minor가 null이면 대분류 행, 값이 있으면 그 대분류의 소분류 행이다.
 * 분류 목록의 원본이며, 지출(ExpenseRow)은 분류 이름을 글자로 그대로 가진다.
 */
export type ExpenseCategoryRow = BaseColumns & {
  major: string
  minor: string | null
  sort_order: number
}

/** 지출 카드 목록 (결제방법 "카드"의 하위 분류) */
export type ExpenseCardRow = BaseColumns & {
  name: string
  sort_order: number
}

/** 매출 출처 목록: 대분류 행(sub null) + 하위분류 행(예: 카카오톡 › 스마일) */
export type SaleSourceRow = BaseColumns & {
  major: string
  sub: string | null
  sort_order: number
}

export type TaxInvoiceRow = BaseColumns & {
  issue_date: string
  client_id: string | null
  mode: TaxInvoiceMode
  status: TaxInvoiceStatus
  supply_amount: number
  vat_amount: number
  total_amount: number
  item_name: string | null
  popbill_mgt_key: string | null
  popbill_nts_confirm_num: string | null
  popbill_error_message: string | null
  memo: string | null
}

export type TaxInvoiceDispatchRow = BaseColumns & {
  tax_invoice_id: string
  dispatch_id: string
}

export type PurchaseInvoiceRow = BaseColumns & {
  issue_date: string | null
  supplier_name: string | null
  supplier_biz_no: string | null
  supply_amount: number | null
  vat_amount: number | null
  total_amount: number | null
  nts_confirm_num: string | null
  source: PurchaseInvoiceSource | null
}

export type AuditLogRow = {
  id: string
  table_name: string
  record_id: string
  action: AuditAction
  before_data: Record<string, unknown> | null
  after_data: Record<string, unknown> | null
  actor_id: string | null
  created_at: string
}

export type SettingsRow = BaseColumns & {
  my_biz_name: string | null
  my_biz_no: string | null
  my_ceo_name: string | null
  my_address: string | null
  my_biz_type: string | null
  my_biz_item: string | null
  popbill_enabled: boolean
  popbill_corp_num: string | null
  popbill_user_id: string | null
  popbill_is_test: boolean
  /** 계산서 도우미 시작일(YYYY-MM-DD). 이 날짜 이후(포함) 매출만 대상. DB 기본값 2026-12-01. */
  tax_invoice_start_date: string
}

export type MemoKind = "DISPATCH" | "WORK" | "ORDER"

/** 메모 — DISPATCH 배차메모(차주에게 보내는 문구) / WORK 업무메모 / ORDER 오더메모. client_id 없으면 공통. */
export type MemoRow = BaseColumns & {
  kind: MemoKind
  client_id: string | null
  title: string
  body: string
  pinned: boolean
  /** 순서 (작을수록 위) */
  sort_order: number
}

export type CarKind = "business" | "personal"

/** 차계부의 차. business = 업무용(비용은 지출이 원본), personal = 개인(car_logs에만 저장) */
export type CarRow = BaseColumns & {
  name: string
  plate_no: string | null
  kind: CarKind
  sort_order: number
  memo: string | null
}

/** 차계부 항목 종류: service = 정비 세부 항목(트럭·승용차 공용), log = 차계부 기록 종류(주유·정비·세차…) */
export type CarItemKind = "service" | "log"

export type CarItemRow = BaseColumns & {
  name: string
  kind: CarItemKind
  sort_order: number
}

/** 차계부 전용 기록(승용차 등). 지출·HOME·통계·검색·백업에 섞지 않는다. */
export type CarLogRow = BaseColumns & {
  car_id: string
  log_date: string
  /** car_items(kind='log')의 이름을 글자로 저장 */
  kind: string
  amount: number
  liters: number | null
  odometer_km: number | null
  vendor: string | null
  memo: string | null
}

/**
 * 정비 항목 줄. expense_id 또는 car_log_id 중 정확히 하나만 값이 있다.
 * 할부 지출이면 첫 회차(installment_no=1) 줄에 붙인다. 저장 때 지우고 다시 넣는 표라 소프트 삭제 칸이 없다.
 */
export type CarServiceItemRow = {
  id: string
  expense_id: string | null
  car_log_id: string | null
  item: string
  amount: number | null
  sort_order: number
  created_at: string
}

/** 교체 주기 표 (살아 있는 행끼리 차·항목이 겹치지 않음) */
export type CarItemCycleRow = BaseColumns & {
  car_id: string
  item: string
  cycle_km: number | null
  /** 최근 교체를 직접 고친 값 (null이면 정비 기록에서 자동) */
  manual_date: string | null
  manual_km: number | null
  sort_order: number
}

/** 11월 이전 정비 기록 (엑셀에서 옮긴 보기 전용 목록) */
export type CarServiceHistoryRow = BaseColumns & {
  car_id: string
  service_date: string
  odometer_km: number | null
  content: string
  amount: number | null
  vendor: string | null
  sort_order: number
}

/**
 * 계산서 받을 곳(청구처) 사업자 정보 — 거래처가 아닌 매출(sales.billing_entity_name)용.
 * name_key = invoice_party_key(name), DB 트리거가 항상 다시 채운다(직접 넣지 말 것).
 * 살아 있는 행 중 name_key unique. 삭제는 soft_delete('invoice_parties', id).
 */
export type InvoicePartyRow = BaseColumns & {
  name: string
  name_key: string
  biz_no: string | null
  ceo_name: string | null
  address: string | null
  biz_type: string | null
  biz_item: string | null
  contact_email: string | null
  memo: string | null
  /** 사업자등록증 등 사진의 저장소 경로(버킷 invoice-party-photos) */
  photo_paths: string[]
}

/** 텔레그램 봇 "버튼 배차"의 진행 중 상태(서버 전용, 임시). data 모양은 lib/telegram/dispatch-draft.ts */
/** 거래처 원장 장소 표기: 배차에 적은 출발지·도착지(raw) → 원장 표기(display) */
export type LedgerPlaceNameRow = {
  raw: string
  display: string
  created_at: string
  updated_at: string | null
}

export type TelegramDispatchDraftRow = {
  id: number
  chat_id: number
  data: Record<string, unknown>
  created_at: string
  updated_at: string
}

type TableDef<Row> = {
  Row: Row
  Insert: Partial<Row>
  Update: Partial<Row>
  Relationships: []
}

export type Database = {
  public: {
    Tables: {
      clients: TableDef<ClientRow>
      client_contacts: TableDef<ClientContactRow>
      vehicles: TableDef<VehicleRow>
      dispatches: TableDef<DispatchRow>
      sales: TableDef<SaleRow>
      expenses: TableDef<ExpenseRow>
      expense_categories: TableDef<ExpenseCategoryRow>
      sale_sources: TableDef<SaleSourceRow>
      expense_cards: TableDef<ExpenseCardRow>
      memos: TableDef<MemoRow>
      cars: TableDef<CarRow>
      car_items: TableDef<CarItemRow>
      car_logs: TableDef<CarLogRow>
      car_service_items: TableDef<CarServiceItemRow>
      car_item_cycles: TableDef<CarItemCycleRow>
      car_service_history: TableDef<CarServiceHistoryRow>
      tax_invoices: TableDef<TaxInvoiceRow>
      tax_invoice_dispatches: TableDef<TaxInvoiceDispatchRow>
      purchase_invoices: TableDef<PurchaseInvoiceRow>
      audit_logs: TableDef<AuditLogRow>
      settings: TableDef<SettingsRow>
      telegram_dispatch_drafts: TableDef<TelegramDispatchDraftRow>
      invoice_parties: TableDef<InvoicePartyRow>
      ledger_place_names: TableDef<LedgerPlaceNameRow>
    }
    Views: Record<string, never>
    Functions: {
      write_audit_log: {
        Args: {
          p_table_name: string
          p_record_id: string
          p_action: AuditAction
          p_before_data?: Record<string, unknown> | null
          p_after_data?: Record<string, unknown> | null
        }
        Returns: undefined
      }
      soft_delete: {
        Args: {
          p_table_name: string
          p_record_id: string
        }
        Returns: undefined
      }
      restore_deleted: {
        Args: {
          p_table_name: string
          p_record_id: string
        }
        Returns: undefined
      }
      purge_deleted: {
        Args: {
          p_table_name: string
          p_record_id: string
        }
        Returns: undefined
      }
      /**
       * 매출 세금계산서 발행함 표시(true) / 되돌리기(false). 줄마다 audit_logs UPDATE 기록.
       * 이미 그 상태이거나 삭제된 매출은 건너뛴다. 실제로 바뀐 건수를 돌려준다.
       */
      /** 청구처·거래처 이름 비교 키(공백 제거 → (주)/㈜/주식회사 제거 → lower). TS 쪽 같은 함수와 일치해야 함 */
      invoice_party_key: {
        Args: {
          p_name: string
        }
        Returns: string
      }
      set_sales_tax_invoice_issued: {
        Args: {
          p_sale_ids: string[]
          p_issued: boolean
        }
        Returns: number
      }
      create_dispatch: {
        Args: {
          p_dispatch_date: string
          p_client_id: string | null
          p_origin: string
          p_destination: string
          p_dropoff_type: DropoffType
          p_pallet_count: number | null
          p_weight_ton: number | null
          p_vehicle_id: string | null
          p_plate_no_snapshot: string | null
          p_driver_name_snapshot: string | null
          p_driver_phone_snapshot: string | null
          p_contact_name: string | null
          p_memo?: string | null
          p_cargo_box_type?: CargoBoxType | null
          p_cargo_note?: string | null
          p_load_hour?: number | null
          p_freight_amount?: number | null
          /** null을 넘겨도 RPC 내부에서 coalesce(...,0) 처리된다. */
          p_fee_amount?: number | null
          p_contact_phone?: string | null
        }
        Returns: string
      }
      update_dispatch: {
        Args: {
          p_id: string
          p_dispatch_date: string
          p_client_id: string | null
          p_origin: string
          p_destination: string
          p_dropoff_type: DropoffType
          p_pallet_count: number | null
          p_weight_ton: number | null
          p_vehicle_id: string | null
          p_plate_no_snapshot: string | null
          p_driver_name_snapshot: string | null
          p_driver_phone_snapshot: string | null
          p_contact_name: string | null
          p_memo?: string | null
          p_cargo_box_type?: CargoBoxType | null
          p_cargo_note?: string | null
          p_load_hour?: number | null
          p_freight_amount?: number | null
          /** null을 넘겨도 RPC 내부에서 coalesce(...,0) 처리된다. */
          p_fee_amount?: number | null
          p_contact_phone?: string | null
        }
        Returns: undefined
      }
      /** vat_amount/total_amount는 RPC 내부에서 supply_amount로부터 계산한다 (4.3). */
      create_sale: {
        Args: {
          p_sale_date: string
          p_origin: string
          p_destination: string
          p_supply_amount: number
          p_is_vat_exempt: boolean
          p_payment_method: PaymentMethod
          p_source_major: string | null
          p_source_minor: string | null
          p_source_note: string | null
          p_memo?: string | null
          p_billing_entity_name?: string | null
          p_order_contact_phone?: string | null
          /** 출처 대분류가 "거래처"일 때만 허용된다 (RPC가 검사). */
          p_client_id?: string | null
          p_source_sub?: string | null
          p_cargo_note?: string | null
          p_weight_ton?: number | null
          p_contact_name?: string | null
        }
        Returns: string
      }
      update_sale: {
        Args: {
          p_id: string
          p_sale_date: string
          p_origin: string
          p_destination: string
          p_supply_amount: number
          p_is_vat_exempt: boolean
          p_payment_method: PaymentMethod
          p_source_major: string | null
          p_source_minor: string | null
          p_source_note: string | null
          p_memo?: string | null
          p_billing_entity_name?: string | null
          p_order_contact_phone?: string | null
          p_client_id?: string | null
          p_source_sub?: string | null
          p_cargo_note?: string | null
          p_weight_ton?: number | null
          p_contact_name?: string | null
        }
        Returns: undefined
      }
    }
  }
}
