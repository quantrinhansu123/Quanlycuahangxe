import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/fetchAllPages';
import { normalizeVnPhoneDigits } from '../lib/phoneUtils';
import { getCustomerServiceHistory } from './customerData';
import { clampZnsParam } from '../lib/znsServiceName';
import { chunkArray, type SalesCard } from './salesCardData';

export type ZnsCampaignStatus = 'nhap' | 'dang_gui' | 'hoan_thanh' | 'hoan_thanh_co_loi' | 'huy';
export type ZnsLogStatus = 'cho_gui' | 'thanh_cong' | 'that_bai' | 'bo_qua';

export type ZnsFieldSource =
  | 'ho_va_ten'
  | 'bien_so_xe'
  | 'dia_chi_hien_tai'
  | 'selected_service.name'
  | 'last_order.id_bh'
  | 'last_order.ngay'
  | 'last_service.so_km'
  | 'last_service_usage.months'
  | 'static';

export interface ZnsFieldMappingEntry {
  source: ZnsFieldSource;
  /** Chỉ dùng khi source === 'static'. */
  value?: string;
}

export interface ZnsCampaign {
  id: string;
  ten_chien_dich: string;
  template_id: string;
  template_ten: string | null;
  mo_ta: string | null;
  field_mapping: Record<string, ZnsFieldMappingEntry>;
  tong_so_nguoi_nhan: number;
  so_luong_thanh_cong: number;
  so_luong_that_bai: number;
  so_luong_dang_gui: number;
  trang_thai: ZnsCampaignStatus;
  nguoi_tao: string | null;
  created_at: string;
  updated_at: string;
}

export interface ZnsLogEntry {
  id: string;
  chien_dich_id: string;
  khach_hang_id: string | null;
  so_dien_thoai: string;
  template_data: Record<string, string>;
  trang_thai: ZnsLogStatus;
  zalo_msg_id: string | null;
  zalo_error_code: string | null;
  idempotency_key?: string;
  loi: string | null;
  gui_luc: string | null;
  created_at: string;
}

/** Hiển thị lỗi Zalo bằng tiếng Việt trong lịch sử gửi, kể cả với các log đã lưu trước đó. */
export function formatZnsLogError(error: string | null | undefined): string {
  if (!error) return '';

  const normalized = error.trim().toLowerCase();
  if (normalized === 'zbs account charge failure') {
    return 'Tài khoản ZBS không đủ số dư để gửi tin.';
  }
  if (normalized === 'service_name data breaks max length') {
    return 'Dữ liệu tên dịch vụ vượt quá độ dài cho phép.';
  }
  if (normalized === 'internal server error') return 'Lỗi máy chủ nội bộ.';
  if (normalized.includes('out of quota') || normalized.includes('account charge failure')) {
    return 'Tài khoản ZBS không đủ số dư để gửi tin.';
  }
  if (normalized.includes('phone number invalid')) return 'Số điện thoại không hợp lệ.';
  if (normalized.includes('access token invalid')) return 'Phiên kết nối Zalo đã hết hạn. Vui lòng kết nối lại.';
  if (normalized.includes('does not have permission') || normalized.includes('permission to use this feature')) {
    return 'OA chưa được cấp quyền sử dụng tính năng gửi tin ZBS.';
  }
  if (normalized.includes('daily quota') || normalized.includes('quota exceeded')) {
    return 'OA đã vượt hạn mức gửi tin trong ngày.';
  }
  if (normalized.includes('template') && normalized.includes('not found')) return 'Không tìm thấy mẫu tin Zalo.';
  if (normalized === 'unknown error') return 'Đã xảy ra lỗi không xác định. Vui lòng thử lại sau.';

  return error;
}

export interface OaStatus {
  connected: boolean;
  oa_id?: string;
  access_token_expires_at?: string;
  last_refreshed_at?: string;
  connected_at?: string;
  error?: string;
}


export interface ZnsTemplateSummary {
  template_id: string;
  template_name: string;
  status: string | number | null;
}

export interface ZnsTemplateDetail extends ZnsTemplateSummary {
  preview_url?: string | null;
  parameters?: Array<{ name: string; type: string }>;
}

async function edgeFunctionErrorMessage(error: unknown, fallback: string): Promise<string> {
  const context = (error as { context?: Response } | null)?.context;
  if (context && typeof context.clone === 'function') {
    try {
      const body = await context.clone().json() as { error?: string; message?: string };
      if (body.error || body.message) return body.error || body.message || fallback;
    } catch {
      // Phản hồi không phải JSON: dùng thông báo mặc định phía dưới.
    }
  }
  return error instanceof Error ? error.message : fallback;
}

/** Trạng thái kết nối Zalo OA — dùng cho banner trên trang gửi ZNS. */
export async function getOaStatus(): Promise<OaStatus> {
  const { data, error } = await supabase.functions.invoke<OaStatus>('zns-oa-status');
  if (error) throw new Error(await edgeFunctionErrorMessage(error, 'Không lấy được trạng thái Zalo OA'));
  return data as OaStatus;
}


export async function listZnsTemplates(): Promise<ZnsTemplateSummary[]> {
  const { data, error } = await supabase.functions.invoke<{ templates?: ZnsTemplateSummary[]; error?: string }>(
    'zns-templates',
    { body: {} }
  );
  if (error) throw new Error(await edgeFunctionErrorMessage(error, 'Không tải được danh sách mẫu Zalo'));
  if (data?.error) throw new Error(data.error);
  return data?.templates || [];
}

export async function getZnsTemplateDetail(templateId: string): Promise<ZnsTemplateDetail> {
  const { data, error } = await supabase.functions.invoke<{ template?: ZnsTemplateDetail; error?: string }>(
    'zns-templates',
    { body: { template_id: templateId } }
  );
  if (error) throw new Error(await edgeFunctionErrorMessage(error, 'Không tải được chi tiết mẫu Zalo'));
  if (data?.error) throw new Error(data.error);
  if (!data?.template) throw new Error('Không tìm thấy Template');
  return data.template;
}

/** Đổi authorization code (từ redirect Zalo OAuth) lấy access/refresh token, lưu về DB. */
export async function exchangeOauthCode(
  code: string,
  appId: string,
  oaId?: string
): Promise<{ success: boolean; oa_id: string; expires_at: string }> {
  const { data, error } = await supabase.functions.invoke('zns-oauth-exchange', {
    body: { code, app_id: appId, oa_id: oaId },
  });
  if (error) throw new Error(await edgeFunctionErrorMessage(error, 'Không kết nối được Zalo OA'));
  return data;
}

export interface CreateCampaignInput {
  ten_chien_dich: string;
  template_id: string;
  template_ten?: string;
  mo_ta?: string;
  field_mapping: Record<string, ZnsFieldMappingEntry>;
  nguoi_tao: string | null;
}

export async function createCampaign(input: CreateCampaignInput): Promise<ZnsCampaign> {
  const { data, error } = await supabase
    .from('zns_chien_dich')
    .insert({
      ten_chien_dich: input.ten_chien_dich,
      template_id: input.template_id,
      template_ten: input.template_ten || null,
      mo_ta: input.mo_ta || null,
      field_mapping: input.field_mapping,
      nguoi_tao: input.nguoi_tao,
    })
    .select()
    .single();
  if (error) throw error;
  return data as ZnsCampaign;
}

export async function setCampaignTotals(campaignId: string, tongSoNguoiNhan: number): Promise<void> {
  const { error } = await supabase
    .from('zns_chien_dich')
    .update({ tong_so_nguoi_nhan: tongSoNguoiNhan, so_luong_dang_gui: tongSoNguoiNhan, trang_thai: 'dang_gui' })
    .eq('id', campaignId);
  if (error) throw error;
}

export async function updateCampaignStatus(campaignId: string, status: ZnsCampaignStatus): Promise<void> {
  const { error } = await supabase.from('zns_chien_dich').update({ trang_thai: status }).eq('id', campaignId);
  if (error) throw error;
}

export async function listCampaigns(): Promise<ZnsCampaign[]> {
  const { data, error } = await supabase
    .from('zns_chien_dich')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data as ZnsCampaign[]) || [];
}

export async function getCampaignLogs(campaignId: string): Promise<ZnsLogEntry[]> {
  return fetchAllPages<ZnsLogEntry>((from, to) => supabase
    .from('zns_gui_log')
    .select('*')
    .eq('chien_dich_id', campaignId)
    .order('created_at', { ascending: false })
    .order('id')
    .range(from, to));
}

export interface ZnsGuiLogWithCustomer extends ZnsLogEntry {
  khach_hang: { ho_va_ten: string; dia_chi_hien_tai: string | null } | null;
}

/** Toàn bộ log gửi ZNS (mọi chiến dịch) — dùng cho báo cáo tổng hợp theo khách hàng. */
export async function listAllGuiLogs(): Promise<ZnsGuiLogWithCustomer[]> {
  return fetchAllPages<ZnsGuiLogWithCustomer>((from, to) => supabase
    .from('zns_gui_log')
    .select('*, khach_hang:khach_hang_id(ho_va_ten, dia_chi_hien_tai)')
    .order('created_at', { ascending: false })
    .order('id')
    .range(from, to));
}

export interface RenderedRecipient {
  idempotency_key: string;
  khach_hang_id: string | null;
  phone: string; // dạng 0xxxxxxxxx
  template_data: Record<string, string>;
}

/** idempotency_key ổn định cho 1 người nhận trong 1 chiến dịch — ưu tiên id khách hàng. */
export function buildIdempotencyKey(customerId: string | null | undefined, phone: string): string {
  return customerId || `phone:${normalizeVnPhoneDigits(phone)}`;
}

/** ZBS yêu cầu tham số kiểu thời gian theo dạng dd/mm/yyyy (hoặc kèm giờ). */
export function formatZbsDate(value: string | null | undefined): string {
  const raw = String(value || '').trim();
  if (!raw) return '';

  // Ngày trong bảng the_ban_hang được lưu theo ISO (yyyy-mm-dd), đôi khi có cả thời gian.
  const isoMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    return `${day.padStart(2, '0')}/${month.padStart(2, '0')}/${year}`;
  }

  // Giữ nguyên ngày đã ở định dạng ZBS, đồng thời chuẩn hoá phần 0 đứng đầu nếu thiếu.
  const zbsMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (zbsMatch) {
    const [, day, month, year] = zbsMatch;
    return `${day.padStart(2, '0')}/${month.padStart(2, '0')}/${year}`;
  }

  return raw;
}

function normalizeServiceValue(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function orderMatchesSelectedService(order: SalesCard, serviceValues: string[]): boolean {
  if (serviceValues.length === 0) return true;
  const wanted = new Set(serviceValues.map(normalizeServiceValue).filter(Boolean));
  const candidates = [
    order.dich_vu_id,
    ...(order.dich_vu_ids || []),
    order.dich_vu?.id,
    order.dich_vu?.id_dich_vu,
    order.dich_vu?.ten_dich_vu,
    ...(order.the_ban_hang_ct || []).map((detail) => detail.san_pham),
  ]
    .map(normalizeServiceValue)
    .filter(Boolean);
  return candidates.some((candidate) => wanted.has(candidate));
}

function toIsoDateInput(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function monthsBetweenIso(fromIso: string, toIso: string): number {
  const from = new Date(`${fromIso.slice(0, 10)}T00:00:00`);
  const to = new Date(`${toIso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return 0;

  let months = (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth());
  if (to.getDate() < from.getDate()) months -= 1;
  return Math.max(0, months);
}

/** Render field_mapping thành template_data cho 1 khách hàng cụ thể. */
export async function renderTemplateDataForCustomer(
  customer: {
    id: string;
    ho_va_ten: string;
    so_dien_thoai: string;
    bien_so_xe?: string | null;
    dia_chi_hien_tai?: string | null;
  },
  fieldMapping: Record<string, ZnsFieldMappingEntry>,
  serviceValues: string[] = [],
  selectedServiceName = '',
  prefetchedLatestOrder?: { id_bh: string; ngay: string }
): Promise<Record<string, string>> {
  const needsOrder = Object.values(fieldMapping).some((m) => m.source.startsWith('last_order.'));
  const needsLastServiceMileage = Object.values(fieldMapping).some((m) => m.source === 'last_service.so_km');
  const needsLastServiceUsageMonths = Object.values(fieldMapping)
    .some((m) => m.source === 'last_service_usage.months');
  let lastOrderIdBh = '';
  let lastOrderNgay = '';
  let lastServiceKm = '';
  let lastServiceUsageMonths = '';

  if (prefetchedLatestOrder && !needsLastServiceMileage && !needsLastServiceUsageMonths) {
    lastOrderIdBh = prefetchedLatestOrder.id_bh;
    lastOrderNgay = prefetchedLatestOrder.ngay;
  } else if (needsOrder || needsLastServiceMileage || needsLastServiceUsageMonths) {
    const history = await getCustomerServiceHistory({ id: customer.id, so_dien_thoai: customer.so_dien_thoai });
    const latest = history[0];
    lastOrderIdBh = latest?.id_bh || '';
    lastOrderNgay = latest?.ngay || '';
    if (needsLastServiceMileage || needsLastServiceUsageMonths) {
      const latestSelectedService = history.find((order) => orderMatchesSelectedService(order, serviceValues));
      if (needsLastServiceMileage) {
        const km = Number(latestSelectedService?.so_km);
        lastServiceKm = Number.isFinite(km) && km > 0 ? String(km) : '';
      }
      if (needsLastServiceUsageMonths && latestSelectedService?.ngay) {
        lastServiceUsageMonths = String(monthsBetweenIso(latestSelectedService.ngay, toIsoDateInput(new Date())));
      }
    }
  }

  const out: Record<string, string> = {};
  for (const [key, mapping] of Object.entries(fieldMapping)) {
    switch (mapping.source) {
      case 'ho_va_ten':
        out[key] = customer.ho_va_ten || '';
        break;
      case 'bien_so_xe':
        out[key] = customer.bien_so_xe?.trim() || '';
        break;
      case 'dia_chi_hien_tai':
        out[key] = customer.dia_chi_hien_tai?.trim() || '';
        break;
      case 'selected_service.name':
        out[key] = selectedServiceName;
        break;
      case 'last_order.id_bh':
        out[key] = lastOrderIdBh;
        break;
      case 'last_order.ngay':
        out[key] = formatZbsDate(lastOrderNgay);
        break;
      case 'last_service.so_km':
        out[key] = lastServiceKm;
        break;
      case 'last_service_usage.months':
        out[key] = lastServiceUsageMonths;
        break;
      case 'static':
        out[key] = mapping.value || '';
        break;
      default:
        out[key] = '';
    }
    // Lưới an toàn: Zalo từ chối tham số dài quá 200 ký tự.
    out[key] = clampZnsParam(out[key]);
  }
  return out;
}

/** Render field_mapping cho nhiều khách hàng cùng lúc (dùng trước khi gửi hàng loạt). */
export async function renderTemplateDataForCustomers(
  customers: Array<{
    id: string;
    ho_va_ten: string;
    so_dien_thoai: string;
    bien_so_xe?: string | null;
    dia_chi_hien_tai?: string | null;
  }>,
  fieldMapping: Record<string, ZnsFieldMappingEntry>,
  serviceValues: string[] = [],
  selectedServiceName = ''
): Promise<RenderedRecipient[]> {
  const out: RenderedRecipient[] = [];
  const mappings = Object.values(fieldMapping);
  // Chỉ cần đơn gần nhất → lấy cho cả lô khách bằng 1 RPC, thay vì 1 sales_query (~570ms) mỗi khách.
  const onlyLatestOrder = mappings.some((m) => m.source.startsWith('last_order.'))
    && !mappings.some((m) => m.source === 'last_service.so_km' || m.source === 'last_service_usage.months');
  const latestOrders = new Map<string, { id_bh: string; ngay: string }>();
  if (onlyLatestOrder) {
    for (const ids of chunkArray(customers.map((c) => c.id), 100)) {
      const { data, error } = await supabase.rpc('customer_order_stats', { p_ids: ids });
      if (error) throw error;
      const stats = (data?.stats || {}) as Record<string, { latestIdBh?: string; latestNgay?: string }>;
      for (const id of ids) {
        latestOrders.set(id, { id_bh: stats[id]?.latestIdBh || '', ngay: stats[id]?.latestNgay || '' });
      }
    }
  }
  for (const chunk of chunkArray(customers, 20)) {
    const rendered = await Promise.all(
      chunk.map(async (c) => ({
        idempotency_key: buildIdempotencyKey(c.id, c.so_dien_thoai),
        khach_hang_id: c.id,
        phone: normalizeVnPhoneDigits(c.so_dien_thoai),
        template_data: await renderTemplateDataForCustomer(c, fieldMapping, serviceValues, selectedServiceName, latestOrders.get(c.id)),
      }))
    );
    out.push(...rendered);
  }
  return out;
}

export interface SendBatchResult {
  summary: { requested: number; sent: number; failed: number; skipped: number };
  results: Array<{ idempotency_key: string; status: ZnsLogStatus; error?: string }>;
}

/** Gửi 1 lô (≤30) người nhận qua Edge Function zns-send-batch. */
export async function sendZnsBatch(campaignId: string, recipients: RenderedRecipient[]): Promise<SendBatchResult> {
  const { data, error } = await supabase.functions.invoke('zns-send-batch', {
    body: { campaign_id: campaignId, recipients },
  });
  if (error) throw error;
  return data as SendBatchResult;
}

export { chunkArray };
