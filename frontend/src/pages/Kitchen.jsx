import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { timeOnly } from '../format';

const LANES = [
  ['QUEUED', 'Chờ nấu'],
  ['PREPARING', 'Đang nấu'],
  ['READY', 'Sẵn sàng · chờ nhận'],
];

export default function Kitchen() {
  const [tickets, setTickets] = useState(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState(null); // { kind, text }
  const [cancelling, setCancelling] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api('GET', '/kitchen/tickets').then((r) => setTickets(r.items)).catch((err) => setMsg({ kind: 'error', text: err.message })), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  async function run(fn, ok) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      if (ok) setMsg({ kind: 'ok', text: ok(r) });
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    } finally {
      setBusy(false);
      load();
    }
  }

  const move = (t, step) => run(() => api('POST', `/kitchen/tickets/${t.orderId}/${step}`));
  const serve = (c) =>
    run(
      () => api('POST', '/kitchen/serve', { body: { pickupCode: c.trim() } }),
      (r) => {
        setCode('');
        return `Đã giao khay cho ${r.employeeName} (${r.pickupCode}): ${r.items.map((i) => `${i.quantity} × ${i.dishName}`).join(', ')}. Kho đã trừ nguyên liệu.`;
      },
    );
  const cancel = (t) =>
    run(
      () => api('POST', `/staff/orders/${t.orderId}/cancel`, { body: { reason } }),
      () => {
        setCancelling(null);
        setReason('');
        return `Đã huỷ đơn ${t.pickupCode}, tiền đã hoàn vào ví của ${t.employeeName}, nguyên liệu trả lại kho.`;
      },
    );

  if (!tickets) return <p className="loading">Đang tải…</p>;

  // What still has to be cooked, by dish: the kitchen cooks in batches, not ticket by ticket
  const toCook = {};
  for (const t of tickets.filter((x) => x.status === 'QUEUED' || x.status === 'PREPARING')) {
    for (const i of t.items) toCook[i.dishName] = (toCook[i.dishName] || 0) + i.quantity;
  }
  const served = tickets.filter((t) => t.status === 'SERVED').length;
  const cancelled = tickets.filter((t) => t.status === 'CANCELLED').length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Bảng bếp</h1>
          <p className="page-sub">Đã giao {served} khay · đã huỷ {cancelled} · tự làm mới mỗi 5 giây</p>
        </div>
        <span className="spacer" />
        <form className="serve" onSubmit={(e) => { e.preventDefault(); if (code.trim()) serve(code); }}>
          <label className="sr-only" htmlFor="pickup">Mã nhận món</label>
          <input id="pickup" className="input input--code" maxLength={6} placeholder="MÃ NHẬN" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoComplete="off" />
          <button className="button button--primary button--big" disabled={busy || code.trim().length !== 6}>Giao khay</button>
        </form>
      </div>
      {msg && <p className={`alert alert--${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'} style={{ marginBottom: '1rem' }}>{msg.text}</p>}
      {Object.keys(toCook).length > 0 && (
        <p className="panel small" style={{ marginBottom: '1rem' }}>
          <strong>Cần nấu: </strong>
          {Object.entries(toCook).map(([n, q]) => `${q} ${n}`).join(' · ')}
        </p>
      )}
      <div className="board">
        {LANES.map(([status, title]) => {
          const list = tickets.filter((t) => t.status === status);
          return (
            <section key={status} className="lane" aria-label={title}>
              <h2 className="lane__title"><span>{title}</span><span>{list.length}</span></h2>
              {list.length === 0 && <p className="small muted">Trống</p>}
              {list.map((t) => (
                <article key={t.orderId} className={`kt kt--${status.toLowerCase()}`} data-testid={`ticket-${t.pickupCode}`}>
                  <div className="kt__head">
                    <span className="code">{t.pickupCode}</span>
                    <span className="small muted">{t.employeeName} · {timeOnly(t.createdAt)}</span>
                  </div>
                  <div className="kt__items">{t.items.map((i) => `${i.quantity} × ${i.dishName}`).join(', ')}</div>
                  {t.note && <div className="kt__note">{t.note}</div>}
                  <div className="row">
                    {status === 'QUEUED' && <button type="button" className="button button--small button--primary" disabled={busy} onClick={() => move(t, 'start')}>Bắt đầu nấu</button>}
                    {status === 'PREPARING' && <button type="button" className="button button--small button--primary" disabled={busy} onClick={() => move(t, 'ready')}>Đã xong · báo khách</button>}
                    {status === 'READY' && <button type="button" className="button button--small" disabled={busy} onClick={() => serve(t.pickupCode)}>Giao khay</button>}
                    {status === 'QUEUED' && cancelling !== t.orderId && (
                      <button type="button" className="button button--small button--danger" onClick={() => { setCancelling(t.orderId); setReason(''); }}>Huỷ đơn</button>
                    )}
                  </div>
                  {cancelling === t.orderId && (
                    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); cancel(t); }}>
                      <label className="field">
                        <span className="field__label">Lý do huỷ (gửi cho khách)</span>
                        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: hết sườn nướng" autoFocus />
                      </label>
                      <div className="row">
                        <button className="button button--small button--danger" disabled={busy || reason.trim().length < 3}>Huỷ & hoàn tiền</button>
                        <button type="button" className="link-button small" onClick={() => setCancelling(null)}>Thôi</button>
                      </div>
                    </form>
                  )}
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}
