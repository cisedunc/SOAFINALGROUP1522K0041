import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { vnd } from '../format';

const NAV = {
  EMPLOYEE: [['/', 'Thực đơn hôm nay'], ['/orders', 'Đơn của tôi']],
  KITCHEN: [['/kitchen', 'Bảng bếp']],
  MANAGER: [
    ['/manager/report', 'Báo cáo'],
    ['/manager/stock', 'Kho nguyên liệu'],
    ['/manager/menu', 'Món & thực đơn'],
    ['/manager/orders', 'Đơn hôm nay'],
    ['/kitchen', 'Bảng bếp'],
    ['/manager/wallets', 'Ví nhân viên'],
  ],
};
const BADGE = { KITCHEN: 'Bếp', MANAGER: 'Quản lý' };

export default function Header() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  return (
    <header className="topbar">
      <div className="topbar__inner">
        <NavLink to="/" className="brand" aria-label="Bếp Trưa – trang chủ">
          <span className="brand__mark" aria-hidden="true">B</span>
          <span>Bếp Trưa</span>
        </NavLink>
        <nav className="nav" aria-label="Chính">
          {NAV[user.role].map(([to, label]) => <NavLink key={to} to={to} end>{label}</NavLink>)}
        </nav>
        <div className="topbar__user">
          <span>{user.fullName}</span>
          {user.role === 'EMPLOYEE' ? <span className="topbar__wallet" data-testid="wallet">Ví: {vnd(user.balance)}</span> : <span className="badge">{BADGE[user.role]}</span>}
          <button type="button" className="link-button" onClick={() => { logout(); navigate('/login'); }}>Đăng xuất</button>
        </div>
      </div>
    </header>
  );
}
