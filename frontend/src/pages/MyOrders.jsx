import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { dateTime, dateVN, vnd } from '../format';
import { LABEL, Status, messageFor } from '../messages.jsx';

const FLOW = ['PAID', 'PREPARING', 'READY', 'SERVED'];

export default function MyOrders() {
  const { refresh } = useAuth();
  const [orders, setOrders] = useState(null);
  const [wallet, setWallet] = useState([]);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api('GET', '/orders/me').then((r) => setOrders(r.items)).catch((err) => setError(err.message));
    api('GET', '/wallet/me/entries').then((r) => setWallet(r.items)).catch(() => {});
    refresh().catch(() => {});
  }, [refresh]);
  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [load]);

  if (!orders) return <p className="loading">{error || 'Đang tải…'}</p>;

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Đơn của tôi</h1>
          <p className="page-sub">Trang tự cập nhật khi bếp nấu xong</p>
        </div>
      </div>
      <div className="grid-2">
        <section className="orders" aria-label="Đơn">
          {orders.length === 0 && <p className="panel empty">Bạn chưa đặt đơn nào.</p>}
          {orders.map((o) => {
            const at = FLOW.indexOf(o.status);
            return (
              <article key={o.id} className="order" data-testid="my-order">
                <div>
                  <div className="row">
                    <strong>{o.items.map((i) => `${i.quantity} × ${i.dishName}`).join(', ')}</strong>
                    <Status s={o.status} />
                  </div>
                  <p className="small muted">{dateVN(o.businessDate)} · {vnd(o.total)}{o.note ? ` · Ghi chú: ${o.note}` : ''}</p>
                  {at >= 0 && (
                    <ol className="steps" aria-label="Tiến trình">
                      {FLOW.map((s, i) => <li key={s} className={i <= at ? 'done' : ''}>{LABEL[s]}</li>)}
                    </ol>
                  )}
                  {o.status === 'FAILED' && <p className="small text-bad">{messageFor(o.failureCode, { message: o.failureMessage })}</p>}
                  {o.status === 'CANCELLED' && <p className="small text-bad">Huỷ: {o.cancelReason}. Tiền đã hoàn vào ví.</p>}
                </div>
                {o.pickupCode && o.status !== 'SERVED' && (
                  <div className="order__code">
                    <div className="small muted">Mã nhận món</div>
                    <div className="code" style={{ fontSize: '1.6rem' }}>{o.pickupCode}</div>
                  </div>
                )}
              </article>
            );
          })}
        </section>
        <aside className="panel">
          <h2 className="panel__title">Lịch sử ví</h2>
          <table className="table">
            <tbody>
              {wallet.map((w) => (
                <tr key={w.id}>
                  <td className="small">{dateTime(w.createdAt)}<br /><span className="muted">{w.description}</span></td>
                  <td className={`num nowrap ${w.type === 'PAYMENT' ? 'text-bad' : 'text-ok'}`}>{w.type === 'PAYMENT' ? '−' : '+'}{vnd(w.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </aside>
      </div>
    </>
  );
}
