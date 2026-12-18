import { queryCustomers } from '../data/salesQueryData';
import { useRegisterPageRefresh } from '../context/PageRefreshContext';
import type { DailySalesSummary } from '../data/salesQueryData';
import { getErrorDetails, getReadErrorMessage, getSalesWriteErrorMessage, isAbortError } from '../lib/errorDetails';
import { useBranches } from '../hooks/useBranches';
import { salesAmount } from '../lib/salesAmount';
import { mergeSalesLineAmounts } from '../lib/salesLineSnapshot';
import {
  ArrowLeft,
  Building,
  Calendar,
  ChevronDown,
  Clock,
  Download,
  Edit2,
  Eye,
  FileText,
  Loader2,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  Upload,
  User,
  Users,
  Wrench,
  X
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import Pagination from '../components/Pagination';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/toast';
import type { KhachHang } from '../data/customerData';
import { isDuplicateCustomerError, parseDuplicateCustomerId, upsertCustomer } from '../data/customerData';
import type { ThuChi } from '../data/financialData';
import { getTransactionByOrderId, upsertTransaction } from '../data/financialData';
import type { NhanSu } from '../data/personnelData';
import { getPersonnel } from '../data/personnelData';
import { isQuanLyViTri } from '../data/viewPermissions';
import type { SalesCardCT } from '../data/salesCardCTData';
import { syncInventoryExportFromSalesOrder } from '../data/inventoryData';
import { getServices } from '../data/serviceData';
import type { SalesCard, SalesCardFormData } from '../data/salesCardData';
import { 
  bulkUpsertSalesCards,
  buildServiceNameLookup,
  deleteSalesCard, 
  findServiceForOrderDetailLine,
  getSalesCardByReference,
  getNextSalesCardCode, 
  getSalesCardsForExport,
  getSalesCardsPaginated,
  looksLikeOpaqueServiceCode,
  normalizeSalesCards,
  resolveServiceDisplayName,
  resolveServiceNameForDetail,
  saveSalesOrder,
  validateSalesOrderBranch,
} from '../data/salesCardData';
import { computeChanges, saveEditHistory } from '../data/salesCardHistoryData';
import { reviewSalesOrderDuplicatePair } from '../data/reportData';
import { queueOrderMessage } from '../data/znsOrderMessageData';
import type { DichVu } from '../data/serviceData';
import { supabase } from '../lib/supabase';
import { preferCustomerLinkKey } from '../lib/customerOrderLink';
import { isTargetedVehicleSearch } from '../lib/shortNumericSearch';
import { resolveCustomerBranch, resolveOrderBranchFromCard } from '../constants/customerBranches';
import { formatLocalIsoDate, formatTime24h, parseExcelDateValue } from '../utils/datetimeFormat';
import { getSalesOrderBranchError } from '../utils/salesOrderBranch';

const SalesCardFormModal = React.lazy(() => import('../components/SalesCardFormModal'));

type ServiceLineItem = { id: string; ten_dich_vu: string; gia_ban: number; gia_von: number; so_luong: number; chi_phi: number };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function getCustomerForOrderQueue(customerRef: string | null | undefined): Promise<Pick<KhachHang, 'ho_va_ten' | 'so_dien_thoai'> | null> {
  const ref = customerRef?.trim();
  if (!ref) return null;
  const column = UUID_PATTERN.test(ref) ? 'id' : 'ma_khach_hang';
  const { data, error } = await supabase
    .from('khach_hang')
    .select('ho_va_ten, so_dien_thoai')
    .eq(column, ref)
    .maybeSingle();

  if (error) throw error;
  return data as Pick<KhachHang, 'ho_va_ten' | 'so_dien_thoai'> | null;
}

function mergeServiceLineItems(
  ctRows: Array<{
    id?: string;
    dich_vu_id?: string | null;
    san_pham_vat_tu_id?: string | null;
    ten_dich_vu?: string | null;
    san_pham?: string | null;
    gia_ban?: number | null;
    gia_von?: number | null;
    so_luong?: number | null;
    thanh_tien?: number | null;
    chi_phi?: number | null;
    co_so?: string | null;
  }>,
  services: DichVu[],
  serviceLookup: ReturnType<typeof buildServiceNameLookup>
): ServiceLineItem[] {
  const merged = new Map<string, ServiceLineItem>();

  for (const ct of ctRows) {
    const raw = (ct.ten_dich_vu || ct.san_pham || '').trim();
    const masterService = findServiceForOrderDetailLine(ct, services, serviceLookup);
    const displayName =
      masterService?.ten_dich_vu ||
      (raw && !looksLikeOpaqueServiceCode(raw)
        ? raw
        : resolveServiceNameForDetail(raw, ct.gia_ban, ct.co_so, serviceLookup, services));
    const serviceId = masterService?.id || ct.dich_vu_id || ct.san_pham_vat_tu_id || raw || displayName;
    if (!serviceId) continue;

    const existing = merged.get(serviceId);
    merged.set(serviceId, {
      id: serviceId,
      ten_dich_vu: existing?.ten_dich_vu || displayName,
      ...mergeSalesLineAmounts(existing ? [existing, ct] : [ct]),
    });
  }

  return Array.from(merged.values());
}

function upsertCustomerInList(prev: KhachHang[], customer: KhachHang): KhachHang[] {
  const exists = prev.some(
    (c) =>
      (customer.id && c.id === customer.id) ||
      (customer.ma_khach_hang && c.ma_khach_hang === customer.ma_khach_hang)
  );
  return exists ? prev : [customer, ...prev];
}

function toLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Tuần hiện tại (T2 → CN, local). */
function currentWeekBounds(now = new Date()): { start: string; end: string } {
  const day = now.getDay(); // 0=CN … 6=T7
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + mondayOffset);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  return { start: toLocalIsoDate(start), end: toLocalIsoDate(end) };
}

/** Tháng hiện tại — phạm vi tải mặc định (vẫn giới hạn để tránh timeout quét toàn DB). */
function currentMonthBounds(now = new Date()): { start: string; end: string; monthValue: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const monthValue = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return { start: toLocalIsoDate(start), end: toLocalIsoDate(end), monthValue };
}

const SalesCardManagementPage: React.FC = () => {
  const branches = useBranches();
  const { nhanVien, isAdmin, isTechnician, canManageOrders, canViewRevenue, canUseDataFilters } = useAuth();
  const isQuanLy = isQuanLyViTri(nhanVien?.vi_tri);
  const canEditSalesCard = useCallback(
    (card: SalesCard) => (isAdmin || isQuanLy) || (!isTechnician && canManageOrders && !card.thu_chi),
    [isAdmin, isQuanLy, isTechnician, canManageOrders]
  );
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [salesCards, setSalesCards] = useState<SalesCard[]>([]);
  const [customers, setCustomers] = useState<KhachHang[]>([]);
  const [personnel, setPersonnel] = useState<NhanSu[]>([]);
  const [services, setServices] = useState<DichVu[]>([]);

  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const location = useLocation();
  const orderRefFromQuery = useMemo(
    () => new URLSearchParams(location.search).get('don')?.trim() || '',
    [location.search]
  );

  // Pagination states
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalCount, setTotalCount] = useState(0);
  const [totalAmount, setTotalAmount] = useState(0);
  const [totalCustomers, setTotalCustomers] = useState(0);
  const [newCustomersCount, setNewCustomersCount] = useState(0);
  const [returningCustomersCount, setReturningCustomersCount] = useState(0);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isReadOnlyModal, setIsReadOnlyModal] = useState(false);
  const [editingCard, setEditingCard] = useState<SalesCard | null>(null);
  const [formData, setFormData] = useState<SalesCardFormData>({});

  // Date filtering — mặc định tháng hiện tại để tránh quét toàn DB (timeout 57014)
  const [startDate, setStartDate] = useState(() => currentMonthBounds().start);
  const [endDate, setEndDate] = useState(() => currentMonthBounds().end);
  const [selectedMonth, setSelectedMonth] = useState(() => currentMonthBounds().monthValue);
  const [selectedStaff, setSelectedStaff] = useState('');
  const [selectedBranch, setSelectedBranch] = useState('');
  const [selectedService, setSelectedService] = useState('');
  const [exportingExcel, setExportingExcel] = useState(false);

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 500);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const hasLoadedRefData = React.useRef(false);

  const loadReferenceData = useCallback(async () => {
    if (hasLoadedRefData.current) return;
    hasLoadedRefData.current = true;
    try {
      const persData = await getPersonnel();
      setPersonnel(persData);
    } catch (error) {
      hasLoadedRefData.current = false;
      console.error('Error loading reference data:', error);
    }

  }, []);

  /** Tải lại danh sách dịch vụ từ DB (sau khi sửa trang /dich-vu). */
  const reloadServices = useCallback(async (): Promise<DichVu[]> => {
    try {
      const servData = await getServices();
      setServices(servData);
      return servData;
    } catch (error) {
      console.error('Error reloading services:', error);
      return [];
    }
  }, []);

  useEffect(() => {
    if ((isModalOpen || canUseDataFilters) && services.length === 0) void reloadServices();
  }, [isModalOpen, canUseDataFilters, services.length, reloadServices]);

  const serviceFilterOptions = useMemo(() => {
    const byName = new Map<string, DichVu>();
    for (const service of services) {
      const name = service.ten_dich_vu?.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!byName.has(key)) byName.set(key, service);
    }
    return [...byName.values()].sort((a, b) =>
      a.ten_dich_vu.localeCompare(b.ten_dich_vu, 'vi', { sensitivity: 'base' }),
    );
  }, [services]);

  const salesRequest = useRef(0);
  const salesAbort = useRef<AbortController | null>(null);
  const [dailySummaries, setDailySummaries] = useState<Record<string, DailySalesSummary>>({});

  const loadSalesCards = useCallback(async () => {
    const request = ++salesRequest.current;
    salesAbort.current?.abort();
    const controller = new AbortController();
    salesAbort.current = controller;
    try {
      setLoading(true);
      const staffFilter = isAdmin && selectedStaff ? selectedStaff : undefined;
      const branchFilter = isAdmin && selectedBranch ? selectedBranch : undefined;
      const serviceFilter = canUseDataFilters && selectedService ? selectedService : undefined;
      const rawSearch = debouncedSearch.trim();
      // Technicians normally cannot use free-text filters, but short plate/code
      // suffixes use a bounded fast path and must still be searchable.
      const search = canUseDataFilters || isTargetedVehicleSearch(rawSearch) ? rawSearch : '';
      // Plate/code suffixes (e.g. "37435") use a bounded fast path. Keep the
      // default month window for browsing, but do not hide matching orders
      // outside that window when the user is looking up a vehicle identifier.
      const ignoreDateRange = isTargetedVehicleSearch(search);
      const dateStart = ignoreDateRange ? undefined : (startDate || undefined);
      const dateEnd = ignoreDateRange ? undefined : (endDate || undefined);

      const cardsResult = await getSalesCardsPaginated(
        currentPage,
        pageSize,
        search,
        dateStart,
        dateEnd,
        staffFilter,
        branchFilter,
        serviceFilter,
        controller.signal
      );

      if (request !== salesRequest.current) return;
      setSalesCards(cardsResult.data);
      setTotalCount(cardsResult.totalCount);

      setTotalAmount(cardsResult.summary.totalAmount);
      setTotalCustomers(cardsResult.summary.totalCustomers);
      setNewCustomersCount(cardsResult.summary.newCustomersCount);
      setReturningCustomersCount(cardsResult.summary.returningCustomersCount);
      setDailySummaries(Object.fromEntries(cardsResult.groupedSummary.map(d => [d.date, d])));
    } catch (error) {
      if (request !== salesRequest.current) return;
      // A superseded/unmounted request is normal during debounce, tab changes,
      // and navigation. It must not clear the last successful result or toast.
      if (controller.signal.aborted || isAbortError(error)) return;
      setSalesCards([]);
      setTotalCount(0);
      setTotalAmount(0);
      setTotalCustomers(0);
      setNewCustomersCount(0);
      setReturningCustomersCount(0);
      setDailySummaries({});
      console.error('Error loading sales cards:', error);
      showToast(
        getReadErrorMessage(error, 'Không tải được danh sách phiếu bán hàng. Vui lòng thử lại.'),
        'error'
      );
    } finally {
      if (request === salesRequest.current) setLoading(false);
    }
  }, [currentPage, pageSize, debouncedSearch, startDate, endDate, selectedStaff, selectedBranch, selectedService, isAdmin, canUseDataFilters, showToast]);

  /** Tải lại danh sách + tính lại thẻ tổng hợp sau khi dữ liệu bị thay đổi. */
  const reloadAfterMutation = useCallback(async () => {
    await loadSalesCards();
  }, [loadSalesCards]);

  const loadData = useCallback(async () => {
    loadReferenceData(); // Non-blocking background load for dropdowns
    await loadSalesCards();
  }, [loadReferenceData, loadSalesCards]);

  useRegisterPageRefresh(loadData);

  useEffect(() => { void loadReferenceData(); }, [loadReferenceData]);
  useEffect(() => {
    void loadSalesCards();
    const requestRef = salesRequest;
    const abortRef = salesAbort;
    return () => { requestRef.current++; abortRef.current?.abort(); };
  }, [loadSalesCards]);

  const searchCustomersForForm = useCallback(async (search: string, signal: AbortSignal) => {
    const result = await queryCustomers({ p_search: search }, 1, 50, signal);
    if (signal.aborted) return [];
    setCustomers(previous => Array.from(new Map([...previous, ...result.data].map(c => [c.id, c])).values()));
    return result.data.map(c => ({
      value: c.ma_khach_hang || c.id,
      label: [c.ho_va_ten || 'Chưa có tên', !isTechnician && c.so_dien_thoai, c.bien_so_xe].filter(Boolean).join(' - '),
      searchKey: [c.ho_va_ten, !isTechnician && c.so_dien_thoai, c.bien_so_xe].filter(Boolean).join(' '),
    }));
  }, [isTechnician]);

  const summaryLoading = loading;

  /**
   * Vá dữ liệu cũ thiếu id_bh: việc bảo trì, không phải dữ liệu hiển thị.
   * Hoãn tới lúc trình duyệt rảnh để không tranh kết nối với lượt tải danh sách.
   */
  useEffect(() => {
    if (!isAdmin) return;
    const run = () => {
      normalizeSalesCards().catch(err => console.error("Error normalizing sales cards:", err));
    };
    const idle = window.requestIdleCallback;
    if (typeof idle === 'function') {
      const handle = idle(run, { timeout: 10000 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(run, 3000);
    return () => clearTimeout(timer);
  }, [isAdmin]);

  // Loại bỏ phiếu trùng id (tránh cảnh báo React key trùng).
  const displayItems = useMemo(() => {
    const seen = new Set<string>();
    return salesCards.filter((card) => {
      if (!card.id || seen.has(card.id)) return false;
      seen.add(card.id);
      return true;
    });
  }, [salesCards]);
  const groupedSales = useMemo(() => {
    const groups = new Map<string, { date: string; items: SalesCard[] }>();
    for (const card of displayItems) {
      if (!groups.has(card.ngay)) groups.set(card.ngay, { date: card.ngay, items: [] });
      groups.get(card.ngay)!.items.push(card);
    }
    return [...groups.values()].sort((a, b) => b.date.localeCompare(a.date)).map(group => ({
      ...group,
      totalAmount: dailySummaries[group.date]?.totalAmount ?? 0,
      totalCount: dailySummaries[group.date]?.totalCount ?? 0,
      totalCustomers: dailySummaries[group.date]?.totalCustomers ?? 0,
      newCustomersCount: dailySummaries[group.date]?.newCustomersCount ?? 0,
      returningCustomersCount: dailySummaries[group.date]?.returningCustomersCount ?? 0,
      latestTime: dailySummaries[group.date]?.latestTime ?? '',
    }));
  }, [displayItems, dailySummaries]);

  const salesCardOrdinalById = useMemo(
    () => {
      const ordinals = new Map<string, number>();
      let ordinal = (currentPage - 1) * pageSize;
      for (const group of groupedSales) {
        for (const card of group.items) {
          ordinals.set(card.id, ++ordinal);
        }
      }
      return ordinals;
    },
    [groupedSales, currentPage, pageSize]
  );
  const salesTableColCount = (canViewRevenue ? 13 : 12) - (isTechnician ? 1 : 0);

  // Danh sách phiếu hiện ngay, thẻ tổng hợp chạy nền — báo cho người dùng biết đang tính.
  const summarySpinner = summaryLoading
    ? <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground shrink-0" />
    : null;

  const [isSyncingServiceNames, setIsSyncingServiceNames] = useState(false);

  const fetchAllRows = async <T extends Record<string, unknown>>(
    table: 'the_ban_hang_ct' | 'the_ban_hang',
    select: string,
    pageSize = 1000
  ): Promise<T[]> => {
    const out: T[] = [];
    let from = 0;
    for (;;) {
      const { data, error } = await supabase
        .from(table)
        .select(select)
        .range(from, from + pageSize - 1);
      if (error) throw error;
      const batch = ((data || []) as unknown) as T[];
      out.push(...batch);
      if (batch.length < pageSize) break;
      from += pageSize;
    }
    return out;
  };

  // Đồng bộ toàn DB: san_pham / dich_vu_id khớp dich_vu.id_dich_vu -> ten_dich_vu (query trực tiếp DB)
  const handleSyncServiceNames = async () => {
    if (!isAdmin) {
      showToast('Bạn không có quyền thực hiện thao tác này.', 'error');
      return;
    }

    const ok = window.confirm(
      'Đồng bộ TOÀN BỘ dữ liệu dịch vụ trong database (đối chiếu theo cột dich_vu.id_dich_vu):\n\n' +
        '• the_ban_hang_ct.san_pham: nếu khớp dich_vu.id_dich_vu → ghi thành ten_dich_vu.\n' +
        '• the_ban_hang.dich_vu_id: tương tự (phiếu không có chi tiết).\n\n' +
        'Tiếp tục?'
    );
    if (!ok) return;

    try {
      setIsSyncingServiceNames(true);

      const ctRows = await fetchAllRows<{
        id: string;
        san_pham: string | null;
        gia_ban: number | null;
        co_so: string | null;
      }>('the_ban_hang_ct', 'id, san_pham, gia_ban, co_so');
      const headerRows = await fetchAllRows<{ id: string; dich_vu_id: string | null }>('the_ban_hang', 'id, dich_vu_id');

      const allServices = await getServices();
      const codeToName = buildServiceNameLookup(allServices);

      const rowsToUpdateCt: { id: string; san_pham: string }[] = [];
      for (const row of ctRows) {
        const sp = row.san_pham;
        if (!sp) continue;
        const newName = resolveServiceNameForDetail(sp, row.gia_ban, row.co_so, codeToName, allServices);
        if (newName && newName !== sp) rowsToUpdateCt.push({ id: row.id, san_pham: newName });
      }

      const rowsToUpdateHeader: { id: string; dich_vu_id: string }[] = [];
      for (const row of headerRows) {
        const dv = row.dich_vu_id;
        if (!dv) continue;
        const newName = resolveServiceDisplayName(dv, codeToName);
        if (newName && newName !== dv) rowsToUpdateHeader.push({ id: row.id, dich_vu_id: newName });
      }

      if (rowsToUpdateCt.length === 0 && rowsToUpdateHeader.length === 0) {
        showToast('Không có bản ghi nào cần đồng bộ tên dịch vụ.', 'info');
        return;
      }

      const runBatchedUpdates = async (
        table: 'the_ban_hang_ct' | 'the_ban_hang',
        rows: { id: string; patch: Record<string, string> }[],
        concurrency = 25
      ) => {
        let ok = 0;
        let fail = 0;
        for (let i = 0; i < rows.length; i += concurrency) {
          const chunk = rows.slice(i, i + concurrency);
          const results = await Promise.allSettled(
            chunk.map(r => supabase.from(table).update(r.patch).eq('id', r.id))
          );
          for (const res of results) {
            if (res.status === 'fulfilled' && !(res.value as { error?: unknown }).error) ok++;
            else fail++;
          }
        }
        return { ok, fail };
      };

      const ctRes = await runBatchedUpdates(
        'the_ban_hang_ct',
        rowsToUpdateCt.map(r => ({ id: r.id, patch: { san_pham: r.san_pham } }))
      );
      const hdrRes = await runBatchedUpdates(
        'the_ban_hang',
        rowsToUpdateHeader.map(r => ({ id: r.id, patch: { dich_vu_id: r.dich_vu_id } }))
      );

      const failedCount = ctRes.fail + hdrRes.fail;

      if (failedCount > 0) {
        showToast(
          `Đồng bộ: ${ctRes.ok}/${rowsToUpdateCt.length} chi tiết, ${hdrRes.ok}/${rowsToUpdateHeader.length} phiếu. Lỗi: ${failedCount}.`,
          'warning'
        );
      } else {
        showToast(
          `Đã đồng bộ xong: ${ctRes.ok} chi tiết (the_ban_hang_ct), ${hdrRes.ok} phiếu (the_ban_hang.dich_vu_id).`,
          'success'
        );
      }
      await reloadAfterMutation();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Không xác định';
      console.error('[SyncServiceNames] Lỗi:', err);
      showToast(`Lỗi đồng bộ tên dịch vụ: ${message}`, 'error');
    } finally {
      setIsSyncingServiceNames(false);
    }
  };

  // ---- AUTO-OPEN MODAL WHEN REDIRECTED FROM CUSTOMER PAGE ----
  // Use a ref to store the pending customer ID so it survives re-renders
  const pendingCustomerRef = React.useRef<string | null>(null);
  const pendingMaRef = React.useRef<string | null>(null);
  const pendingCustomerDataRef = React.useRef<KhachHang | null>(null);
  const pendingAutoOpenHandledRef = React.useRef(false);
  const [pendingNewCustomer, setPendingNewCustomer] = useState<KhachHang | null>(null);

  // Giải tỏa Mobile UI: Tính toán 10.000 customer string ở Parent 1 lần rồi share cho Modal
  const customerOptions = useMemo(() => {
    let list = customers;
    // Đảm bảo pendingNewCustomer không bị xoá mất khi loadReferenceData fetched xong từ DB
    if (
      pendingNewCustomer
      && !list.some(c =>
        (pendingNewCustomer.id && c.id === pendingNewCustomer.id)
        || (pendingNewCustomer.ma_khach_hang && c.ma_khach_hang === pendingNewCustomer.ma_khach_hang)
      )
    ) {
      list = [{ ...pendingNewCustomer, ho_va_ten: `${pendingNewCustomer.ho_va_ten}` } as KhachHang, ...list];
    }
    const rawOptions = list.map(c => {
      const searchParts = [c.ho_va_ten];
      if (!isTechnician && c.so_dien_thoai) searchParts.push(c.so_dien_thoai);
      if (c.bien_so_xe) searchParts.push(c.bien_so_xe);
      if (c.ma_khach_hang) searchParts.push(c.ma_khach_hang);

      return {
        value: c.ma_khach_hang || c.id,
        label: `${c.ho_va_ten}${!isTechnician && c.so_dien_thoai ? ` - ${c.so_dien_thoai}` : ''}`,
        searchKey: searchParts.join(' '),
        bien_so_xe: c.bien_so_xe || '',
        dia_chi_hien_tai: c.dia_chi_hien_tai || '',
      };
    });

    // Remove duplicates based on value (key) and customer id
    const uniqueOptions = [];
    const seenValues = new Set<string>();
    const seenIds = new Set<string>();
    for (const opt of rawOptions) {
      const customer = list.find((c) => (c.ma_khach_hang || c.id) === opt.value);
      const customerId = customer?.id || '';
      if (!opt.value || seenValues.has(opt.value) || (customerId && seenIds.has(customerId))) continue;
      seenValues.add(opt.value);
      if (customerId) seenIds.add(customerId);
      uniqueOptions.push(opt);
    }
    return uniqueOptions;
  }, [customers, pendingNewCustomer, isTechnician]);

  // Capture pending ID immediately on first render (before any async work)
  if (pendingCustomerRef.current === null) {
    const state = location.state as { pendingCustomerData?: KhachHang; pendingMaKhachHang?: string; pendingCustomerId?: string } | null;
    const pendingData = state?.pendingCustomerData;
    const id = pendingData
      ? (pendingData.ma_khach_hang || pendingData.id)
      : (state?.pendingMaKhachHang || state?.pendingCustomerId || sessionStorage.getItem('pendingCustomerId'));
    const ma = state?.pendingMaKhachHang || '';

    pendingCustomerRef.current = id || '';
    pendingMaRef.current = ma || '';
    pendingCustomerDataRef.current = pendingData || null;
    // Clear storage immediately (without re-triggering location change)
    if (id || pendingData) {
      sessionStorage.removeItem('pendingCustomerId');
      // Clear location.state via history API directly — does NOT trigger React Router re-render
      window.history.replaceState({}, '');
    }
  }

  // Mở form lập đơn ngay khi chuyển từ modal km — không chờ tải danh sách phiếu/khách hàng
  useEffect(() => {
    if (pendingAutoOpenHandledRef.current) return;

    const pendingId = pendingCustomerRef.current;
    const pendingMa = pendingMaRef.current;
    const pendingData = pendingCustomerDataRef.current;
    if (!pendingId && !pendingData) return;

    pendingAutoOpenHandledRef.current = true;
    pendingCustomerRef.current = '';
    pendingMaRef.current = '';
    pendingCustomerDataRef.current = null;

    void loadReferenceData();

    const injectCustomer = (customer: KhachHang) => {
      // Only the deferred-create form supplies a PENDING id; saved customers are just selected.
      setPendingNewCustomer(customer.id?.startsWith('PENDING-') ? customer : null);
      setCustomers((prev) => upsertCustomerInList(prev, customer));
    };

    const openFormForCustomer = async () => {
      try {
        const modalChunk = import('../components/SalesCardFormModal');

        let customer: KhachHang | null = pendingData ? (pendingData as KhachHang) : null;

        if (!customer && pendingId) {
          customer = customers.find((c) => {
            const optionValue = c.ma_khach_hang || c.id;
            return c.id === pendingId || c.ma_khach_hang === pendingId || optionValue === pendingId
              || (pendingMa && (c.ma_khach_hang === pendingMa || optionValue === pendingMa));
          }) || null;

          if (!customer) {
            const { data: fetchedCustomer } = await supabase
              .from('khach_hang')
              .select('id, ma_khach_hang, ho_va_ten, so_dien_thoai, so_km, bien_so_xe, dia_chi_hien_tai')
              .or(`id.eq.${pendingId}${pendingMa ? `,ma_khach_hang.eq.${pendingMa}` : ''}`)
              .limit(1)
              .maybeSingle();

            if (!fetchedCustomer) {
              console.warn('[Auto-open] Customer not found for id:', pendingId);
              return;
            }
            customer = fetchedCustomer as KhachHang;
          }
        }

        if (!customer) return;

        injectCustomer(customer);
        await modalChunk;

        setEditingCard(null);
        setIsReadOnlyModal(false);
        setFormData({
          ngay: new Date().toISOString().split('T')[0],
          gio: formatTime24h(new Date(), false),
          id_bh: '',
          khach_hang_id: preferCustomerLinkKey(customer),
          nhan_vien_id: nhanVien?.ho_ten || '',
          dich_vu_id: '',
          dich_vu_ids: [],
          ngay_nhac_thay_dau: '',
          co_so_khach: customer.dia_chi_hien_tai?.trim() || '',
        });
        setIsModalOpen(true);

        void getNextSalesCardCode().then((code) => {
          setFormData((prev) => ({ ...prev, id_bh: code }));
        });
      } catch (err) {
        console.error('[CRITICAL] Error auto-opening form:', err);
      }
    };

    void openFormForCustomer();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleOpenModal = async (card?: SalesCard) => {
    if (!canManageOrders) {
      if (card) {
        handleViewCard(card);
      } else {
        showToast('Bạn không có quyền lập đơn hàng.', 'error');
      }
      return;
    }

    if (card && isTechnician) {
      showToast('Kỹ thuật viên không được phép sửa phiếu bán hàng.', 'error');
      handleViewCard(card);
      return;
    }

    if (card && card.thu_chi && !isAdmin && !isQuanLy) {
      showToast('Đơn hàng đã thu tiền, không thể chỉnh sửa.', 'warning');
      handleViewCard(card);
      return;
    }
    setIsReadOnlyModal(false);
    const freshServices = await reloadServices();
    const freshLookup = buildServiceNameLookup(freshServices);

    if (card) {
      setEditingCard(card);

      let mappedKhId = card.khach_hang_id;
      if (mappedKhId) {
        let c = customers.find(x => x.id === mappedKhId || x.ma_khach_hang === mappedKhId);
        if (!c && card.khach_hang) {
          c = {
            id: mappedKhId.length === 36 ? mappedKhId : '',
            ma_khach_hang: card.khach_hang.ma_khach_hang || (mappedKhId.length !== 36 ? mappedKhId : ''),
            ho_va_ten: card.khach_hang.ho_va_ten || 'Khách hàng',
            so_dien_thoai: card.khach_hang.so_dien_thoai || '',
            bien_so_xe: card.khach_hang.bien_so_xe || '',
          } as KhachHang;
          setCustomers((prev) => upsertCustomerInList(prev, c!));
        }
        if (c) mappedKhId = c.ma_khach_hang || c.id;
      }

      const mappedServiceItems = mergeServiceLineItems(
        card.the_ban_hang_ct || [],
        freshServices,
        freshLookup
      );
      const mappedIds = mappedServiceItems.map((item) => item.id);

      setFormData({
        ...card,
        khach_hang_id: mappedKhId,
        dich_vu_ids: mappedIds,
        service_items: mappedServiceItems,
        co_so_khach: resolveOrderBranchFromCard(card),
      });
    } else {
      setEditingCard(null);

      const nextCode = await getNextSalesCardCode();

      setFormData({
        ngay: new Date().toISOString().split('T')[0],
        gio: formatTime24h(new Date(), false),
        id_bh: nextCode,
        khach_hang_id: '',
        nhan_vien_id: nhanVien?.ho_ten || '',
        dich_vu_id: '',
        dich_vu_ids: [],
        ngay_nhac_thay_dau: ''
      });
    }
    setIsModalOpen(true);
  };

  const modalRequest = useRef(0);
  const modalAbort = useRef<AbortController | null>(null);
  useEffect(() => () => {
    modalRequest.current++;
    modalAbort.current?.abort();
  }, []);
  const handleViewCard = async (selected: SalesCard) => {
    const request = ++modalRequest.current;
    modalAbort.current?.abort();
    const controller = new AbortController();
    modalAbort.current = controller;
    let card: SalesCard | null;
    try {
      card = await getSalesCardByReference(selected.id, controller.signal);
    } catch (error) {
      if (request === modalRequest.current && !controller.signal.aborted && !isAbortError(error)) {
        showToast(getReadErrorMessage(error, 'Không tải được phiếu bán hàng.'), 'error');
      }
      return;
    }
    if (request !== modalRequest.current || controller.signal.aborted) return;
    if (!card) { showToast('Phiếu bán hàng không còn tồn tại.', 'error'); return; }
    setIsReadOnlyModal(true);

    const freshServices = await reloadServices();
    if (request !== modalRequest.current || controller.signal.aborted) return;
    setEditingCard(card);
    const freshLookup = buildServiceNameLookup(freshServices);

    let mappedKhId = card.khach_hang_id;
    if (mappedKhId) {
      let c = customers.find(x => x.id === mappedKhId || x.ma_khach_hang === mappedKhId);
      if (!c && card.khach_hang) {
        c = {
          id: mappedKhId.length === 36 ? mappedKhId : '',
          ma_khach_hang: card.khach_hang.ma_khach_hang || (mappedKhId.length !== 36 ? mappedKhId : ''),
          ho_va_ten: card.khach_hang.ho_va_ten || 'Khách hàng',
          so_dien_thoai: card.khach_hang.so_dien_thoai || '',
          bien_so_xe: card.khach_hang.bien_so_xe || '',
        } as KhachHang;
        setCustomers((prev) => upsertCustomerInList(prev, c!));
      }
      if (c) mappedKhId = c.ma_khach_hang || c.id;
    }

    const mappedServiceItems = mergeServiceLineItems(
      card.the_ban_hang_ct || [],
      freshServices,
      freshLookup
    );
    const mappedIds = mappedServiceItems.map((item) => item.id);

    setFormData({
      ...card,
      khach_hang_id: mappedKhId,
      dich_vu_ids: mappedIds,
      service_items: mappedServiceItems,
      co_so_khach: resolveOrderBranchFromCard(card),
    });
    setIsModalOpen(true);
  };

  const handleViewCardRef = React.useRef(handleViewCard);
  handleViewCardRef.current = handleViewCard;
  const openedOrderRef = React.useRef('');

  useEffect(() => {
    if (!orderRefFromQuery) {
      openedOrderRef.current = '';
      return;
    }
    if (openedOrderRef.current === orderRefFromQuery) return;

    let cancelled = false;
    const openLinkedOrder = async () => {
      try {
        await Promise.all([
          loadReferenceData(),
          import('../components/SalesCardFormModal'),
        ]);
        const card = await getSalesCardByReference(orderRefFromQuery);
        if (cancelled) return;
        if (!card) {
          showToast(`Không tìm thấy phiếu ${orderRefFromQuery}.`, 'error');
          return;
        }
        openedOrderRef.current = orderRefFromQuery;
        await handleViewCardRef.current(card);
      } catch (error) {
        console.error('Không thể mở phiếu từ trang rà soát:', error);
        if (!cancelled) showToast('Không thể mở phiếu bán hàng. Vui lòng thử lại.', 'error');
      }
    };

    void openLinkedOrder();
    return () => {
      cancelled = true;
    };
  }, [loadReferenceData, orderRefFromQuery, showToast]);

  const handleCloseModal = () => {
    modalRequest.current++;
    modalAbort.current?.abort();
    setIsModalOpen(false);
    setIsReadOnlyModal(false);
    setEditingCard(null);
    setFormData({});
    setPendingNewCustomer(null);
    if (orderRefFromQuery) {
      openedOrderRef.current = '';
      navigate(location.pathname, { replace: true });
    }
  };

  const submitLock = useRef(false);
  const handleSubmit = async (formDataHeader: SalesCardFormData, reviewedDuplicateIds: string[] = []) => {
    if (submitLock.current) return;
    submitLock.current = true;
    try {
      if (isTechnician && editingCard) throw new Error('Thợ không được sửa đơn đã lưu. Vui lòng báo admin sửa lại.');
      if (!canManageOrders) {
        showToast('Bạn không có quyền lập hoặc sửa đơn hàng.', 'error');
        return;
      }
      // Exclude all virtual/joined fields that don't exist in the database
      const { dich_vu_ids, co_so_khach } = formDataHeader;
      const cleanData = { ...formDataHeader };
      for (const key of ['khach_hang', 'nhan_su', 'nhan_su_list', 'dich_vu', 'dich_vu_ids', 'service_items', 'the_ban_hang_ct', 'thu_chi', 'co_so_khach'] as const) {
        delete cleanData[key];
      }

      const selectedRef = String(cleanData.khach_hang_id || '').trim();
      const embeddedCustomer = formDataHeader.khach_hang;
      const findCustomer = (ref: string) => customers.find(
        (c) => c.id === ref || c.ma_khach_hang === ref
      ) || (embeddedCustomer && (embeddedCustomer.id === ref || embeddedCustomer.ma_khach_hang === ref)
        ? embeddedCustomer
        : undefined);

      const foundForBranch = selectedRef ? findCustomer(selectedRef) : undefined;
      const orderBranch =
        resolveCustomerBranch(co_so_khach) ||
        resolveCustomerBranch(foundForBranch?.dia_chi_hien_tai);
      if (!orderBranch) {
        showToast('Vui lòng chọn cơ sở trước khi lập phiếu.', 'error');
        return;
      }

      const accessError = getSalesOrderBranchError(
        nhanVien?.co_so, isAdmin, orderBranch, resolveCustomerBranch(foundForBranch?.dia_chi_hien_tai),
        cleanData.nhan_vien_id, personnel,
      );
      if (accessError) {
        showToast(accessError, 'error');
        return;
      }
      cleanData.co_so = orderBranch;

      // Extract the name from the existing customers if ten_khach_hang is implicitly null
      if (!cleanData.ten_khach_hang && selectedRef) {
        const foundCustomer = findCustomer(selectedRef);
        if (foundCustomer && foundCustomer.ho_va_ten) {
          cleanData.ten_khach_hang = foundCustomer.ho_va_ten;
        }
      }

      // Resolve link key. Technician RPC looks up by id OR ma — prefer real UUID when present.
      const linkCustomerKey = (customer: Pick<Partial<KhachHang>, 'id' | 'ma_khach_hang'>) => {
        const id = String(customer.id || '').trim();
        if (isTechnician && UUID_PATTERN.test(id)) return id;
        return preferCustomerLinkKey(customer);
      };

      if (selectedRef) {
        const found = findCustomer(selectedRef);
        if (found) {
          cleanData.khach_hang_id = linkCustomerKey(found);
          if (!cleanData.ten_khach_hang) cleanData.ten_khach_hang = found.ho_va_ten;
          if (!cleanData.so_dien_thoai) cleanData.so_dien_thoai = found.so_dien_thoai;
          if (!isTechnician && !(found.dia_chi_hien_tai || '').trim() && found.id && UUID_PATTERN.test(found.id)) {
            void upsertCustomer({ id: found.id, dia_chi_hien_tai: orderBranch }).catch((err) => {
              console.error('Lỗi khi lưu cơ sở khách hàng:', err);
            });
            setCustomers((prev) =>
              prev.map((c) =>
                c.id === found.id || c.ma_khach_hang === found.ma_khach_hang
                  ? { ...c, dia_chi_hien_tai: orderBranch }
                  : c
              )
            );
          }
        }
      }

      // Sanitize date fields to avoid "invalid input syntax for type date" error in Supabase
      if (cleanData.ngay_nhac_thay_dau === '') cleanData.ngay_nhac_thay_dau = null;

      // Deferred / recovered pending customer: must exist in DB before technician order RPC.
      const pendingCandidate =
        (pendingNewCustomer
          && (cleanData.khach_hang_id === pendingNewCustomer.ma_khach_hang
            || cleanData.khach_hang_id === pendingNewCustomer.id
            || selectedRef === pendingNewCustomer.ma_khach_hang
            || selectedRef === pendingNewCustomer.id)
          ? pendingNewCustomer
          : null)
        || (embeddedCustomer?.id?.startsWith('PENDING-') ? embeddedCustomer : null)
        || customers.find((c) =>
          c.id?.startsWith('PENDING-')
          && (c.id === cleanData.khach_hang_id || c.ma_khach_hang === cleanData.khach_hang_id || c.id === selectedRef || c.ma_khach_hang === selectedRef)
        )
        || (String(cleanData.khach_hang_id || '').startsWith('PENDING-')
          ? { id: cleanData.khach_hang_id, ho_va_ten: cleanData.ten_khach_hang, so_dien_thoai: cleanData.so_dien_thoai } as KhachHang
          : null);

      if (pendingCandidate) {
        const dataToSave: Partial<KhachHang> = {
          ...pendingCandidate,
          ...(orderBranch ? { dia_chi_hien_tai: orderBranch } : {}),
        };
        if (!dataToSave.id || !UUID_PATTERN.test(dataToSave.id)) {
          delete dataToSave.id;
        }
        if (!dataToSave.nhan_vien_id) {
          dataToSave.nhan_vien_id = cleanData.nhan_vien_id || nhanVien?.ho_ten || '';
        }
        if (!dataToSave.ho_va_ten?.trim()) {
          showToast('Thiếu tên khách hàng. Vui lòng chọn lại khách hoặc lưu khách trước.', 'error');
          return;
        }
        try {
          const savedCustomer = await upsertCustomer(dataToSave);
          cleanData.khach_hang_id = linkCustomerKey(savedCustomer);
          cleanData.ten_khach_hang = savedCustomer.ho_va_ten || cleanData.ten_khach_hang;
          if (!cleanData.so_dien_thoai) cleanData.so_dien_thoai = savedCustomer.so_dien_thoai;
          setPendingNewCustomer(null);
          setCustomers(prev => upsertCustomerInList(
            prev.map(c =>
              (pendingCandidate.id && c.id === pendingCandidate.id)
              || (pendingCandidate.ma_khach_hang && c.ma_khach_hang === pendingCandidate.ma_khach_hang)
                ? { ...savedCustomer }
                : c
            ),
            savedCustomer,
          ));
        } catch (cause) {
          const err = getErrorDetails(cause);
          // Trùng SĐT+biển: RPC save đơn tìm được theo UUID (SECURITY DEFINER),
          // kể cả khi KTV không đọc được hồ sơ qua RLS.
          const existingId = parseDuplicateCustomerId(cause) || parseDuplicateCustomerId(err);
          if (existingId) {
            cleanData.khach_hang_id = existingId;
            cleanData.ten_khach_hang = pendingCandidate.ho_va_ten || cleanData.ten_khach_hang;
            if (!cleanData.so_dien_thoai) cleanData.so_dien_thoai = pendingCandidate.so_dien_thoai;
            setPendingNewCustomer(null);
          } else if (err?.code === '42501' || isDuplicateCustomerError(cause) || isDuplicateCustomerError(err)) {
            // Không gửi PENDING-/KH- chưa tồn tại: create_technician_sales_order sẽ báo "Không tìm thấy khách".
            showToast('Không lưu được khách hàng mới. Chọn lại khách đã có hoặc thử lưu khách trước.', 'error');
            return;
          } else {
            throw err;
          }
        }
      }

      if (!String(cleanData.khach_hang_id || '').trim() || String(cleanData.khach_hang_id).startsWith('PENDING-')) {
        showToast('Không tìm thấy khách hàng. Vui lòng chọn lại khách.', 'error');
        return;
      }

      // Validate against the current server session after customer id is real.
      await validateSalesOrderBranch(orderBranch, cleanData.nhan_vien_id, cleanData.khach_hang_id);

      // Set the first service as the primary ID for the master record
      if (dich_vu_ids && dich_vu_ids.length > 0) {
        cleanData.dich_vu_id = dich_vu_ids[0];
      }

      // Prefer service_items (already merged by service id) and drop duplicate
      // dich_vu_ids so one selected service cannot insert two identical CT rows.
      const lineItems = Array.from(
        new Map(
          (formDataHeader.service_items?.length
            ? formDataHeader.service_items
            : (dich_vu_ids || []).map((sId) => {
                const service = services.find((s) => s.id === sId);
                return {
                  id: sId,
                  ten_dich_vu: service?.ten_dich_vu || 'Dịch vụ',
                  gia_ban: service?.gia_ban ?? 0,
                  gia_von: service?.gia_nhap ?? 0,
                  so_luong: 1,
                  chi_phi: 0,
                };
              })
          ).map((item) => [item.id, item])
        ).values()
      );
      if (lineItems.length === 0) {
        showToast('Vui lòng chọn ít nhất một dịch vụ trước khi lưu phiếu.', 'error');
        return;
      }

      if (isTechnician) {
        const details = lineItems.map((item) => ({
          san_pham: item.ten_dich_vu || 'Dịch vụ',
          gia_ban: item.gia_ban ?? 0,
          gia_von: item.gia_von ?? 0,
          so_luong: item.so_luong ?? 1,
          chi_phi: item.chi_phi ?? 0,
        }));
        // One server transaction seals the header, details and payment together.
        const { data, error } = await supabase.rpc('create_technician_sales_order', { p_header: cleanData, p_details: details });
        if (error) throw error;
        const saved = data as SalesCard;
        try {
          await syncInventoryExportFromSalesOrder({ orderId: saved.id, orderCode: saved.id_bh,
            ngay: saved.ngay, gio: saved.gio || '00:00', coSo: orderBranch,
            nguoiThucHien: nhanVien?.ho_ten || 'Hệ thống',
            lines: details.map(item => ({ ten_mat_hang: item.san_pham, so_luong: item.so_luong, gia: item.gia_von })) });
        } catch (inventoryError) {
          console.error('Không đồng bộ được xuất kho cho đơn đã lưu:', inventoryError);
          showToast('Đơn đã lưu. Báo admin kiểm tra phần đồng bộ xuất kho.', 'error');
        }
        handleCloseModal();
        showToast('Lập phiếu bán hàng thành công!', 'success');
        if (currentPage !== 1) setCurrentPage(1); else await loadSalesCards();
        return;
      }

      // Keep saved order prices/costs when editing; catalog changes apply to new items.
      const orderRef = cleanData.id_bh || cleanData.id || null;
      const detailRecords: Partial<SalesCardCT>[] = lineItems.map((item) => ({
        id_don_hang: orderRef,
        ten_don_hang: cleanData.id_bh || null,
        san_pham: item.ten_dich_vu || 'Dịch vụ',
        co_so: orderBranch,
        gia_ban: item.gia_ban ?? 0,
        gia_von: item.gia_von ?? 0,
        so_luong: item.so_luong ?? 1,
        chi_phi: item.chi_phi ?? 0,
        ngay: cleanData.ngay,
      }));

      // The server calculates the invoice total and commits services and receipt atomically.
      const savedCard = await saveSalesOrder(cleanData, detailRecords, !editingCard);
      let duplicateReviewFailed = false;
      if (editingCard && isAdmin && reviewedDuplicateIds.length > 0) {
        const reviewResults = await Promise.allSettled(
          [...new Set(reviewedDuplicateIds)].map(counterpartId => reviewSalesOrderDuplicatePair(savedCard.id, counterpartId))
        );
        duplicateReviewFailed = reviewResults.some(result => result.status === 'rejected');
        if (duplicateReviewFailed) {
          console.error('Đã lưu phiếu nhưng chưa xác nhận được toàn bộ cặp trùng:', reviewResults);
        }
      }
      const totalAmount = Number(savedCard.tong_tien ?? 0);
      if (editingCard) {
        const changes = computeChanges(editingCard, cleanData, editingCard.the_ban_hang_ct || [], formDataHeader.service_items || []);
        if (changes.length > 0) void saveEditHistory(savedCard.id, nhanVien?.ho_ten || 'Hệ thống', changes);
      } else {
        void saveEditHistory(savedCard.id, nhanVien?.ho_ten || 'Hệ thống', [{
          field: 'created', label: 'Tạo phiếu', old_value: null, new_value: savedCard.id_bh || savedCard.id,
        }]);
      }
      const exportCoSo = orderBranch;
      let inventoryFailed = false;
      try {
        await syncInventoryExportFromSalesOrder({
          orderId: savedCard.id,
          orderCode: savedCard.id_bh,
          ngay: savedCard.ngay,
          gio: savedCard.gio || '00:00',
          coSo: exportCoSo,
          nguoiThucHien: nhanVien?.ho_ten || savedCard.nhan_su?.ho_ten || 'Hệ thống',
          lines: detailRecords.map((item) => ({
            ten_mat_hang: item.san_pham || 'Dịch vụ',
            so_luong: item.so_luong ?? 1,
            gia: item.gia_von ?? 0,
          })),
        });
      } catch (inventoryError) {
        inventoryFailed = true;
        console.error('Không đồng bộ được xuất kho cho đơn đã lưu:', inventoryError);
      }

      // Đơn mới được đưa vào hàng đợi duyệt Zalo. Không gửi tự động: chỉ quản trị viên
      // mới có thể bấm duyệt ở trang Gửi ZNS → Duyệt tin nhắn.
      if (!editingCard) {
        void (async () => {
        const localQueuedCustomer = customers.find((customer) =>
          customer.id === savedCard.khach_hang_id || customer.ma_khach_hang === savedCard.khach_hang_id
        );
        const queuedCustomer = await getCustomerForOrderQueue(savedCard.khach_hang_id) || localQueuedCustomer;
        const mappedCustomerName = queuedCustomer?.ho_va_ten;
        const mappedPhone = queuedCustomer?.so_dien_thoai;
        if (mappedCustomerName || mappedPhone) {
          const { error: customerSnapshotError } = await supabase
            .from('the_ban_hang')
            .update({
              ten_khach_hang: mappedCustomerName || null,
              so_dien_thoai: mappedPhone || null,
            })
            .eq('id', savedCard.id);
          if (customerSnapshotError) throw customerSnapshotError;
        }
        const customerName = savedCard.ten_khach_hang || queuedCustomer?.ho_va_ten || 'Khách hàng';
        const phone = savedCard.so_dien_thoai || queuedCustomer?.so_dien_thoai || null;
        const serviceName = detailRecords
          .map((item) => `${item.san_pham || 'Dịch vụ'}${(item.so_luong || 1) > 1 ? ` x${item.so_luong}` : ''}`)
          .join(', ');
        const completedAt = new Date(`${savedCard.ngay}T${savedCard.gio || '00:00:00'}`);
        const pad2 = (n: number) => String(n).padStart(2, '0');
        // Zalo ZBS chỉ chấp nhận tham số DATE theo các format cố định (vd "hh:mm:ss dd/mm/yyyy"),
        // không chấp nhận "toLocaleString" (có dấu phẩy, không đệm 0) — gây lỗi "date has invalid format".
        const dateText = Number.isNaN(completedAt.getTime())
          ? savedCard.ngay
          : `${pad2(completedAt.getHours())}:${pad2(completedAt.getMinutes())}:${pad2(completedAt.getSeconds())} ${pad2(completedAt.getDate())}/${pad2(completedAt.getMonth() + 1)}/${completedAt.getFullYear()}`;

        await queueOrderMessage({
          order_id: savedCard.id,
          order_code: savedCard.id_bh || savedCard.id,
          customer_name: mappedCustomerName || customerName,
          phone: mappedPhone || phone,
          service_name: serviceName,
          total_amount: totalAmount,
          completed_at: Number.isNaN(completedAt.getTime()) ? null : completedAt.toISOString(),
          template_data: {
            name: mappedCustomerName || customerName,
            order_code: savedCard.id_bh || savedCard.id,
            price: Math.round(totalAmount),
            status: 'thành công',
            date: dateText,
            service_name: serviceName,
          },
          created_by: nhanVien?.ho_ten || null,
        });
        })().catch((queueError) => {
          // Không chặn tạo đơn nếu hàng đợi Zalo gặp sự cố; quản trị viên có thể kiểm tra log.
          console.error('Không thể tạo hàng đợi duyệt tin nhắn Zalo:', queueError);
        });
      }

      handleCloseModal();
      showToast(
        duplicateReviewFailed
          ? 'Phiếu đã lưu; doanh số cặp trùng vẫn tạm giữ vì chưa xác nhận được. Kiểm tra cấu hình máy chủ hoặc rà soát lại.'
          : inventoryFailed ? 'Đơn đã lưu. Vui lòng kiểm tra đồng bộ xuất kho.' : 'Lưu phiếu bán hàng thành công!',
        duplicateReviewFailed || inventoryFailed ? 'warning' : 'success'
      );
      if (!editingCard && currentPage !== 1) {
        // Về trang 1 tải đồng thời danh sách và tổng từ cùng một truy vấn.
        setCurrentPage(1);
      } else {
        void reloadAfterMutation();
      }
    } catch (cause) {
      const error = getErrorDetails(cause);
      console.error('Save sales card failed:', {
        message: error?.message,
        code: error?.code,
        details: error?.details,
        hint: error?.hint,
        raw: cause,
      });
      const rawMsg = [error?.message, error?.details, error?.hint].filter(Boolean).join(' ') || '';
      const friendlyMsg = /the_ban_hang_id_bh_key|duplicate key.*id_bh/i.test(rawMsg)
        ? 'Mã phiếu bị trùng. Đóng form, mở lập phiếu mới rồi lưu lại (máy chủ sẽ cấp mã mới).'
        : /sales_order_duplicate_plate_service|Không thể lưu phiếu: đã có phiếu/i.test(rawMsg)
        ? 'Không thể lưu phiếu: đã có phiếu trong vòng 2 ngày với cùng biển số xe và dịch vụ. Hãy rà soát hoặc xử lý phiếu cũ.'
        : /Khách hàng\/xe đã tồn tại|23505/i.test(rawMsg)
        ? 'Khách hàng/xe này đã có trên hệ thống (trùng SĐT và biển số). Hãy chọn khách đã tồn tại rồi lưu lại.'
        : /Chỉ quản trị viên hoặc quản lý được lập/i.test(rawMsg)
          ? 'Tài khoản hiện tại không có quyền lập phiếu. Vui lòng đăng nhập lại hoặc nhờ quản lý.'
          : /Máy chủ chưa cập nhật chức năng lưu đơn|PGRST202/i.test(rawMsg)
            ? 'Máy chủ chưa cập nhật chức năng lưu đơn. Vui lòng liên hệ quản lý.'
            : /Vui lòng chọn ít nhất một dịch vụ/i.test(rawMsg)
              ? 'Vui lòng chọn ít nhất một dịch vụ trước khi lưu phiếu.'
              : /statement timeout|canceling statement|57014/i.test(rawMsg)
                ? getSalesWriteErrorMessage(cause, 'save')
                : (error?.message || '').trim() || 'Không thể lưu phiếu bán hàng.';
      showToast(`Lỗi lưu phiếu: ${friendlyMsg}`, 'error');
    } finally {
      submitLock.current = false;
    }
  };

  const handleCollectPayment = async (data: SalesCardFormData, method: string = 'Tiền mặt') => {
    if (isTechnician) { showToast('Thợ không được sửa đơn đã lưu. Vui lòng báo admin.', 'error'); return; }
    if (!editingCard) return;

    try {
      const items = (data.service_items && data.service_items.length > 0) ? data.service_items : (data.the_ban_hang_ct || []);
      const totalAmount = items.reduce((sum: number, item) => sum + ((item.gia_ban || 0) * (item.so_luong || 1)), 0);

      if (totalAmount <= 0) {
        alert('Cảnh báo: Đơn hàng chưa có dịch vụ hoặc tổng tiền bằng 0.');
        return;
      }

      const existingTx = await getTransactionByOrderId(editingCard.id);

      const currentCustomer = customers.find(c => c.id === editingCard.khach_hang_id || c.ma_khach_hang === editingCard.khach_hang_id);

      const financialRecord: Partial<ThuChi> = {
        id: existingTx?.id,
        loai_phieu: 'phiếu thu',
        phuong_thuc: method,
        id_don: editingCard.id,
        so_tien: totalAmount,
        ngay: data.ngay || new Date().toISOString().split('T')[0],
        gio: data.gio || formatTime24h(new Date(), false),
        co_so: resolveOrderBranchFromCard(editingCard),
        source_type: 'sales_order',
        source_id: editingCard.id,
        id_khach_hang: editingCard.khach_hang_id,
        nguoi_chi: currentCustomer?.ho_va_ten || data.khach_hang?.ho_va_ten || editingCard.khach_hang?.ho_va_ten || editingCard.ten_khach_hang || 'Khách vãng lai',
        danh_muc: 'Doanh thu dịch vụ',
        trang_thai: 'Hoàn thành',
        ghi_chu: `Thu tiền đơn hàng ${editingCard.id.slice(0, 8)} (${method})`
      };

      await upsertTransaction(financialRecord);

      // AUTOMATION: Bump customer to top

      showToast(`Đã thu tiền thành công: ${new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(totalAmount)}`, 'success');
      handleCloseModal();
      void reloadAfterMutation();
    } catch (error) {
      console.error(error);
      showToast('Lỗi: Không thể thực hiện thu tiền.', 'error');
    }
  };

  const handleDownloadTemplate = async () => {
    try {
      const XLSX = await import('xlsx');
      const templateData = [
        {
          "id": "BH-" + Math.random().toString(36).substring(2, 8).toUpperCase(),
          "Ngày": "2024-03-24",
          "Giờ": "08:30:00",
          "id khách hàng": "KH-XXXXXX",
          "Người phụ trách": "Nguyễn Văn B",
          "Dịch vụ sử dụng": "Thay dầu máy",
          "Số Km": 12000,
          "Ngày nhắc thay dầu": "2024-05-24"
        }
      ];

      const worksheet = XLSX.utils.json_to_sheet(templateData);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "MauSalesCards");
      XLSX.writeFile(workbook, "Mau_nhap_phieu_ban_hang.xlsx");
    } catch (error) {
      console.error('Excel load failed:', error);
      window.alert('Không tải được thư viện Excel. Vui lòng thử lại.');
    }
  };

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
      const XLSX = await import('xlsx');
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const data = XLSX.utils.sheet_to_json<Record<string, string | number | undefined>>(ws);

        const formatExcelTime = (val: string | number | undefined | null) => {
          if (val === undefined || val === null || val === '') return null;
          if (typeof val === 'number') {
            const totalSeconds = Math.round(val * 24 * 3600);
            const h = Math.floor(totalSeconds / 3600);
            const m = Math.floor((totalSeconds % 3600) / 60);
            const s = totalSeconds % 60;
            return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
          }
          const str = String(val).trim();
          if (!str) return null;

          const ampmMatch = str.match(/^(\d{1,2}):(\d{2})(:(\d{2}))?\s*(AM|PM|SA|CH)$/i);
          if (ampmMatch) {
            let h = parseInt(ampmMatch[1]);
            const m = ampmMatch[2];
            const s = ampmMatch[4] || '00';
            const suffix = ampmMatch[5].toUpperCase();
            const p = (suffix === 'CH' || suffix === 'PM') ? 'PM' : 'AM';
            if (p === 'PM' && h < 12) h += 12;
            if (p === 'AM' && h === 12) h = 0;
            return `${String(h).padStart(2, '0')}:${m}:${s}`;
          }

          if (str.match(/^\d{1,2}:\d{2}:\d{2}$/)) {
            return str.split(':').map(v => v.padStart(2, '0')).join(':');
          }

          if (str.match(/^\d{1,2}:\d{2}$/)) {
            return str.split(':').map(v => v.padStart(2, '0')).join(':') + ':00';
          }
          return str;
        };

        setLoading(true);

        const toUpsertServicesLoc: Partial<DichVu>[] = [];
        const seenServiceKeys = new Set<string>();

        // Pre-fetch all customers to match SDT / Ten KH locally
        const { data: allCustomers } = await supabase.from('khach_hang').select('id, ma_khach_hang, ho_va_ten, so_dien_thoai');
        const dbCustomers = allCustomers || [];
        const custById = new Map();
        const custByPhone = new Map();
        const custByName = new Map();

        dbCustomers.forEach(c => {
          if (c.id) custById.set(c.id.toLowerCase(), c);
          if (c.ma_khach_hang) custById.set(c.ma_khach_hang.toLowerCase(), c);
          if (c.so_dien_thoai) custByPhone.set(c.so_dien_thoai.replace(/\D/g, ''), c);
          if (c.ho_va_ten) custByName.set(c.ho_va_ten.toLowerCase().trim(), c);
        });

        const resolvedCustomerIds = new Map<number, string>(); // row index -> db cust id

        for (let i = 0; i < data.length; i++) {
          const row = data[i];
          const norm: Record<string, string | number | undefined> = {};
          Object.keys(row).forEach(k => { norm[String(k).trim().toLowerCase().replace(/\s+/g, ' ')] = row[k]; });

          const getValue = (keys: string[]) => {
            const k = keys.find(z => norm[z.toLowerCase().replace(/\s+/g, ' ')] !== undefined);
            return k ? norm[k.toLowerCase().replace(/\s+/g, ' ')] : undefined;
          };

          const tenDichVu = String(getValue(['dịch vụ sử dụng', 'dịch vụ', 'tên dịch vụ', 'service', 'sản phẩm', 'loại', 'hạng mục']) || '').trim();
          const sExists = services.find(sv => sv.ten_dich_vu.toLowerCase() === tenDichVu.toLowerCase());
          if (!sExists && tenDichVu) {
            if (!seenServiceKeys.has(tenDichVu.toLowerCase())) {
              seenServiceKeys.add(tenDichVu.toLowerCase());
              toUpsertServicesLoc.push({
                ten_dich_vu: tenDichVu,
                gia_nhap: 0,
                gia_ban: 0,
                co_so: 'Cơ sở chính'
              });
            }
          }

          // Customer Resolution
          const excelCustId = String(getValue(['id khách hàng', 'mã khách hàng', 'cust id', 'khách hàng id']) || '').trim();
          const tenKH = String(getValue(['tên kh', 'tên khách hàng', 'khách hàng', 'tên']) || '').trim();
          const sdtRaw = String(getValue(['sđt', 'số điện thoại', 'điện thoại']) || '');
          const sdt = sdtRaw.replace(/[^0-9+]/g, '').trim();

          let matched = null;

          if (sdt && custByPhone.has(sdt)) {
            matched = custByPhone.get(sdt);
          } else if (tenKH && custByName.has(tenKH.toLowerCase())) {
            matched = custByName.get(tenKH.toLowerCase());
          } else if (excelCustId && custById.has(excelCustId.toLowerCase())) {
            matched = custById.get(excelCustId.toLowerCase());
          } else if (excelCustId && custByPhone.has(excelCustId.replace(/[^0-9+]/g, ''))) {
            matched = custByPhone.get(excelCustId.replace(/[^0-9+]/g, ''));
          }

          if (matched) {
            resolvedCustomerIds.set(i, matched.ma_khach_hang || matched.id);
          } else if (excelCustId) {
            // Fallback lưu mã nếu không tìm thấy khách
            resolvedCustomerIds.set(i, excelCustId);
          }
        }

        await loadData(); // Ensure base data is current
        const { data: salesCards } = await supabase.from('the_ban_hang').select('id, id_bh');

        const formattedData = data.map((row, rowIndex) => {
          const norm: Record<string, string | number | undefined> = {};
          // Normalize keys: trim, lower case and replace multiple spaces with single space
          Object.keys(row).forEach(k => {
            const cleanKey = String(k).trim().toLowerCase().replace(/\s+/g, ' ');
            norm[cleanKey] = row[k];
          });

          const getValue = (keys: string[]) => {
            const k = keys.find(z => norm[z.toLowerCase()] !== undefined);
            return k ? norm[k.toLowerCase()] : undefined;
          };

          const rawSalesId = String(getValue(['id', 'mã phiếu', 'id_bh', 'mã', 'uuid']) || '').trim();
          const rawNhanVien = String(getValue(['người phụ trách', 'ngươi phụ trách', 'nhân viên', 'tên nhân viên', 'phụ trách', 'kỹ thuật', 'thợ']) || '').trim();
          const tenNhanVien = rawNhanVien.replace(/[\n\r;]+/g, ', ').replace(/\s{2,}/g, ' ');

          const tenDichVu = String(getValue(['dịch vụ sử dụng', 'dịch vụ', 'tên dịch vụ', 'service', ' sản phẩm', 'loại', 'hạng mục']) || '').trim();

          const rawNgay = getValue(['ngày', 'ngày lập', 'ngay', 'date', 'thời gian']);
          let ngay: string | undefined;
          try {
            ngay = parseExcelDateValue(rawNgay, {
              maxDate: formatLocalIsoDate(),
              preferNonFutureAmbiguous: true,
            });
          } catch (error) {
            throw new Error(`Dòng Excel ${rowIndex + 2}: ${(error as Error).message}`);
          }
          if (!ngay) ngay = formatLocalIsoDate();

          let gio = formatExcelTime(getValue(['giờ', 'thời gian', 'gio', 'time', 'tiết đi']));
          if (!gio) gio = "00:00:00";

          const cardToUpdate = (salesCards || []).find((c) => {
            if (!rawSalesId) return false;
            const cleanRawId = rawSalesId.replace(/[-\s]/g, '').toLowerCase();
            const cleanDbId = c.id.replace(/[-\s]/g, '').toLowerCase();
            const cleanDbBh = (c.id_bh || '').replace(/[-\s]/g, '').toLowerCase();
            return cleanDbId === cleanRawId || cleanDbBh === cleanRawId;
          });

          const tenKH = String(getValue(['tên kh', 'tên khách hàng', 'khách hàng', 'tên']) || '').trim();
          const sdtRaw = String(getValue(['sđt', 'số điện thoại', 'điện thoại']) || '').trim();

          const res: Partial<SalesCard> = {
            ngay,
            gio,
            id_bh: rawSalesId || undefined,
            khach_hang_id: resolvedCustomerIds.get(rowIndex) || null,
            nhan_vien_id: tenNhanVien || null,
            dich_vu_id: tenDichVu || null,
            ten_khach_hang: tenKH || null,
            so_dien_thoai: sdtRaw || null,
            danh_gia: String(getValue(['đánh giá dịch vụ', 'đánh giá', 'nhận xét', 'danh gia']) || '').trim() || null,
            so_km: Number(getValue(['số km', 'km', 'kilometer', 'số ki lô mét'])) || 0,
            ngay_nhac_thay_dau: parseExcelDateValue(getValue(['ngày nhắc thay dầu', 'nhắc thay dầu', 'hạn thay dầu', 'ngay nhac', 'ngày thay', 'hẹn thay dầu', 'thay dầu tiếp']))
          };

          if (cardToUpdate) {
            res.id = cardToUpdate.id;
          }

          return res as Partial<SalesCard>;
        }).filter(item => item !== null);

        if (formattedData.length > 0) {
          setLoading(true);
          await bulkUpsertSalesCards(formattedData);
          await reloadAfterMutation();
          alert(`🚀 THÀNH CÔNG: Đã nhập ${formattedData.length} phiếu bán hàng.`);
        } else {
          alert(`❌ Không tìm thấy dữ liệu hợp lệ trong file Excel.`);
        }
      } catch (error) {
        console.error(error);
        alert((error as Error)?.message || "Lỗi khi đọc file Excel.");
      } finally {
        setLoading(false);
        if (e.target) e.target.value = '';
      }
    };
    reader.readAsBinaryString(file);
  };

  const handleDelete = async (id: string) => {
    if (!isAdmin) {
      showToast('Chỉ quản trị viên được xóa phiếu bán hàng.', 'error');
      return;
    }
    if (window.confirm('Bạn có chắc chắn muốn xóa phiếu này?')) {
      try {
        await deleteSalesCard(id);
        await reloadAfterMutation();
      } catch (error) {
        showToast(getReadErrorMessage(error, 'Không thể xóa phiếu. Vui lòng thử lại.'), 'error');
      }
    }
  };

  const handleMonthChange = (monthStr: string) => {
    if (!monthStr) {
      const week = currentWeekBounds();
      setSelectedMonth('');
      setStartDate(week.start);
      setEndDate(week.end);
      setCurrentPage(1);
      return;
    }

    setSelectedMonth(monthStr);

    const [year, month] = monthStr.split('-').map(Number);
    const firstDay = new Date(year, month - 1, 1);
    const lastDay = new Date(year, month, 0);

    setStartDate(toLocalIsoDate(firstDay));
    setEndDate(toLocalIsoDate(lastDay));
    setCurrentPage(1);
  };

  const handleClearFilters = () => {
    const month = currentMonthBounds();
    setSearchQuery('');
    setStartDate(month.start);
    setEndDate(month.end);
    setSelectedMonth(month.monthValue);
    setSelectedStaff('');
    setSelectedBranch('');
    setSelectedService('');
    setCurrentPage(1);
  };

  const handleExportFilteredExcel = async () => {
    try {
      const XLSX = await import('xlsx');
      setExportingExcel(true);
      const cards = await getSalesCardsForExport(
        debouncedSearch,
        startDate || undefined,
        endDate || undefined,
        isAdmin && selectedStaff ? selectedStaff : undefined,
        isAdmin && selectedBranch ? selectedBranch : undefined,
        selectedService || undefined,
      );

      if (cards.length === 0) {
        showToast('Không có phiếu nào khớp bộ lọc để xuất.', 'error');
        return;
      }

      const rows = cards.map((card) => {
        const items = card.the_ban_hang_ct || [];
        const dichVu = items.length > 0
          ? items.map((ct) => `${ct.san_pham || (ct as { ten_dich_vu?: string }).ten_dich_vu || ''} x${ct.so_luong || 1}`).join('; ')
          : card.dich_vu?.ten_dich_vu || '';
        const total = salesAmount(card);
        const coSo = items[0]?.co_so || card.dich_vu?.co_so || '';
        const staff = card.nhan_su_list?.length
          ? card.nhan_su_list.map((p) => p.ho_ten).filter(Boolean).join(', ')
          : card.nhan_su?.ho_ten || card.nhan_vien_id || '';

        return {
          'Mã phiếu': card.id_bh || card.id,
          'Ngày': card.ngay,
          'Giờ': card.gio,
          'Mã khách hàng': card.khach_hang_id || '',
          'Tên khách hàng': card.khach_hang?.ho_va_ten || card.ten_khach_hang || '',
          ...(!isTechnician ? { 'SĐT': card.khach_hang?.so_dien_thoai || card.so_dien_thoai || '' } : {}),
          'Biển số xe': card.khach_hang?.bien_so_xe || '',
          'Địa chỉ': card.khach_hang?.dia_chi_hien_tai || '',
          'Phụ trách': staff,
          'Dịch vụ': dichVu,
          'Tổng tiền': total,
          'Thanh toán': card.thu_chi?.phuong_thuc || card.phuong_thuc_thanh_toan || '',
          'Số km': card.so_km ?? '',
          'Nhắc thay dầu': card.ngay_nhac_thay_dau || '',
          'Ghi chú': card.ghi_chu || '',
          'Cơ sở': coSo,
          'Đánh giá': card.danh_gia || '',
        };
      });

      const worksheet = XLSX.utils.json_to_sheet(rows);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'PhieuBanHang');
      const stamp = new Date().toISOString().slice(0, 10);
      XLSX.writeFile(workbook, `phieu_ban_hang_${stamp}.xlsx`);
      showToast(`Đã xuất ${rows.length} phiếu bán hàng.`, 'success');
    } catch (error) {
      console.error(error);
      showToast('Không thể xuất Excel. Vui lòng thử lại.', 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  return (
    <div className="w-full h-full flex flex-col p-4 lg:p-6 animate-in fade-in slide-in-from-bottom-4 duration-500 overflow-y-auto pt-8">
      <div className="w-full space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-black text-foreground tracking-tight flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-green-500/10 flex items-center justify-center text-green-600">
              <ShoppingCart size={24} />
            </div>
            Quản lý Phiếu Bán hàng
          </h1>
        </div>

        {/* Toolbar */}
        <div className="bg-card p-2 rounded-xl border border-border shadow-sm flex items-center justify-between gap-2 sm:gap-4 font-sans overflow-x-auto">
          <div className="flex items-center gap-1.5 sm:gap-3 flex-nowrap shrink-0">
            <button onClick={() => navigate(-1)} className="flex items-center gap-1.5 px-2 py-1 sm:px-4 sm:py-2 hover:bg-muted rounded-lg text-muted-foreground transition-all border border-transparent hover:border-border shrink-0">
              <ArrowLeft className="size-4 sm:size-5" />
              <span className="font-medium text-[11px] sm:text-[14px]">Quay lại</span>
            </button>
            <div className="relative group shrink-0">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 sm:size-4 text-muted-foreground group-focus-within:text-primary transition-colors" />
              <input
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="pl-7 sm:pl-9 pr-3 sm:pr-4 py-1 sm:py-2 bg-muted/50 border-border rounded-lg text-[11px] sm:text-[13px] focus:ring-1 focus:ring-primary focus:border-primary transition-all w-[120px] sm:w-[220px] lg:w-[300px] outline-none"
                placeholder="Tìm mã phiếu, tên KH, BSX hoặc 4 số cuối..."
                title="Có thể nhập 4 số cuối biển số để tìm phiếu"
                aria-label="Tìm mã phiếu, tên khách, biển số hoặc 4 số cuối biển số"
                type="text"
              />
            </div>
          </div>

          <div className="w-auto shrink-0">
            <div className="flex items-center gap-1.5 flex-nowrap sm:flex-wrap justify-start sm:justify-end overflow-x-auto">
            {isAdmin && (
              <div className="hidden sm:flex items-center gap-1.5">
                <button
                  onClick={handleDownloadTemplate}
                  className="px-2 py-1 sm:px-4 sm:py-2 bg-muted/50 hover:bg-muted border border-border rounded-lg flex items-center gap-1.5 text-[11px] sm:text-[13px] font-bold text-muted-foreground transition-all shrink-0"
                  title="Tải mẫu Excel"
                >
                  <Download className="size-4 sm:size-5" />
                  <span>Tải mẫu</span>
                </button>

                <div className="relative shrink-0">
                  <button
                    onClick={() => document.getElementById('excel-import-main')?.click()}
                    className="px-2 py-1 sm:px-4 sm:py-2 bg-emerald-500/5 hover:bg-emerald-500/10 text-emerald-600 border border-emerald-500/20 rounded-lg flex items-center gap-1.5 text-[11px] sm:text-[13px] font-bold transition-all shrink-0"
                    title="Nhập dữ liệu Excel"
                  >
                    <Upload className="size-4 sm:size-5" />
                    <span>Nhập Excel</span>
                  </button>
                  <input
                    id="excel-import-main"
                    type="file"
                    accept=".xlsx, .xls"
                    className="hidden"
                    onChange={handleImportExcel}
                  />
                </div>

                <button
                  onClick={handleSyncServiceNames}
                  disabled={isSyncingServiceNames}
                  className="px-2 py-1 sm:px-4 sm:py-2 bg-indigo-500/5 hover:bg-indigo-500/10 text-indigo-600 border border-indigo-500/20 rounded-lg flex items-center gap-1.5 text-[11px] sm:text-[13px] font-bold transition-all shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
                  title="Đồng bộ toàn DB: the_ban_hang_ct.san_pham và the_ban_hang.dich_vu_id (id / mã dịch vụ → tên dịch vụ)"
                >
                  {isSyncingServiceNames ? (
                    <Loader2 className="size-4 sm:size-5 animate-spin" />
                  ) : (
                    <RefreshCw className="size-4 sm:size-5" />
                  )}
                  <span>{isSyncingServiceNames ? 'Đang đồng bộ...' : 'Đồng bộ tên DV (toàn DB)'}</span>
                </button>

              </div>
            )}

            {canManageOrders && !isTechnician && (
            <button
              onClick={() => handleOpenModal()}
              className="px-2.5 py-1 sm:px-4 sm:py-2 bg-primary hover:bg-primary/90 text-white rounded-lg flex items-center gap-1.5 text-[11px] sm:text-[14px] font-bold transition-all shrink-0 shadow-lg shadow-primary/20"
            >
              <Plus className="size-4 sm:size-5" />
              <span>Lập hóa đơn</span>
            </button>
            )}
            </div>
          </div>
        </div>

        {/* Filter Bar — kỹ thuật viên không dùng bộ lọc */}
        {canUseDataFilters && (
        <div className="bg-card p-2 sm:p-3 rounded-xl border border-border shadow-sm font-sans overflow-x-auto">
          <div className="flex flex-nowrap items-center justify-end gap-2 sm:gap-3 min-w-max">
            {isAdmin && (
              <>
                <div className="flex items-center gap-1.5 text-[11px] sm:text-[13px] font-bold text-muted-foreground shrink-0">
                  <Building size={14} className="shrink-0" />
                  <div className="relative">
                    <select
                      value={selectedBranch}
                      onChange={(e) => {
                        setSelectedBranch(e.target.value);
                        setCurrentPage(1);
                      }}
                      className="appearance-none min-w-[7.5rem] sm:min-w-[9rem] pl-2 pr-7 sm:pl-3 sm:pr-8 py-1.5 bg-muted/50 border border-border rounded-lg focus:ring-1 focus:ring-primary focus:border-primary outline-none cursor-pointer transition-all text-[11px] sm:text-[13px]"
                    >
                      <option value="">Cơ sở...</option>
                      {branches.map((branch) => (
                        <option key={branch} value={branch}>{branch}</option>
                      ))}
                    </select>
                    <ChevronDown className="absolute right-1.5 top-1/2 -translate-y-1/2 size-3.5 pointer-events-none text-muted-foreground" />
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-[11px] sm:text-[13px] font-bold text-muted-foreground shrink-0">
                  <User size={14} className="shrink-0" />
                  <div className="relative">
                    <select
                      value={selectedStaff}
                      onChange={(e) => {
                        setSelectedStaff(e.target.value);
                        setCurrentPage(1);
                      }}
                      className="appearance-none min-w-[7.5rem] sm:min-w-[9rem] pl-2 pr-7 sm:pl-3 sm:pr-8 py-1.5 bg-muted/50 border border-border rounded-lg focus:ring-1 focus:ring-primary focus:border-primary outline-none cursor-pointer transition-all text-[11px] sm:text-[13px]"
                    >
                      <option value="">Nhân sự...</option>
                      {personnel.map((p) => (
                        <option key={p.id} value={p.id_nhan_su || p.ho_ten}>{p.ho_ten}</option>
                      ))}
                    </select>
                    <ChevronDown className="absolute right-1.5 top-1/2 -translate-y-1/2 size-3.5 pointer-events-none text-muted-foreground" />
                  </div>
                </div>
              </>
            )}

            <div className="flex items-center gap-1.5 text-[11px] sm:text-[13px] font-bold text-muted-foreground shrink-0">
              <Wrench size={14} className="shrink-0" />
              <div className="relative">
                <select
                  value={selectedService}
                  onChange={(e) => {
                    setSelectedService(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="appearance-none min-w-[8.5rem] sm:min-w-[11rem] max-w-[14rem] pl-2 pr-7 sm:pl-3 sm:pr-8 py-1.5 bg-muted/50 border border-border rounded-lg focus:ring-1 focus:ring-primary focus:border-primary outline-none cursor-pointer transition-all text-[11px] sm:text-[13px]"
                  title="Lọc theo dịch vụ"
                >
                  <option value="">Dịch vụ...</option>
                  {serviceFilterOptions.map((service) => (
                    <option key={service.id} value={service.ten_dich_vu}>
                      {service.ten_dich_vu}
                    </option>
                  ))}
                </select>
                <ChevronDown className="absolute right-1.5 top-1/2 -translate-y-1/2 size-3.5 pointer-events-none text-muted-foreground" />
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] sm:text-[13px] font-bold text-muted-foreground shrink-0">
              <Calendar size={14} className="shrink-0" />
              <span className="hidden sm:inline">Tháng:</span>
              <div className="relative">
                <select
                  value={selectedMonth}
                  onChange={(e) => handleMonthChange(e.target.value)}
                  className="appearance-none min-w-[6.5rem] sm:min-w-[7.5rem] pl-2 pr-7 sm:pl-3 sm:pr-8 py-1.5 bg-muted/50 border border-border rounded-lg focus:ring-1 focus:ring-primary focus:border-primary outline-none cursor-pointer transition-all text-[11px] sm:text-[13px]"
                >
                  <option value="">Tuần này</option>
                  {Array.from({ length: 12 }, (_, i) => {
                    const d = new Date();
                    d.setMonth(d.getMonth() - i);
                    const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                    const label = `Tháng ${d.getMonth() + 1}/${d.getFullYear()}`;
                    return <option key={val} value={val}>{label}</option>;
                  })}
                </select>
                <ChevronDown className="absolute right-1.5 top-1/2 -translate-y-1/2 size-3.5 pointer-events-none text-muted-foreground" />
              </div>
            </div>

            <div className="flex items-center gap-1 bg-muted/50 p-1 rounded-lg border border-border shrink-0">
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  setSelectedMonth('');
                  setCurrentPage(1);
                }}
                className="bg-transparent border-none text-[11px] sm:text-[13px] font-medium outline-none p-1 w-[7.25rem] sm:w-[8.5rem] cursor-pointer"
              />
              <span className="text-muted-foreground opacity-50 px-0.5">-</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  setSelectedMonth('');
                  setCurrentPage(1);
                }}
                className="bg-transparent border-none text-[11px] sm:text-[13px] font-medium outline-none p-1 w-[7.25rem] sm:w-[8.5rem] cursor-pointer"
              />
            </div>

            {(searchQuery || selectedStaff || selectedBranch || selectedService || selectedMonth !== currentMonthBounds().monthValue || startDate !== currentMonthBounds().start || endDate !== currentMonthBounds().end) && (
              <button
                onClick={handleClearFilters}
                className="p-1.5 sm:p-2 text-rose-500 hover:bg-rose-50 rounded-lg transition-all border border-transparent hover:border-rose-100 shrink-0"
                title="Về tháng hiện tại"
              >
                <X size={18} className="sm:hidden" />
                <X size={20} className="hidden sm:block" />
              </button>
            )}

            <button
              type="button"
              onClick={handleExportFilteredExcel}
              disabled={exportingExcel || loading}
              className="shrink-0 px-2.5 sm:px-3 py-1.5 sm:py-2 bg-blue-500/10 hover:bg-blue-500/15 text-blue-700 border border-blue-500/25 rounded-lg flex items-center gap-1.5 text-[11px] sm:text-[13px] font-bold transition-all disabled:opacity-60 whitespace-nowrap"
            >
              {exportingExcel ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
              <span className="hidden sm:inline">{exportingExcel ? 'Đang xuất Excel...' : 'Xuất Excel (bộ lọc)'}</span>
              <span className="sm:hidden">{exportingExcel ? '...' : 'Excel'}</span>
            </button>
          </div>
        </div>
        )}

        {/* Kỹ thuật viên: chỉ chọn tháng (vẫn giới hạn phạm vi để tránh timeout) */}
        {!canUseDataFilters && (
          <div className="bg-card p-2 sm:p-3 rounded-xl border border-border shadow-sm font-sans">
            <div className="flex items-center justify-end gap-2">
              <div className="flex items-center gap-1.5 text-[11px] sm:text-[13px] font-bold text-muted-foreground">
                <Calendar size={14} />
                <span>Tháng:</span>
                <div className="relative">
                  <select
                    value={selectedMonth}
                    onChange={(e) => handleMonthChange(e.target.value)}
                    className="appearance-none min-w-[7.5rem] pl-3 pr-8 py-1.5 bg-muted/50 border border-border rounded-lg outline-none cursor-pointer text-[11px] sm:text-[13px]"
                  >
                    <option value="">Tuần này</option>
                    {Array.from({ length: 12 }, (_, i) => {
                      const d = new Date();
                      d.setMonth(d.getMonth() - i);
                      const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                      return (
                        <option key={val} value={val}>
                          Tháng {d.getMonth() + 1}/{d.getFullYear()}
                        </option>
                      );
                    })}
                  </select>
                  <ChevronDown className="absolute right-1.5 top-1/2 -translate-y-1/2 size-3.5 pointer-events-none text-muted-foreground" />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Summary Bar - Tổng đơn & Tổng tiền (ẩn với kỹ thuật viên) */}
        {canViewRevenue && !loading && displayItems.length > 0 && (
          <div className="flex items-center gap-2 sm:gap-3 flex-nowrap overflow-x-auto pb-1">
            <div className="px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl bg-primary/5 border border-primary/20 flex items-center gap-2 shrink-0 whitespace-nowrap">
              <span className="text-[10px] sm:text-[11px] font-bold text-muted-foreground uppercase tracking-[0.2em]">Tổng đơn:</span>
              <span className="text-sm sm:text-base font-black text-primary">{totalCount}</span>
            </div>
            <div className="px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl bg-blue-500/5 border border-blue-500/20 flex items-center gap-2 shrink-0 whitespace-nowrap">
              <span className="text-[10px] sm:text-[11px] font-bold text-muted-foreground uppercase tracking-[0.2em]">Tổng khách:</span>
              <span className="text-sm sm:text-base font-black text-blue-600">{totalCustomers}</span>
              <span className="text-[9px] sm:text-[10px] font-bold text-muted-foreground opacity-80">
                (🆕{newCustomersCount} mới | 🔄{returningCustomersCount} cũ)
              </span>
              {summarySpinner}
            </div>
            <div className="px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl bg-emerald-500/5 border border-emerald-500/20 flex items-center gap-2 shrink-0 whitespace-nowrap">
              <span className="text-[10px] sm:text-[11px] font-bold text-muted-foreground uppercase tracking-[0.2em]">Tổng tiền:</span>
              <span className="text-sm sm:text-base font-black text-emerald-600">
                {new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(totalAmount)}
              </span>
              {summarySpinner}
            </div>
          </div>
        )}

        {/* Data List (Mobile View - Blocks) */}
        <div className="grid grid-cols-1 gap-4 md:hidden">
          {loading ? (
            <div className="bg-card p-8 text-center text-muted-foreground border border-border rounded-xl">
              <Loader2 className="animate-spin inline-block mr-2" size={20} />
              Đang tải dữ liệu phiếu bán hàng...
            </div>
          ) : groupedSales.length > 0 ? (
            groupedSales.map(group => (
              <div key={group.date} className="space-y-3 mb-8">
                {/* Group Header (Mobile) - báo cáo theo ngày */}
                <div className="bg-primary/5 border border-primary/20 rounded-xl px-3 py-2.5 flex items-center justify-between gap-2 shadow-sm">
                  <div className="flex items-center gap-1.5 text-primary font-bold text-[12px] whitespace-nowrap shrink-0">
                    <Calendar size={14} />
                    {new Date(group.date).toLocaleDateString('vi-VN')}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-bold text-muted-foreground flex-wrap justify-end">
                    <span className="flex items-center gap-1 whitespace-nowrap">
                      👥 {group.totalCustomers} khách
                    </span>
                    <span className="opacity-30">|</span>
                    <span className="flex items-center gap-1 whitespace-nowrap">
                      📄 {group.totalCount} đơn
                    </span>
                    <span className="opacity-30">|</span>
                    {canViewRevenue && (
                    <span className="text-emerald-600 font-black text-[13px] whitespace-nowrap">
                      {new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(group.totalAmount)}
                    </span>
                    )}
                  </div>
                </div>

                <div className="space-y-4">
                  {group.items.map(card => {
                    const items = card.the_ban_hang_ct || [];
                    const totalAmount = salesAmount(card);
                    const branch = items.length > 0 ? items[0].co_so : (card.dich_vu?.co_so || 'Cơ sở chính');

                    return (
                      <div key={card.id} className="bg-card p-3 rounded-xl border border-border shadow-sm space-y-2.5 relative group hover:border-primary/30 transition-all active:scale-[0.99]">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="inline-flex min-w-7 h-7 items-center justify-center rounded-md bg-slate-100 px-1.5 text-[11px] font-black text-slate-600 shrink-0">
                                {salesCardOrdinalById.get(card.id)}
                              </span>
                              <div className="text-[16px] font-black text-foreground leading-tight truncate">
                                {card.khach_hang?.ho_va_ten || card.ten_khach_hang || 'N/A'}
                              </div>
                            </div>
                            {!isTechnician && <div className="text-[12px] text-muted-foreground font-medium truncate">
                              {card.khach_hang?.so_dien_thoai || card.so_dien_thoai || 'N/A'}
                            </div>}
                            {card.khach_hang?.bien_so_xe && (
                              <div className="text-[11px] font-black text-blue-600 uppercase tracking-wide truncate">
                                {card.khach_hang.bien_so_xe}
                              </div>
                            )}
                          </div>
                          {canViewRevenue && (
                          <div className="text-right shrink-0">
                            <div className="text-primary font-black text-[16px] leading-none whitespace-nowrap">
                              {new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(totalAmount)}
                            </div>
                            {Number(card.so_km) > 0 && (
                              <div className="text-[10px] font-bold text-muted-foreground mt-1 tabular-nums">
                                {Number(card.so_km).toLocaleString('vi-VN')} km
                              </div>
                            )}
                          </div>
                          )}
                          {!canViewRevenue && Number(card.so_km) > 0 && (
                            <div className="text-right shrink-0 text-[10px] font-bold text-muted-foreground tabular-nums">
                              {Number(card.so_km).toLocaleString('vi-VN')} km
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground font-bold pt-1 border-t border-border/30">
                          <span className="flex items-center gap-1 text-primary shrink-0">
                            <Calendar size={12} />
                            {card.gio}
                          </span>
                          <span className="opacity-30">·</span>
                          <span className="truncate min-w-0">
                            {card.nhan_su_list && card.nhan_su_list.length > 0
                              ? card.nhan_su_list.map((p) => p.ho_ten).filter(Boolean).join(', ')
                              : (card.nhan_vien_id || 'N/A')}
                          </span>
                          <span className="opacity-30">·</span>
                          <span className="truncate">{branch}</span>
                        </div>

                        <div className="flex items-center justify-end gap-1.5 pt-0.5">
                          <button onClick={() => handleViewCard(card)} className="flex items-center gap-1 px-3 py-1.5 text-blue-600 hover:bg-blue-50 rounded-lg text-[12px] font-bold border border-blue-100 transition-colors">
                            <Eye size={14} /> Xem
                          </button>
                          {canEditSalesCard(card) && (
                            <button onClick={() => handleOpenModal(card)} className="flex items-center gap-1 px-3 py-1.5 text-primary hover:bg-primary/10 rounded-lg text-[12px] font-bold border border-primary/20 transition-colors">
                              <Edit2 size={14} /> Sửa
                            </button>
                          )}
                          {isAdmin && (
                            <button onClick={() => handleDelete(card.id)} className="flex items-center gap-1 px-3 py-1.5 text-destructive hover:bg-destructive/10 rounded-lg text-[12px] font-bold border border-destructive/20 transition-colors">
                              <Trash2 size={14} /> Xóa
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          ) : (
            <div className="bg-card p-12 text-center text-muted-foreground border border-border border-dashed rounded-xl space-y-2">
              {debouncedSearch.trim() ? (
                <>
                  <p>Không tìm thấy phiếu khớp “{debouncedSearch.trim()}”.</p>
                  <p className="text-sm">Thử kiểm tra lại biển số/mã, hoặc bỏ lọc cơ sở/nhân sự.</p>
                </>
              ) : (
                <>
                  <p>Không có phiếu trong khoảng ngày đang chọn.</p>
                  <p className="text-sm">Thử chọn tháng khác hoặc mở rộng Từ ngày – Đến ngày phía trên.</p>
                </>
              )}
            </div>
          )}

          {/* Mobile Summary Row */}
          {canViewRevenue && !loading && displayItems.length > 0 && (
            <div className="bg-primary/5 p-4 rounded-xl border border-primary/20 mt-2 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground text-[12px] font-bold uppercase tracking-widest font-sans">Tổng khách lọc:</span>
                <div className="flex flex-col items-end">
                  <span className="text-blue-600 font-black text-lg">{totalCustomers} khách</span>
                  <span className="text-[10px] font-bold text-muted-foreground">
                    (🆕{newCustomersCount} mới | 🔄{returningCustomersCount} cũ)
                  </span>
                </div>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-primary/10">
                <span className="text-muted-foreground text-[12px] font-bold uppercase tracking-widest font-sans">Tổng doanh số lọc:</span>
                <span className="text-primary font-black text-lg flex items-center gap-2">
                  {new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(totalAmount)}
                  {summarySpinner}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Data Table (Desktop View) */}
        <div className="hidden md:block bg-card rounded-lg border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto custom-scrollbar">
            <table className="w-full min-w-[1470px] text-left border-separate border-spacing-0">
              <thead className="sticky top-0 z-10">
                <tr className="bg-slate-100 text-slate-600 text-[12px] font-bold uppercase tracking-wide shadow-[inset_0_-1px_0_#cbd5e1]">
                  <th className="px-3 py-4 font-bold text-center w-[60px]">STT</th>
                  <th className="px-4 py-4 font-bold text-center w-[112px]">Thời gian</th>
                  <th className="px-4 py-4 font-bold w-[150px]">Khách hàng</th>
                  {!isTechnician && <th className="px-4 py-4 font-bold w-[130px]">SĐT</th>}
                  <th className="px-4 py-4 font-bold w-[120px]">BSX</th>
                  <th className="px-4 py-4 font-bold w-[190px]">Địa chỉ</th>
                  <th className="px-4 py-4 font-bold w-[180px]">Phụ trách</th>
                  <th className="px-4 py-4 font-bold w-[300px]">Dịch vụ sử dụng</th>
                  {canViewRevenue && <th className="px-4 py-4 font-bold text-right w-[130px]">Tổng tiền</th>}
                  <th className="px-4 py-4 font-bold text-center w-[130px]">Thanh toán</th>
                  <th className="px-4 py-4 font-bold text-right w-[110px]">Số Km</th>
                  <th className="px-4 py-4 font-bold w-[180px]">Ghi chú</th>
                  <th className="px-4 py-4 text-center font-bold w-[120px]">Thao tác</th>
                </tr>
              </thead>
              <tbody className="text-[14px]">
                {loading ? (
                  <tr>
                    <td colSpan={salesTableColCount} className="px-4 py-12 text-center text-muted-foreground">
                      <Loader2 className="animate-spin inline-block mr-2" size={20} />
                      Đang tải dữ liệu phiếu bán hàng...
                    </td>
                  </tr>
                ) : groupedSales.length > 0 ? (
                  groupedSales.map(group => (
                    <React.Fragment key={group.date}>
                      {/* Group Header Row */}
                      <tr className="bg-slate-50">
                        <td colSpan={salesTableColCount} className="px-4 py-3 border-y border-slate-200">
                          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                            <span className="inline-flex items-center gap-2 text-[13px] font-black text-primary bg-blue-50 px-3 py-1.5 rounded-full border border-blue-200">
                              <Calendar size={14} />
                              {new Date(group.date).toLocaleDateString('vi-VN')}
                            </span>
                            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] font-bold text-slate-600">
                              <span className="inline-flex items-center gap-1.5">
                                <Clock size={14} className="text-slate-400" />
                                Mới nhất: <strong className="text-slate-800">{group.latestTime}</strong>
                              </span>
                              <span className="inline-flex items-center gap-1.5">
                                <Users size={14} className="text-slate-400" />
                                <strong className="text-slate-800">{group.totalCustomers}</strong> khách
                                <span className="text-[11px] font-semibold text-slate-500 whitespace-nowrap">
                                  ({group.newCustomersCount} mới | {group.returningCustomersCount} cũ)
                                </span>
                              </span>
                              <span className="inline-flex items-center gap-1.5">
                                <ReceiptText size={14} className="text-slate-400" />
                                <strong className="text-slate-800">{group.totalCount}</strong> đơn
                              </span>
                              {canViewRevenue && (
                              <span className="text-emerald-600 font-black text-[14px]">
                                {new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(group.totalAmount)}
                              </span>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                      {group.items.map(card => (
                  <tr key={card.id} className="bg-white hover:bg-blue-50/40 transition-colors">
                    <td className="px-3 py-4 text-center font-black text-slate-600 border-b border-slate-100 align-top">
                      {salesCardOrdinalById.get(card.id)}
                    </td>
                    <td className="px-4 py-4 text-center border-b border-slate-100 align-top">
                      <div className="font-black text-slate-900 whitespace-nowrap">{new Date(card.ngay).toLocaleDateString('vi-VN')}</div>
                      <div className="text-[11px] text-slate-500 font-mono mt-1">{card.gio}</div>
                    </td>
                    <td className="px-4 py-4 border-b border-slate-100 align-top">
                      <div className="font-black text-primary leading-snug">{card.khach_hang?.ho_va_ten || card.ten_khach_hang || 'N/A'}</div>
                    </td>
                    {!isTechnician && <td className="px-4 py-4 text-slate-600 font-medium border-b border-slate-100 align-top">{card.khach_hang?.so_dien_thoai || card.so_dien_thoai || 'N/A'}</td>}
                    <td className="px-4 py-4 border-b border-slate-100 align-top">
                      {card.khach_hang?.bien_so_xe ? (
                        <span className="inline-flex max-w-[110px] px-2.5 py-1 rounded-md bg-blue-50 text-blue-700 font-black text-[12px] uppercase border border-blue-100 truncate" title={card.khach_hang.bien_so_xe}>
                          {card.khach_hang.bien_so_xe}
                        </span>
                      ) : (
                        <span className="text-muted-foreground/30">—</span>
                      )}
                    </td>
                    <td className="px-4 py-4 text-slate-500 text-[13px] leading-relaxed border-b border-slate-100 align-top">{card.khach_hang?.dia_chi_hien_tai || '—'}</td>
                    <td className="px-4 py-4 border-b border-slate-100 align-top">
                      <div className="flex flex-col gap-1">
                        {card.nhan_su_list && card.nhan_su_list.length > 0 ? (
                          card.nhan_su_list.map((p, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                              <div className="w-6 h-6 rounded-full bg-slate-100 flex items-center justify-center text-[10px] font-bold shrink-0">
                                {(p.ho_ten || 'X')[0]}
                              </div>
                              <span className="font-bold whitespace-nowrap">{p.ho_ten}</span>
                            </div>
                          ))
                        ) : (
                          <span className="text-slate-500 italic font-medium">{card.nhan_vien_id || 'N/A'}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-4 border-b border-slate-100 align-top">
                      <div className="flex flex-wrap gap-1.5">
                        {card.the_ban_hang_ct && card.the_ban_hang_ct.length > 0 ? (
                          card.the_ban_hang_ct.map((ct, idx: number) => (
                            <span key={idx} className="px-2.5 py-1 rounded-md bg-violet-50 text-violet-700 font-bold text-[11px] flex items-center gap-1.5 w-fit border border-violet-100">
                              {ct.ten_dich_vu || ct.san_pham}{(ct.so_luong || 1) > 1 && <span className="opacity-60 font-bold">×{ct.so_luong}</span>}
                            </span>
                          ))
                        ) : (
                          <span className="px-2.5 py-1 rounded-md bg-violet-50 text-violet-700 font-bold text-[11px] flex items-center gap-1.5 w-fit border border-violet-100">
                            {card.dich_vu?.ten_dich_vu || card.dich_vu_id || 'N/A'}
                          </span>
                        )}
                      </div>
                    </td>
                    {canViewRevenue && (
                    <td className="px-4 py-4 text-right font-black text-primary border-b border-slate-100 align-top whitespace-nowrap">
                      {new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(
                        salesAmount(card)
                      )}
                    </td>
                    )}
                    <td className="px-4 py-4 text-center border-b border-slate-100 align-top">
                      {card.thu_chi ? (
                        <span className="inline-flex min-w-[86px] justify-center px-2.5 py-1.5 rounded-md bg-emerald-50 text-emerald-700 font-black text-[11px] whitespace-nowrap border border-emerald-200" title="Đã thu tiền">
                          {card.thu_chi.phuong_thuc || 'Tiền mặt'}
                        </span>
                      ) : (
                        card.phuong_thuc_thanh_toan ? (
                          <span className="inline-flex min-w-[86px] justify-center px-2.5 py-1.5 rounded-md bg-amber-50 text-amber-700 font-black text-[11px] whitespace-nowrap border border-amber-200" title="Chưa thu tiền (Dự kiến)">
                            {card.phuong_thuc_thanh_toan}
                          </span>
                        ) : (
                          <span className="inline-flex min-w-[86px] justify-center px-2.5 py-1.5 rounded-md bg-slate-100 text-slate-600 font-black text-[11px] whitespace-nowrap border border-slate-200" title="Chưa có thông tin">
                            Chưa chọn
                          </span>
                        )
                      )}
                    </td>
                    <td className="px-4 py-4 text-right font-mono font-bold text-slate-900 border-b border-slate-100 align-top whitespace-nowrap">{card.so_km?.toLocaleString()} km</td>
                    <td className="px-4 py-4 max-w-[200px] border-b border-slate-100 align-top">
                      {card.ghi_chu ? (
                        <div className="flex items-start gap-1.5 text-amber-600/70 italic text-[12px] leading-relaxed line-clamp-2" title={card.ghi_chu}>
                          <FileText size={14} className="shrink-0 mt-0.5" />
                          <span>{card.ghi_chu}</span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground/30">—</span>
                      )}
                    </td>
                    <td className="px-4 py-4 text-center border-b border-slate-100 align-top">
                      <div className="flex items-center justify-center gap-1.5">
                        <button onClick={() => handleViewCard(card)} className="h-9 w-9 inline-flex items-center justify-center text-blue-600 hover:bg-blue-50 rounded-md transition-colors border border-transparent hover:border-blue-100" title="Xem chi tiết"><Eye size={18} /></button>
                        {canEditSalesCard(card) && (
                          <button onClick={() => handleOpenModal(card)} className="h-9 w-9 inline-flex items-center justify-center text-primary hover:bg-primary/10 rounded-md transition-colors border border-transparent hover:border-blue-100" title="Chỉnh sửa"><Edit2 size={18} /></button>
                        )}
                        {isAdmin && (
                          <button onClick={() => handleDelete(card.id)} className="h-9 w-9 inline-flex items-center justify-center text-destructive hover:bg-destructive/10 rounded-md transition-colors border border-transparent hover:border-red-100" title="Xóa"><Trash2 size={18} /></button>
                        )}
                      </div>
                    </td>
                  </tr>
                      ))}
                    </React.Fragment>
                  ))
                ) : (
                  <tr>
                    <td colSpan={salesTableColCount} className="px-4 py-12 text-center text-muted-foreground border-b border-dashed border-border">
                      <div className="space-y-1">
                        {debouncedSearch.trim() ? (
                          <>
                            <p>Không tìm thấy phiếu khớp “{debouncedSearch.trim()}”.</p>
                            <p className="text-sm not-italic">Thử kiểm tra lại biển số/mã, hoặc bỏ lọc cơ sở/nhân sự.</p>
                          </>
                        ) : (
                          <>
                            <p>Không có phiếu trong khoảng ngày đang chọn.</p>
                            <p className="text-sm not-italic">Thử chọn tháng khác hoặc mở rộng Từ ngày – Đến ngày.</p>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
                {canViewRevenue && !loading && groupedSales.length > 0 && (
                  <tr className="bg-primary/5 font-black border-t-2 border-primary/20">
                    <td colSpan={7} className="px-4 py-5 text-right">
                      <div className="flex flex-col items-end">
                        <span className="text-muted-foreground text-[11px] tracking-widest uppercase mb-1">Tổng khách (toàn bộ):</span>
                        <div className="flex items-center gap-2">
                          <span className="text-blue-600 text-base">{totalCustomers} khách</span>
                          <span className="text-muted-foreground text-[11px] opacity-70">
                            (🆕{newCustomersCount} mới | 🔄{returningCustomersCount} cũ)
                          </span>
                        </div>
                      </div>
                    </td>
                    <td colSpan={3} className="px-4 py-5 text-right text-muted-foreground text-[11px] tracking-widest uppercase border-l border-primary/10">
                      Tổng doanh số toàn bộ (kết quả lọc):
                    </td>
                    <td colSpan={3} className="px-4 py-5 text-right text-primary text-xl">
                      <span className="inline-flex items-center gap-2">
                        {new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(totalAmount)}
                        {summarySpinner}
                      </span>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <Pagination
          currentPage={currentPage}
          pageSize={pageSize}
          totalCount={totalCount}
          onPageChange={setCurrentPage}
          onPageSizeChange={(size) => { setPageSize(size); setCurrentPage(1); }}
        />
      </div>

      {/* Modals */}
      {isModalOpen && (
        <React.Suspense fallback={
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/30">
            <Loader2 className="animate-spin text-primary" size={32} />
          </div>
        }>
          <SalesCardFormModal
            isOpen={isModalOpen}
            editingCard={editingCard}
            initialData={formData}
            customerOptions={customerOptions}
            onCustomerSearch={searchCustomersForForm}
            personnel={personnel}
            services={services}
            onServiceCreated={service => setServices(prev => [...prev, service])}
            onCustomerCreated={customer => setCustomers(prev => upsertCustomerInList(prev, customer))}
            onClose={handleCloseModal}
            onSubmit={handleSubmit}
            isReadOnly={isReadOnlyModal}
            onCollectPayment={isTechnician ? undefined : handleCollectPayment}
          />
        </React.Suspense>
      )}
    </div>
  );
};

export default SalesCardManagementPage;
