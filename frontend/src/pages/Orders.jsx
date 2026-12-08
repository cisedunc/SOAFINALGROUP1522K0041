import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { dateVN, timeOnly, today, vnd } from '../format';
import { LABEL, Status, messageFor } from '../messages.jsx';

export default function Orders() {
  const [date, setDate] = useState(today());
  const [orders, setOrders] = useState(null);
  const [filter, setFilter] = useState('');
  const [cancelling, setCancelling] = useState(null);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState(null);

  const load = useCallback(() => api('GET', `/manager/orders?date=${date}`).then((r) => setOrders(r.items)).catch((err) => setMsg({ kind: 'error', text: err.message })), [date]);
  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [load]);

  async function cancel(o) {
    try {
      await api('POST', `/staff/orders/${o.id}/cancel`, { body: { reason } });
      setMsg({ kind: 'ok', text: `Đã huỷ đơn ${o.pickupCode} của ${o.employeeName}: hoàn ${vnd(o.total)} vào ví, nguyên liệu trả lại kho, đã email cho khách.` });
      setCancelling(null);
      setReason('');
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    } finally {
      load();
    }
  }

  const counts = {};
  for (const o of orders || []) counts[o.status] = (counts[o.status] || 0) + 1;
  const shown = (orders || []).filter((o) => !filter || o.status === filter);
  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Đơn trong ngày</h1>
          <p className="page-sub">Huỷ được đơn đã thanh toán mà bếp chưa nấu (hết món, khách báo nhầm)</p>
        </div>
        <span className="spacer" />
        <input type="date" className="input" style={{ width: 'auto' }} value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
      </div>
      {msg && <p className={`alert alert--${msg.kind}`} role="status" style={{ marginBottom: '1rem' }}>{msg.text}</p>}
      <div className="row" style={{ marginBottom: '0.75rem' }}>
        <button type="button" className={`button button--small ${!filter ? 'button--primary' : ''}`} onClick={() => setFilter('')}>Tất cả ({orders?.length || 0})</button>
        {Object.entries(counts).map(([s, n]) => (
          <button key={s} type="button" className={`button button--small ${filter === s ? 'button--primary' : ''}`} onClick={() => setFilter(s)}>{LABEL[s] || s} ({n})</button>
        ))}
      </div>
      <section className="panel table-wrap">
        {!orders ? <p className="loading">Đang tải…</p> : (
          <table className="table">
            <thead><tr><th>Lúc</th><th>Mã</th><th>Nhân viên</th><th>Món</th><th className="num">Tiền</th><th>Trạng thái</th><th /></tr></thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={7} className="muted">Không có đơn ngày {dateVN(date)}.</td></tr>}
              {shown.map((o) => (
                <tr key={o.id}>
                  <td className="small">{timeOnly(o.createdAt)}</td>
                  <td className="code">{o.pickupCode}</td>
                  <td>{o.employeeName}</td>
                  <td className="small">{o.items.map((i) => `${i.quantity} × ${i.dishName}`).join(', ')}{o.note && <><br /><span className="muted">Ghi chú: {o.note}</span></>}</td>
                  <td className="num">{vnd(o.total)}</td>
                  <td>
                    <Status s={o.status} />
                    {o.status === 'FAILED' && <div className="small muted">{messageFor(o.failureCode, { message: o.failureMessage })}</div>}
                    {o.status === 'CANCELLED' && <div className="small muted">{o.cancelReason}</div>}
                  </td>
                  <td style={{ minWidth: 200 }}>
                    {o.status === 'PAID' && cancelling !== o.id && <button type="button" className="button button--small button--danger" onClick={() => { setCancelling(o.id); setReason(''); }}>Huỷ đơn</button>}
                    {cancelling === o.id && (
                      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); cancel(o); }}>
                        <input className="input" aria-label="Lý do huỷ" placeholder="Lý do (gửi cho khách)" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
                        <div className="row">
                          <button className="button button--small button--danger" disabled={reason.trim().length < 3}>Huỷ & hoàn tiền</button>
                          <button type="button" className="link-button small" onClick={() => setCancelling(null)}>Thôi</button>
                        </div>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
