import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { dateVN, newKey, vnd } from '../format';

const MAX_PER_DISH = 5;

export default function Menu() {
  const { user, refresh } = useAuth();
  const [menu, setMenu] = useState(null);
  const [picked, setPicked] = useState({}); // dishId -> quantity
  const [note, setNote] = useState('');
  const [key, setKey] = useState(newKey); // one Idempotency-Key per tray: a double click or a retry cannot order twice
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [placed, setPlaced] = useState(null);

  const load = useCallback(() => api('GET', '/menu/today').then(setMenu).catch((err) => setError(err.message)), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 15000); // portions left change as colleagues order
    return () => clearInterval(t);
  }, [load]);

  const lines = useMemo(
    () => (menu?.items || []).filter((d) => picked[d.dishId]).map((d) => ({ ...d, quantity: picked[d.dishId] })),
    [menu, picked],
  );
  const total = lines.reduce((s, l) => s + l.price * l.quantity, 0);
  const short = total > user.balance;

  function change(dishId, delta) {
    setPlaced(null);
    setError('');
    setKey(newKey());
    setPicked((p) => {
      const n = Math.max(0, (p[dishId] || 0) + delta);
      const next = { ...p, [dishId]: n };
      if (!n) delete next[dishId];
      return next;
    });
  }

  async function order() {
    setBusy(true);
    setError('');
    try {
      const r = await api('POST', '/orders', {
        body: { items: lines.map((l) => ({ dishId: l.dishId, quantity: l.quantity })), note },
        headers: { 'idempotency-key': key },
      });
      setPlaced(r.order);
      setPicked({});
      setNote('');
      setKey(newKey());
    } catch (err) {
      setError(err.message);
      if (err.code !== 'NETWORK_ERROR') setKey(newKey()); // the server answered: the next click is a new attempt
    } finally {
      setBusy(false);
      refresh().catch(() => {});
      load();
    }
  }

  if (!menu) return <p className="loading">{error || 'Đang tải thực đơn…'}</p>;

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Thực đơn hôm nay</h1>
          <p className="page-sub">{dateVN(menu.date)} · số phần còn lại tính từ nguyên liệu trong kho</p>
        </div>
      </div>
      <div className="grid-2">
        <section aria-label="Các món">
          {menu.items.length === 0 && <p className="panel empty">Hôm nay bếp chưa lên thực đơn.</p>}
          <ul className="dishes">
            {menu.items.map((d) => {
              const q = picked[d.dishId] || 0;
              const soldOut = d.portionsAvailable === 0;
              const off = soldOut || !d.orderingOpen;
              const max = Math.min(MAX_PER_DISH, d.portionsAvailable);
              return (
                <li key={d.dishId} className={`dish ${off ? 'dish--off' : ''} ${q ? 'dish--picked' : ''}`} data-testid={`dish-${d.dishId}`}>
                  <h2 className="dish__name">{d.name}</h2>
                  <p className="dish__desc">{d.description}</p>
                  <div className="row">
                    <span className="dish__price">{vnd(d.price)}</span>
                    <span className="spacer" />
                    {!d.orderingOpen ? (
                      <span className="badge badge--warn">Bán {d.saleFrom}–{d.saleUntil}</span>
                    ) : soldOut ? (
                      <span className="badge badge--bad">Hết món</span>
                    ) : (
                      <span className={`dish__left ${d.portionsAvailable <= 5 ? 'text-warn' : 'muted'}`}>Còn {d.portionsAvailable} phần</span>
                    )}
                  </div>
                  <div className="row">
                    <div className="stepper">
                      <button type="button" aria-label={`Bớt ${d.name}`} onClick={() => change(d.dishId, -1)} disabled={!q}>−</button>
                      <output aria-label={`Số phần ${d.name}`}>{q}</output>
                      <button type="button" aria-label={`Thêm ${d.name}`} onClick={() => change(d.dishId, 1)} disabled={off || q >= max}>+</button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <aside className="tray stack" aria-label="Khay của bạn">
          {placed && (
            <div className="ticket" role="status" data-testid="ticket">
              <span className="ticket__label">Đặt món thành công · mã nhận món</span>
              <span className="ticket__code" data-testid="pickup-code">{placed.pickupCode}</span>
              <span className="small muted">Đưa mã này ở quầy khi bếp báo “sẵn sàng” (có email). Đã trừ {vnd(placed.total)} từ ví.</span>
              <Link to="/orders" className="small">Theo dõi đơn</Link>
            </div>
          )}
          <div className="panel stack">
            <h2 className="panel__title">Khay của bạn</h2>
            {lines.length === 0 ? (
              <p className="muted small">Chọn món bằng nút + bên trái.</p>
            ) : (
              <div>
                {lines.map((l) => (
                  <div key={l.dishId} className="tray__line">
                    <span>{l.quantity} × {l.name}</span>
                    <span className="num">{vnd(l.price * l.quantity)}</span>
                  </div>
                ))}
                <div className="tray__total"><span>Tổng</span><span data-testid="total">{vnd(total)}</span></div>
              </div>
            )}
            <label className="field">
              <span className="field__label">Ghi chú cho bếp (không đổi món)</span>
              <textarea className="input" maxLength={150} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ví dụ: thêm cơm, ít cay, không hành" />
              <span className="small muted">{note.length}/150</span>
            </label>
            <p className="small">
              Số dư ví: <strong>{vnd(user.balance)}</strong>
              {short && lines.length > 0 && <span className="text-bad"> · không đủ, nạp thêm tại quầy thu ngân</span>}
            </p>
            {error && <p className="alert alert--error" role="alert">{error}</p>}
            <button type="button" className="button button--primary button--big button--block" disabled={busy || !lines.length || short} onClick={order}>
              {busy ? 'Đang đặt…' : `Đặt món · trả ${vnd(total)} bằng ví`}
            </button>
            <p className="hint">Đơn đã đặt không đổi món được. Nếu bếp không phục vụ được, quản lý huỷ đơn và tiền tự hoàn vào ví.</p>
          </div>
        </aside>
      </div>
    </>
  );
}
