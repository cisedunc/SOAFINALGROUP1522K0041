import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { HOME } from '../roles';

export default function Login() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={location.state?.from || HOME[user.role]} replace />;

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!username.trim() || !password) {
      setError('Nhập tên đăng nhập và mật khẩu.');
      return;
    }
    setBusy(true);
    try {
      await login(username.trim(), password);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login__intro">
        <p className="brand"><span className="brand__mark" aria-hidden="true">B</span><span>Bếp Trưa</span></p>
        <h1 className="login__title">Đặt cơm trưa, bếp biết ngay cần gì.</h1>
        <p className="login__lede">
          Thực đơn tính từ nguyên liệu còn trong kho, nên món nào hiển thị là món đó còn nấu được. Mỗi đơn giữ sẵn
          nguyên liệu, xuất kho theo lô hết hạn trước, và cuối ngày quản lý thấy giá vốn thật của từng món.
        </p>
        <ol className="login__flow">
          <li>Nhân viên chọn món, trả bằng ví, nhận mã lấy món</li>
          <li>Bếp nấu theo phiếu, báo “sẵn sàng” qua email</li>
          <li>Quầy nhập mã, giao khay, kho tự trừ nguyên liệu</li>
          <li>Kho sắp hết thì tự gửi đơn đặt hàng cho nhà cung cấp</li>
        </ol>
      </div>
      <form className="login__form" onSubmit={submit} noValidate>
        <h2>Đăng nhập</h2>
        <label className="field">
          <span className="field__label">Tên đăng nhập</span>
          <input className="input" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <span className="field__label">Mật khẩu</span>
          <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="alert alert--error" role="alert">{error}</p>}
        <button className="button button--primary button--block" disabled={busy}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập'}</button>
        <p className="hint">Nhân viên: an, binh, chau… · Bếp: bep, quay · Quản lý: quanly · Mật khẩu: 123456</p>
      </form>
    </div>
  );
}
