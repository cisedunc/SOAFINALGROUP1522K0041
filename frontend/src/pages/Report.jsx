import { useEffect, useState } from 'react';
import { api } from '../api';
import { dateVN, qty, today, vnd } from '../format';
import { LABEL } from '../messages.jsx';

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const costClass = (p) => (p === null ? '' : p > 55 ? 'bar--bad' : p > 40 ? 'bar--warn' : '');

export default function Report() {
  const [date, setDate] = useState(today());
  const [r, setR] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    const load = () => api('GET', `/manager/reports/daily?date=${date}`).then(setR).catch((err) => setError(err.message));
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [date]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Báo cáo trong ngày</h1>
          <p className="page-sub">Giá vốn lấy từ đúng các lô nguyên liệu đã xuất cho từng đơn, không phải ước tính</p>
        </div>
        <span className="spacer" />
        <label className="field">
          <span className="field__label">Ngày</span>
          <input type="date" className="input" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      {error && <p className="alert alert--error">{error}</p>}
      {!r ? (
        <p className="loading">Đang tải…</p>
      ) : (
        <div className="stack">
          <div className="stats">
            <div className="stat"><div className="stat__label">Doanh thu ({r.orders.total - (r.orders.byStatus.CANCELLED || 0) - (r.orders.byStatus.FAILED || 0)} đơn đã bán)</div><div className="stat__value">{vnd(r.revenue)}</div><div className="stat__note">đã giao: {vnd(r.servedRevenue)}</div></div>
            <div className="stat"><div className="stat__label">Giá vốn món đã giao</div><div className="stat__value">{vnd(r.foodCost)}</div><div className="stat__note">{pct(r.foodCost, r.servedRevenue) ?? '—'}% doanh thu đã giao</div></div>
            <div className="stat"><div className="stat__label">Lãi gộp</div><div className="stat__value text-ok">{vnd(r.grossMargin)}</div></div>
            <div className="stat"><div className="stat__label">Hao hụt (huỷ, hết hạn)</div><div className={`stat__value ${r.wasteValue ? 'text-bad' : ''}`}>{vnd(r.wasteValue)}</div></div>
            <div className="stat"><div className="stat__label">Hoàn tiền (đơn huỷ)</div><div className="stat__value">{vnd(r.refunded)}</div></div>
          </div>
          <p className="small muted">
            Đơn theo trạng thái: {Object.entries(r.orders.byStatus).map(([s, n]) => `${LABEL[s] || s} ${n}`).join(' · ') || 'chưa có đơn'}
          </p>

          <section className="panel">
            <h2 className="panel__title">Từng món · {dateVN(r.date)}</h2>
            <div className="table-wrap">
              <table className="table" data-testid="per-dish">
                <thead>
                  <tr><th>Món</th><th className="num">Phần bán</th><th className="num">Doanh thu đã giao</th><th className="num">Giá vốn</th><th className="num">Lãi gộp</th><th style={{ width: '22%' }}>Tỉ lệ giá vốn</th></tr>
                </thead>
                <tbody>
                  {r.perDish.length === 0 && <tr><td colSpan={6} className="muted">Chưa có món nào bán trong ngày.</td></tr>}
                  {r.perDish.map((d) => (
                    <tr key={d.dishId}>
                      <td>{d.dishName}</td>
                      <td className="num">{d.portions}</td>
                      <td className="num">{vnd(d.servedRevenue)}</td>
                      <td className="num">{vnd(d.foodCost)}</td>
                      <td className="num">{vnd(d.grossMargin)}</td>
                      <td>
                        {d.foodCostPct === null ? <span className="small muted">chưa giao phần nào</span> : (
                          <div className="row" style={{ flexWrap: 'nowrap' }}>
                            <div className={`bar ${costClass(d.foodCostPct)}`} style={{ flex: 1 }}><span style={{ width: `${Math.min(100, d.foodCostPct)}%` }} /></div>
                            <span className="small num">{d.foodCostPct}%</span>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="hint" style={{ marginTop: '0.6rem' }}>Một đơn có nhiều món: chi phí từng nguyên liệu được chia theo định lượng của công thức (gà chỉ tính cho món gà, gạo chia cho các món cơm).</p>
          </section>

          <div className="grid-2">
            <section className="panel">
              <h2 className="panel__title">Hao hụt</h2>
              <table className="table">
                <thead><tr><th>Nguyên liệu</th><th>Lý do</th><th className="num">Số lượng</th><th className="num">Giá trị</th></tr></thead>
                <tbody>
                  {r.waste.length === 0 && <tr><td colSpan={4} className="muted">Không có hao hụt.</td></tr>}
                  {r.waste.map((w, i) => (
                    <tr key={i}><td>{w.ingredient}</td><td>{w.reason}</td><td className="num">{qty(w.quantity, w.unit)}</td><td className="num text-bad">{vnd(w.value)}</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted" style={{ marginTop: '0.5rem' }}>Hàng nhập trong ngày: {vnd(r.receiptsValue)}</p>
            </section>
            <section className="panel">
              <h2 className="panel__title">Sắp hết</h2>
              {r.lowStock.length === 0 ? <p className="muted small">Không có nguyên liệu dưới mức đặt hàng.</p> : (
                <ul className="stack">
                  {r.lowStock.map((l) => (
                    <li key={l.name}>
                      <strong>{l.name}</strong>: còn dùng được {qty(l.available, l.unit)} (mức đặt hàng {qty(l.reorderPoint, l.unit)})
                      <br />
                      <span className="small muted">{l.purchaseOrder ? `Đã gửi đơn PO-${l.purchaseOrder.id} cho nhà cung cấp: ${qty(l.purchaseOrder.quantity, l.unit)}` : 'Chưa có đơn đặt hàng'}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}
    </>
  );
}
