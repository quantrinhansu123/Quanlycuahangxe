import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Loader2, Search, Send, Trash2, Users, X } from 'lucide-react';
import { useToast } from '../../context/toast';
import {
  approveOrderMessages,
  deleteFailedOrderMessage,
  deleteFailedOrderMessages,
  listOrderMessageQueue,
  type OrderMessageQueueItem,
} from '../../data/znsOrderMessageData';

const STATUS: Record<OrderMessageQueueItem['status'], { label: string; className: string }> = {
  cho_duyet: { label: 'Chờ duyệt', className: 'bg-amber-100 text-amber-700' },
  da_gui: { label: 'Đã gửi', className: 'bg-green-100 text-green-700' },
  that_bai: { label: 'Gửi lỗi', className: 'bg-red-100 text-red-700' },
};

const money = (value: number) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(value || 0);

const toLocalDateInput = (value: string | null) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const todayInput = () => toLocalDateInput(new Date().toISOString());

export const OrderMessageApprovalPanel: React.FC = () => {
  const { showToast } = useToast();
  const [rows, setRows] = useState<OrderMessageQueueItem[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [dateFilter, setDateFilter] = useState(todayInput());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [rowToDelete, setRowToDelete] = useState<OrderMessageQueueItem | null>(null);
  const [showBulkDeleteConfirmation, setShowBulkDeleteConfirmation] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadSeq = React.useRef(0);
  const load = React.useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await listOrderMessageQueue(dateFilter);
      if (seq === loadSeq.current) setRows(data);
    } catch (error) {
      if (seq !== loadSeq.current) return;
      const message = error instanceof Error && error.message ? error.message : 'Không tải được hàng đợi duyệt tin nhắn';
      setLoadError(message);
      showToast(message, 'error');
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [showToast, dateFilter]);

  useEffect(() => { void load(); }, [load]);

  const displayedRows = useMemo(() => {
    const keyword = searchTerm.trim().toLowerCase();
    return rows.filter((row) => {
      if (dateFilter && toLocalDateInput(row.created_at) !== dateFilter) return false;
      if (!keyword) return true;
      const haystack = `${row.order_code} ${row.customer_name} ${row.phone || ''} ${row.service_name || ''}`.toLowerCase();
      return haystack.includes(keyword);
    });
  }, [rows, searchTerm, dateFilter]);

  const pendingRows = displayedRows.filter((row) => row.status !== 'da_gui');
  const selectedFailedIds = useMemo(
    () => displayedRows.filter((row) => row.status === 'that_bai' && selectedIds.has(row.id)).map((row) => row.id),
    [displayedRows, selectedIds],
  );

  useEffect(() => {
    setSelectedIds((current) => {
      const visible = new Set(displayedRows.map((row) => row.id));
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [displayedRows]);

  const toggleAll = () => {
    if (selectedIds.size === pendingRows.length && pendingRows.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(pendingRows.map((row) => row.id)));
    }
  };

  const send = async (ids: string[]) => {
    if (!ids.length || sending || deleting) return;
    setSending(true);
    try {
      const result = await approveOrderMessages(ids);
      const counts = [`Đã gửi ${result.sent} tin`];
      if (result.failed) counts.push(`${result.failed} tin lỗi`);
      if (result.unconfirmed) counts.push(`${result.unconfirmed} tin chưa xác nhận kết quả`);
      if (result.remaining) counts.push(`${result.remaining} tin chưa xử lý`);
      const message = counts.join(', ') + (result.errors.length ? `. ${result.errors.join('; ')}` : '');
      showToast(message, result.errors.length || result.failed || result.unconfirmed ? 'error' : 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể gửi tin nhắn xác nhận', 'error');
    } finally {
      setSelectedIds(new Set());
      await load();
      setSending(false);
    }
  };

  const confirmDelete = async () => {
    if (!rowToDelete) return;
    setDeleting(true);
    try {
      await deleteFailedOrderMessage(rowToDelete.id);
      setRows((current) => current.filter((row) => row.id !== rowToDelete.id));
      setSelectedIds((current) => {
        const next = new Set(current);
        next.delete(rowToDelete.id);
        return next;
      });
      setRowToDelete(null);
      showToast('Đã xóa tin nhắn gửi lại.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể xóa tin nhắn gửi lại', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const confirmBulkDelete = async () => {
    if (selectedFailedIds.length === 0) return;
    setDeleting(true);
    try {
      const deleted = await deleteFailedOrderMessages(selectedFailedIds);
      const deletedIds = new Set(selectedFailedIds);
      setRows((current) => current.filter((row) => !deletedIds.has(row.id)));
      setSelectedIds((current) => new Set([...current].filter((id) => !deletedIds.has(id))));
      setShowBulkDeleteConfirmation(false);
      showToast(`Đã xóa ${deleted} tin nhắn gửi lại.`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể xóa các tin nhắn đã chọn', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-foreground">Duyệt tin nhắn xác nhận đơn hàng</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Đơn nhân viên vừa tạo sẽ nằm trong hàng đợi. Chỉ khi quản trị viên duyệt, mẫu Zalo xác nhận đơn hàng mới được gửi.
        </p>
      </div>

      <div className="rounded-2xl border border-border bg-card p-4 lg:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-1 flex-col gap-3 sm:flex-row">
            <label className="block flex-1 text-sm font-medium text-foreground">
              Tìm kiếm
              <div className="relative mt-1.5">
                <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(event) => setSearchTerm(event.target.value)}
                  placeholder="Mã đơn, tên khách, số điện thoại, dịch vụ..."
                  className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-9 text-sm outline-none focus:border-primary"
                />
                {searchTerm ? (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X size={14} />
                  </button>
                ) : null}
              </div>
            </label>
            <label className="block text-sm font-medium text-foreground sm:w-48">
              Ngày tạo
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  type="date"
                  value={dateFilter}
                  disabled={sending}
                  onChange={(event) => setDateFilter(event.target.value)}
                  className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-primary"
                />
              </div>
            </label>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={sending || deleting || selectedFailedIds.length === 0}
              onClick={() => setShowBulkDeleteConfirmation(true)}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-red-200 px-4 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 size={16} />
              Xóa đã chọn ({selectedFailedIds.length})
            </button>
          <button
            type="button"
            disabled={sending || deleting || loading || !!loadError || selectedIds.size === 0}
            onClick={() => void send([...selectedIds])}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
            Duyệt & gửi đã chọn ({selectedIds.size})
          </button>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 size={16} className="animate-spin" /> Đang tải hàng đợi...</div>
        ) : loadError ? (
          <div className="py-10 text-center text-sm text-red-600">
            Không tải được hàng đợi: {loadError}{' '}
            <button type="button" onClick={() => void load()} className="font-semibold underline">Thử lại</button>
          </div>
        ) : displayedRows.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            {rows.length === 0 ? 'Chưa có khách hàng nào chờ duyệt trong ngày đã chọn.' : 'Không có khách hàng nào khớp bộ lọc hiện tại.'}
          </div>
        ) : (
          <div className="mt-5 overflow-x-auto rounded-xl border border-border">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-3">
                    <input type="checkbox" disabled={sending} checked={pendingRows.length > 0 && selectedIds.size === pendingRows.length} onChange={toggleAll} />
                  </th>
                  <th className="px-3 py-3">Mã đơn hàng</th>
                  <th className="px-3 py-3">Sản phẩm / Dịch vụ</th>
                  <th className="px-3 py-3">Họ tên</th>
                  <th className="px-3 py-3">Số điện thoại</th>
                  <th className="px-3 py-3 text-right">Tổng tiền</th>
                  <th className="px-3 py-3 text-center">Số lần gửi</th>
                  <th className="px-3 py-3">Trạng thái</th>
                  <th className="px-3 py-3">Duyệt gửi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {displayedRows.map((row) => {
                  const badge = STATUS[row.status];
                  const canSend = row.status !== 'da_gui';
                  return (
                    <tr key={row.id} className="align-top">
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          disabled={!canSend || sending}
                          checked={selectedIds.has(row.id)}
                          onChange={() => setSelectedIds((current) => {
                            const next = new Set(current);
                            if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
                            return next;
                          })}
                        />
                      </td>
                      <td className="px-3 py-3 font-medium text-foreground">{row.order_code}</td>
                      <td className="w-[220px] max-w-[220px] whitespace-normal break-words px-3 py-3 text-muted-foreground">{row.service_name || 'Chưa có dịch vụ'}</td>
                      <td className="px-3 py-3 font-medium text-foreground">{row.customer_name}</td>
                      <td className="px-3 py-3 text-muted-foreground">{row.phone || 'Chưa có số điện thoại'}</td>
                      <td className="px-3 py-3 text-right text-muted-foreground">{money(row.total_amount)}</td>
                      <td className="px-3 py-3 text-center text-foreground">{row.send_count}</td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <span className={`rounded-full px-2 py-1 text-xs font-semibold ${badge.className}`}>{badge.label}</span>
                        {row.last_error ? <p className="mt-1 whitespace-nowrap text-xs text-red-500">{row.last_error}</p> : null}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={!canSend || sending || deleting}
                          onClick={() => void send([row.id])}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-primary/30 px-3 py-1.5 text-sm font-semibold text-primary disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          {row.status === 'that_bai' ? <Send size={14} /> : <CheckCircle2 size={14} />}
                          {row.status === 'that_bai' ? 'Gửi lại' : 'Duyệt gửi'}
                        </button>
                        {row.status === 'that_bai' ? (
                          <button
                            type="button"
                            disabled={sending || deleting}
                            onClick={() => setRowToDelete(row)}
                            title="Xóa tin nhắn gửi lại"
                            aria-label={`Xóa tin nhắn gửi lại của đơn ${row.order_code}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <Trash2 size={15} />
                          </button>
                        ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {showBulkDeleteConfirmation ? (
        <div className="fixed inset-0 z-[2100] flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true" aria-labelledby="bulk-delete-order-message-title">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl">
            <h2 id="bulk-delete-order-message-title" className="text-lg font-bold text-foreground">Xác nhận xóa nhiều tin nhắn</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              Bạn có chắc muốn xóa <strong className="text-foreground">{selectedFailedIds.length}</strong> tin nhắn đang ở trạng thái gửi lại?
              Thao tác này không thể hoàn tác.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setShowBulkDeleteConfirmation(false)}
                className="rounded-xl border border-border px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deleting || selectedFailedIds.length === 0}
                onClick={() => void confirmBulkDelete()}
                className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {deleting ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                Xóa
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {rowToDelete ? (
        <div className="fixed inset-0 z-[2100] flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true" aria-labelledby="delete-order-message-title">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl">
            <h2 id="delete-order-message-title" className="text-lg font-bold text-foreground">Xác nhận xóa tin nhắn</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              Bạn có chắc muốn xóa tin nhắn gửi lại của đơn <strong className="text-foreground">{rowToDelete.order_code}</strong>?
              Thao tác này không thể hoàn tác.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setRowToDelete(null)}
                className="rounded-xl border border-border px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDelete()}
                className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {deleting ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                Xóa
              </button>
            </div>
          </div>
        </div>
      ) : null}
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><Users size={14} /> Mỗi lần duyệt đều được ghi nhận để quản trị viên kiểm soát số lần gửi.</div>
    </div>
  );
};
