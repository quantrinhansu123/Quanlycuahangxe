import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import TopProgressBar from './components/ui/TopProgressBar';
import ProtectedRoute from './components/layout/ProtectedRoute';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HIDE_KHO_VAN, HIDE_SO_QUY } from './data/featureFlags';
import { routePageKey } from './lib/routePageKey';

// Lazy load all pages for optimal performance
const MainLayout = lazy(() => import('./components/layout/MainLayout'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const AttendanceManagementPage = lazy(() => import('./pages/AttendanceManagementPage'));
const AddAttendancePage = lazy(() => import('./pages/AddAttendancePage'));
const CandidatesPage = lazy(() => import('./pages/CandidatesPage'));
const CheckInPage = lazy(() => import('./pages/CheckInPage'));
const CustomerManagementPage = lazy(() => import('./pages/CustomerManagementPage'));
const InventoryManagementPage = lazy(() => import('./pages/InventoryManagementPage'));
const FinancialManagementPage = lazy(() => import('./pages/FinancialManagementPage'));
const ServiceManagementPage = lazy(() => import('./pages/ServiceManagementPage'));
const SalesCardManagementPage = lazy(() => import('./pages/SalesCardManagementPage'));
const SalesCardCTManagementPage = lazy(() => import('./pages/SalesCardCTManagementPage'));
const ModulePage = lazy(() => import('./pages/ModulePage'));
const PayrollPage = lazy(() => import('./pages/PayrollPage'));
const PayrollSettingsPage = lazy(() => import('./pages/PayrollSettingsPage'));
const SalaryComponentPage = lazy(() => import('./pages/SalaryComponentPage'));
const AllowancePolicyPage = lazy(() => import('./pages/AllowancePolicyPage'));
const PayrollAttendanceSalaryPage = lazy(() => import('./pages/PayrollAttendanceSalaryPage'));
const PayrollRevenueReconciliationPage = lazy(() => import('./pages/PayrollRevenueReconciliationPage'));
const PayrollAttendanceReconciliationPage = lazy(() => import('./pages/PayrollAttendanceReconciliationPage'));
const RevenueReportPage = lazy(() => import('./pages/RevenueReportPage'));
const PermissionSettingsPage = lazy(() => import('./pages/PermissionSettingsPage'));
const BranchManagementPage = lazy(() => import('./pages/BranchManagementPage'));
const AttendanceSettingsPage = lazy(() => import('./pages/AttendanceSettingsPage'));
const PersonnelManagementPage = lazy(() => import('./pages/PersonnelManagementPage'));
const WarehouseStockListPage = lazy(() => import('./pages/WarehouseStockListPage'));
const SparePartsListPage = lazy(() => import('./pages/SparePartsListPage'));
const PurchaseReceiptManagementPage = lazy(() => import('./pages/PurchaseReceiptManagementPage'));
const ZnsBulkSendPage = lazy(() => import('./pages/ZnsBulkSendPage'));
const ZaloOauthCallbackPage = lazy(() => import('./pages/ZaloOauthCallbackPage'));


function AppRoutes() {
  const location = useLocation();
  return (
    <ErrorBoundary key={routePageKey(location.pathname)}>
      <Suspense fallback={<TopProgressBar />}>
        <Routes>
          {/* Public route â€” khÃ´ng cáº§n login */}
          <Route path="/login" element={<LoginPage />} />

          {/* Protected routes â€” pháº£i Ä‘Äƒng nháº­p */}
          <Route element={<ProtectedRoute><MainLayout /></ProtectedRoute>}>
            <Route path="/" element={<ProtectedRoute viewKey="dashboard"><Dashboard /></ProtectedRoute>} />

            <Route
              path="/ban-hang"
              element={
                <ProtectedRoute anyViewKey={['ban-hang', 'khach-hang', 'don-hang']}>
                  <ModulePage />
                </ProtectedRoute>
              }
            >
              <Route path="khach-hang" element={<ProtectedRoute viewKey="khach-hang"><CustomerManagementPage /></ProtectedRoute>} />
              <Route path="phieu-ban-hang" element={<ProtectedRoute viewKey="don-hang"><SalesCardManagementPage /></ProtectedRoute>} />
              <Route path="phieu-ban-hang-ct" element={<ProtectedRoute viewKey="don-hang"><SalesCardCTManagementPage /></ProtectedRoute>} />
            </Route>

            {/* Thu chi / Sổ quỹ — HIDE_SO_QUY redirects /so-quy until re-enabled */}
            <Route path="/thu-chi" element={<ProtectedRoute viewKey="thu-chi"><FinancialManagementPage /></ProtectedRoute>} />
            <Route
              path="/so-quy"
              element={
                HIDE_SO_QUY
                  ? <Navigate to="/thu-chi" replace />
                  : <ProtectedRoute viewKey="so-quy"><FinancialManagementPage /></ProtectedRoute>
              }
            />

            <Route path="/dich-vu" element={<ProtectedRoute viewKey="dich-vu"><ServiceManagementPage /></ProtectedRoute>} />

            <Route
              path="/nhan-su"
              element={
                <ProtectedRoute anyViewKey={['nhan-su', 'nhan-su-ung-vien', 'cham-cong']}>
                  <ModulePage />
                </ProtectedRoute>
              }
            >
              <Route path="them-cham-cong" element={<ProtectedRoute viewKey="cham-cong"><AddAttendancePage /></ProtectedRoute>} />
              <Route path="bang-cham-cong" element={<ProtectedRoute viewKey="cham-cong"><AttendanceManagementPage /></ProtectedRoute>} />
              <Route path="danh-sach" element={<ProtectedRoute viewKey="nhan-su"><PersonnelManagementPage /></ProtectedRoute>} />
              {/* Quáº£n lÃ½ nhÃ¢n viÃªn â€” chá»‰ admin */}
              <Route path="ung-vien" element={<ProtectedRoute viewKey="nhan-su-ung-vien"><CandidatesPage /></ProtectedRoute>} />
            </Route>

            <Route path="/cham-cong" element={<ProtectedRoute viewKey="cham-cong"><CheckInPage /></ProtectedRoute>} />

            {/* Kho vận + Nhập hàng — HIDE_KHO_VAN redirects every subpath until re-enabled */}
            {HIDE_KHO_VAN ? (
              <>
                <Route path="/kho-van" element={<Navigate to="/" replace />} />
                <Route path="/kho-van/nhap-hang" element={<Navigate to="/" replace />} />
                <Route path="/kho-van/xuat-nhap-kho" element={<Navigate to="/" replace />} />
                <Route path="/kho-van/danh-sach-phu-tung" element={<Navigate to="/" replace />} />
                <Route path="/kho-van/danh-sach-kho" element={<Navigate to="/" replace />} />
                <Route path="/kho-van/*" element={<Navigate to="/" replace />} />
              </>
            ) : (
              <Route path="/kho-van" element={<ProtectedRoute viewKey="kho-van"><ModulePage /></ProtectedRoute>}>
                <Route path="nhap-hang" element={<ProtectedRoute viewKey="kho-van"><PurchaseReceiptManagementPage /></ProtectedRoute>} />
                <Route path="xuat-nhap-kho" element={<ProtectedRoute viewKey="kho-van"><InventoryManagementPage /></ProtectedRoute>} />
                <Route path="danh-sach-phu-tung" element={<ProtectedRoute viewKey="kho-van"><SparePartsListPage /></ProtectedRoute>} />
                <Route path="danh-sach-kho" element={<ProtectedRoute viewKey="kho-van"><WarehouseStockListPage /></ProtectedRoute>} />
              </Route>
            )}

            {/* Tiá»n lÆ°Æ¡ng */}
            <Route path="/tien-luong" element={<ProtectedRoute viewKey="tien-luong"><ModulePage /></ProtectedRoute>}>
              {/* bang-luong: admin xem táº¥t cáº£, nhÃ¢n viÃªn xem cá»§a mÃ¬nh (RLS lá»c data) */}
              <Route path="bang-luong" element={<ProtectedRoute viewKey="tien-luong"><PayrollPage /></ProtectedRoute>} />
              <Route
                path="bang-luong-cham-cong"
                element={<ProtectedRoute adminOnly viewKey="tien-luong"><PayrollAttendanceSalaryPage /></ProtectedRoute>}
              />
              <Route
                path="doi-soat-doanh-so"
                element={<ProtectedRoute adminOnly viewKey="tien-luong"><PayrollRevenueReconciliationPage /></ProtectedRoute>}
              />
              <Route
                path="doi-soat-cham-cong"
                element={<ProtectedRoute adminOnly viewKey="tien-luong"><PayrollAttendanceReconciliationPage /></ProtectedRoute>}
              />
              {/* CÃ¡c trang cáº¥u hÃ¬nh â€” chá»‰ admin */}
              <Route path="thong-so" element={<ProtectedRoute adminOnly viewKey="tien-luong-cau-hinh"><PayrollSettingsPage /></ProtectedRoute>} />
              <Route path="thanh-phan" element={<ProtectedRoute adminOnly viewKey="tien-luong-cau-hinh"><SalaryComponentPage /></ProtectedRoute>} />
              <Route path="chinh-sach" element={<ProtectedRoute adminOnly viewKey="tien-luong-cau-hinh"><AllowancePolicyPage /></ProtectedRoute>} />
            </Route>

            {/* BÃ¡o cÃ¡o doanh thu â€” chá»‰ admin */}
            <Route path="/bao-cao" element={<ProtectedRoute viewKey="bao-cao"><RevenueReportPage /></ProtectedRoute>}>
              <Route index element={<Navigate to="san-pham" replace />} />
              <Route path=":tab" element={null} />
            </Route>

            <Route
              path="/cai-dat/phan-quyen"
              element={
                <ProtectedRoute adminOnly viewKey="cai-dat-phan-quyen">
                  <PermissionSettingsPage />
                </ProtectedRoute>
              }
            />
            <Route path="/cai-dat/co-so" element={<ProtectedRoute adminOnly><BranchManagementPage /></ProtectedRoute>} />
            <Route path="/cai-dat/cham-cong" element={<ProtectedRoute adminOnly><AttendanceSettingsPage /></ProtectedRoute>} />

            {/* Gửi ZNS hàng loạt — chỉ admin */}
            <Route
              path="/zns/gui-hang-loat"
              element={
                <ProtectedRoute adminOnly viewKey="zns-gui-hang-loat">
                  <ZnsBulkSendPage />
                </ProtectedRoute>
              }
            />
            {/* Redirect từ Zalo sau khi cấp quyền OAuth — chỉ cần đăng nhập, tự kiểm tra admin bên trong */}
            <Route path="/zalo/oauth-callback" element={<ZaloOauthCallbackPage />} />

            {/* Fallback route */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}

function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}

export default App;
