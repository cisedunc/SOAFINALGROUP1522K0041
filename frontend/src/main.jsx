import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import '@fontsource/be-vietnam-pro/vietnamese-400.css';
import '@fontsource/be-vietnam-pro/vietnamese-500.css';
import '@fontsource/be-vietnam-pro/vietnamese-600.css';
import '@fontsource/be-vietnam-pro/vietnamese-700.css';
import '@fontsource/be-vietnam-pro/latin-400.css';
import '@fontsource/be-vietnam-pro/latin-500.css';
import '@fontsource/be-vietnam-pro/latin-600.css';
import '@fontsource/be-vietnam-pro/latin-700.css';
import './styles.css';
import { AuthProvider, useAuth } from './auth';
import Header from './components/Header';
import Login from './pages/Login';
import Menu from './pages/Menu';
import MyOrders from './pages/MyOrders';
import Kitchen from './pages/Kitchen';
import Report from './pages/Report';
import Stock from './pages/Stock';
import MenuAdmin from './pages/MenuAdmin';
import Orders from './pages/Orders';
import Wallets from './pages/Wallets';

import { HOME } from './roles';

function Protected({ children, roles }) {
  const { user, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <p className="loading">Đang tải…</p>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (roles && !roles.includes(user.role)) return <Navigate to={HOME[user.role]} replace />;
  return (
    <>
      <Header />
      <main className="main">{children}</main>
    </>
  );
}

function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/" element={<Protected roles={['EMPLOYEE']}><Menu /></Protected>} />
      <Route path="/orders" element={<Protected roles={['EMPLOYEE']}><MyOrders /></Protected>} />
      <Route path="/kitchen" element={<Protected roles={['KITCHEN', 'MANAGER']}><Kitchen /></Protected>} />
      <Route path="/manager/report" element={<Protected roles={['MANAGER']}><Report /></Protected>} />
      <Route path="/manager/stock" element={<Protected roles={['MANAGER']}><Stock /></Protected>} />
      <Route path="/manager/menu" element={<Protected roles={['MANAGER']}><MenuAdmin /></Protected>} />
      <Route path="/manager/orders" element={<Protected roles={['MANAGER']}><Orders /></Protected>} />
      <Route path="/manager/wallets" element={<Protected roles={['MANAGER']}><Wallets /></Protected>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
