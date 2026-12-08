import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { addDays, dateTime, dateVN, qty, today, vnd } from '../format';
import { Status } from '../messages.jsx';

// Shelf-life groups: how closely an ingredient is watched, by how fast it spoils.
const GROUPS = {
  SAME_DAY: { label: 'Trong ngày', badge: 'badge--warn', hint: 'mua theo đơn trong ngày; còn thừa thì huỷ một lần lúc cuối ngày' },
  SHORT: { label: 'Ngắn ngày', badge: '', hint: 'theo dõi từng lô; báo "sắp hết hạn" trước 1 ngày' },
  LONG: { label: 'Dài ngày', badge: '', hint: 'chỉ cần mức đặt hàng; báo trước 7 ngày khi sắp hết hạn' },
};
const GroupBadge = ({ g }) => (GROUPS[g] ? <span className={`badge ${GROUPS[g].badge}`} title={GROUPS[g].hint}>{GROUPS[g].label}</span> : null);

const TABS = [
  ['stock', 'Tồn kho'],
  ['receive', 'Nhập hàng'],
  ['po', 'Đơn đặt hàng NCC'],
  ['log', 'Nhật ký kho'],
];

export default function Stock() {
  const [tab, setTab] = useState('stock');
  const [items, setItems] = useState(null);
  const [pos, setPos] = useState([]);
  const [selected, setSelected] = useState(null);
  const [prefill, setPrefill] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(() => {
    api('GET', '/manager/inventory/ingredients').then((r) => setItems(r.items)).catch((err) => setMsg({ kind: 'error', text: err.message }));
    api('GET', '/manager/inventory/purchase-orders').then((r) => setPos(r.items)).catch(() => {});
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [load]);

  async function runJobs() {
    setMsg(null);
    try {
      const r = await api('POST', '/manager/inventory/jobs/run');
      setMsg({ kind: 'ok', text: `Đã kiểm tra: huỷ ${r.expiredLotsWrittenOff} lô hết hạn, gửi ${r.purchaseOrdersSent} đơn đặt hàng mới, báo ${r.nearExpiryAlerts ?? 0} lô sắp hết hạn.` });
      load();
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    }
  }

  const openPos = pos.filter((p) => p.status === 'SENT');
  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Kho nguyên liệu</h1>
          <p className="page-sub">Tồn = các lô còn hạn · Đang giữ = đã bán cho đơn chưa giao · Khả dụng = phần thực đơn còn bán được</p>
        </div>
        <span className="spacer" />
        <button type="button" className="button" onClick={runJobs}>Kiểm tra hết hạn & tồn thấp</button>
      </div>
      <div className="tabs" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'tab--active' : ''}`} onClick={() => { setTab(k); setMsg(null); }}>
            {label}{k === 'po' && openPos.length > 0 ? ` (${openPos.length})` : ''}
          </button>
        ))}
      </div>
      {msg && <p className={`alert alert--${msg.kind}`} role="status" style={{ marginBottom: '1rem' }}>{msg.text}</p>}
      {!items ? <p className="loading">Đang tải…</p> : (
        <>
          {tab === 'stock' && <Attention items={items} onChanged={load} setMsg={setMsg} />}
          {tab === 'stock' && <StockTable items={items} selected={selected} onSelect={setSelected} onChanged={load} setMsg={setMsg} />}
          {tab === 'receive' && <Receive items={items} pos={openPos} prefill={prefill} onDone={(t) => { setMsg({ kind: 'ok', text: t }); setPrefill(null); load(); }} />}
          {tab === 'po' && <PurchaseOrders pos={pos} onReceive={(p) => { setPrefill(p); setTab('receive'); }} onChanged={load} setMsg={setMsg} />}
          {tab === 'log' && <Movements />}
        </>
      )}
    </>
  );
}

function StockTable({ items, selected, onSelect, onChanged, setMsg }) {
  const sel = items.find((i) => i.id === selected);
  return (
    <div className="grid-2" style={{ gridTemplateColumns: 'minmax(0, 1.4fr) minmax(360px, 1fr)' }}>
      <section className="panel">
        <div className="legend" style={{ marginBottom: '0.5rem' }}>
          <span><i style={{ background: 'var(--leaf)' }} />Khả dụng</span>
          <span><i style={{ background: 'var(--sky)' }} />Đang giữ cho đơn</span>
        </div>
        <div className="table-wrap">
          <table className="table" data-testid="stock-table">
            <thead>
              <tr><th>Nguyên liệu</th><th className="num">Tồn</th><th className="num">Đang giữ</th><th className="num">Khả dụng</th><th /><th>Hạn gần nhất</th></tr>
            </thead>
            <tbody>
              {items.map((i) => {
                const total = Math.max(i.onHand, i.reorderPoint * 2, 1); // a short bar = close to the reorder point
                const expSoon = i.nextExpiry && i.nextExpiry <= addDays(today(), 1);
                return (
                  <tr key={i.id} className={i.id === selected ? 'is-selected' : ''} onClick={() => onSelect(i.id)} style={{ cursor: 'pointer' }}>
                    <td>
                      <button type="button" className="link-button" onClick={() => onSelect(i.id)}>{i.name}</button>
                      <div className="row small">
                        <GroupBadge g={i.shelfGroup} />
                        {i.low && <span className="badge badge--warn">Dưới mức đặt hàng</span>}
                        {i.available < 0 && <span className="badge badge--bad">Thiếu cho đơn đã bán</span>}
                        {i.openPurchaseOrder && <span className="badge">Đã đặt PO-{i.openPurchaseOrder.id}</span>}
                      </div>
                    </td>
                    <td className="num">{qty(i.onHand, i.unit)}</td>
                    <td className="num">{qty(i.reserved, i.unit)}</td>
                    <td className={`num ${i.low ? 'text-warn' : ''}`}><strong>{qty(i.available, i.unit)}</strong></td>
                    <td style={{ width: 110 }}>
                      <div className={`meter ${i.low ? 'meter--low' : ''}`} title={`Mức đặt hàng ${qty(i.reorderPoint, i.unit)}`}>
                        <span className="meter__free" style={{ width: `${(Math.max(i.available, 0) / total) * 100}%` }} />
                        <span className="meter__held" style={{ width: `${(Math.min(i.reserved, i.onHand) / total) * 100}%` }} />
                      </div>
                    </td>
                    <td className={`nowrap ${expSoon ? 'text-bad' : ''}`}>{dateVN(i.nextExpiry)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <aside className="panel">
        {sel ? <Lots ingredient={sel} onChanged={onChanged} setMsg={setMsg} /> : <p className="muted">Chọn một nguyên liệu để xem các lô và ghi nhận hàng hỏng.</p>}
      </aside>
    </div>
  );
}

/**
 * What needs attention today, so nobody has to keep checking every lot: lots about to expire (alerted once
 * by email, the day before for short-life goods) and the same-day goods to close at the end of the day.
 */
function Attention({ items, onChanged, setMsg }) {
  const [data, setData] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const load = useCallback(() => api('GET', '/manager/inventory/expiring').then(setData).catch(() => {}), []);
  useEffect(() => { load(); }, [load, items]);
  if (!data) return null;
  const toClose = data.sameDay.filter((s) => s.quantity > 0);
  const closeValue = toClose.reduce((v, s) => v + s.value, 0);
  const when = (d) => (d === 0 ? 'hết hạn hôm nay' : d === 1 ? 'hết hạn ngày mai' : `còn ${d} ngày`);

  async function closeDay() {
    if (!confirm) { setConfirm(true); return; }
    setConfirm(false);
    try {
      const r = await api('POST', '/manager/inventory/close-day');
      setMsg({
        kind: 'ok',
        text: r.items.length
          ? `Đã chốt cuối ngày: huỷ ${r.items.map((i) => `${qty(i.quantity, i.unit)} ${i.ingredientName}`).join(', ')} (${vnd(r.totalValue)}), ghi vào hao hụt.`
          : 'Không còn hàng trong ngày nào cần huỷ.',
      });
      load();
      onChanged();
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    }
  }

  return (
    <section className="panel" data-testid="attention" style={{ marginBottom: '1rem' }}>
      <h2 className="panel__title" style={{ marginBottom: '0.25rem' }}>Cần chú ý hôm nay</h2>
      <p className="small muted" style={{ marginBottom: '0.75rem' }}>
        Hạn dùng được ghi một lần khi nhập lô; hệ thống kiểm tra mỗi ngày một lần và tự gửi email cho quản lý, nên không cần theo dõi từng lô.
      </p>
      <div className="grid-2">
        <div>
          <strong className="small">Sắp hết hạn (ngắn ngày: trước 1 ngày · dài ngày: trước 7 ngày)</strong>
          {data.nearExpiry.length === 0 ? <p className="small muted">Không có lô nào sắp hết hạn.</p> : (
            <table className="table" data-testid="near-expiry">
              <tbody>
                {data.nearExpiry.map((l) => (
                  <tr key={l.lotId}>
                    <td>{l.ingredientName} <GroupBadge g={l.shelfGroup} /><br /><span className="mono small muted">{l.lotCode}</span></td>
                    <td className="num">{qty(l.quantityRemaining, l.unit)}<br /><span className="small muted">{vnd(l.value)}</span></td>
                    <td className={`nowrap ${l.daysLeft === 0 ? 'text-bad' : 'text-warn'}`}>{when(l.daysLeft)}<br /><span className="small muted">{l.alerted ? 'đã báo email' : 'chưa báo'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div>
          <strong className="small">Hàng trong ngày (huỷ phần còn thừa khi đóng cửa)</strong>
          {data.sameDay.length === 0 ? <p className="small muted">Chưa có nguyên liệu nào thuộc nhóm trong ngày.</p> : (
            <table className="table" data-testid="same-day">
              <tbody>
                {data.sameDay.map((s) => (
                  <tr key={s.ingredientId}>
                    <td>{s.ingredientName}{s.reserved > 0 && <><br /><span className="small muted">giữ lại {qty(s.reserved, s.unit)} cho đơn chưa giao</span></>}</td>
                    <td className="num">{qty(s.quantity, s.unit)}<br /><span className="small muted">{vnd(s.value)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="row" style={{ marginTop: '0.5rem' }}>
            <button type="button" className={`button button--small ${confirm ? 'button--danger' : ''}`} onClick={closeDay} disabled={!toClose.length} data-testid="close-day">
              {confirm ? `Bấm lần nữa để huỷ ${vnd(closeValue)} hàng trong ngày` : 'Chốt cuối ngày'}
            </button>
            {confirm && <button type="button" className="link-button small" onClick={() => setConfirm(false)}>Thôi</button>}
          </div>
        </div>
      </div>
    </section>
  );
}

function Lots({ ingredient, onChanged, setMsg }) {
  const [lots, setLots] = useState([]);
  async function changeGroup(e) {
    try {
      await api('PATCH', `/manager/inventory/ingredients/${ingredient.id}`, { body: { shelfGroup: e.target.value } });
      setMsg({ kind: 'ok', text: `${ingredient.name}: chuyển sang nhóm ${GROUPS[e.target.value].label.toLowerCase()} (${GROUPS[e.target.value].hint}).` });
      onChanged();
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    }
  }
  const [waste, setWaste] = useState(null); // lot id
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');

  const load = useCallback(() => api('GET', `/manager/inventory/ingredients/${ingredient.id}/lots`).then((r) => setLots(r.items)).catch(() => {}), [ingredient.id]);
  useEffect(() => { load(); }, [load, ingredient.onHand]);

  async function submit(e, lot) {
    e.preventDefault();
    try {
      const r = await api('POST', `/manager/inventory/lots/${lot.id}/waste`, { body: { quantity: Number(amount), reason } });
      setMsg({
        kind: r.shortfall ? 'warn' : 'ok',
        text: `Đã huỷ ${qty(Number(amount), ingredient.unit)} ${ingredient.name} (lô ${lot.lotCode}).` +
          (r.shortfall ? ` Phần còn lại thiếu ${qty(r.shortfall, ingredient.unit)} cho các đơn đã bán: hãy nhập thêm hoặc huỷ bớt đơn.` : ''),
      });
      setWaste(null);
      setAmount('');
      setReason('');
      load();
      onChanged();
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    }
  }

  return (
    <div className="stack">
      <div>
        <h2 className="panel__title" style={{ marginBottom: 0 }}>{ingredient.name}</h2>
        <p className="small muted">NCC: {ingredient.supplierName} · đặt hàng khi khả dụng dưới {qty(ingredient.reorderPoint, ingredient.unit)}, mỗi lần {qty(ingredient.reorderQty, ingredient.unit)} · hạn dùng {ingredient.shelfLifeDays} ngày</p>
      </div>
      <label className="field" style={{ maxWidth: 360 }}>
        <span className="field__label">Nhóm theo hạn dùng</span>
        <select className="input" value={ingredient.shelfGroup} onChange={changeGroup} data-testid="shelf-group">
          {Object.entries(GROUPS).map(([k, g]) => <option key={k} value={k}>{g.label}</option>)}
        </select>
        <span className="small muted">{GROUPS[ingredient.shelfGroup]?.hint}</span>
      </label>
      <p className="small">Lô hết hạn trước được xuất trước (FEFO).</p>
      <div className="table-wrap">
      <table className="table" data-testid="lots">
        <thead><tr><th>Lô · giá nhập</th><th className="num">Còn</th><th>Hạn</th><th /></tr></thead>
        <tbody>
          {lots.map((l) => (
            <tr key={l.id}>
              <td><span className="mono small">{l.lotCode}</span> <span className="small muted nowrap">{vnd(l.unitCost)}/{ingredient.unit === 'piece' ? 'cái' : ingredient.unit}</span><br /><Status s={l.status} /></td>
              <td className="num">{qty(l.quantityRemaining, ingredient.unit)}</td>
              <td className={`nowrap ${l.expiryDate <= today() && l.status === 'ACTIVE' ? 'text-bad' : ''}`}>{dateVN(l.expiryDate)}</td>
              <td>{l.status === 'ACTIVE' && l.quantityRemaining > 0 && <button type="button" className="button button--small button--danger" onClick={() => setWaste(l.id)}>Huỷ hỏng</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {lots.filter((l) => l.id === waste).map((l) => (
        <form key={l.id} className="inline-form" onSubmit={(e) => submit(e, l)}>
          <strong className="small">Huỷ hàng hỏng · lô {l.lotCode}</strong>
          <div className="form-grid">
            <label className="field"><span className="field__label">Số lượng ({ingredient.unit === 'piece' ? 'cái' : ingredient.unit})</span><input className="input" type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></label>
            <label className="field"><span className="field__label">Lý do</span><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: rau dập, có mùi" /></label>
          </div>
          <div className="row">
            <button className="button button--small button--danger" disabled={!(Number(amount) > 0) || reason.trim().length < 3}>Ghi nhận huỷ</button>
            <button type="button" className="link-button small" onClick={() => setWaste(null)}>Thôi</button>
          </div>
        </form>
      ))}
    </div>
  );
}

function Receive({ items, pos, prefill, onDone }) {
  const [form, setForm] = useState(() => ({
    purchaseOrderId: prefill?.id ? String(prefill.id) : '',
    ingredientId: String(prefill?.ingredientId || items[0].id),
    quantity: prefill ? String(prefill.quantity) : '',
    unitCost: '',
    expiryDate: '',
  }));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ing = items.find((i) => String(i.id) === form.ingredientId);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  function pickPo(e) {
    const p = pos.find((x) => String(x.id) === e.target.value);
    setForm((f) => ({ ...f, purchaseOrderId: e.target.value, ...(p ? { ingredientId: String(p.ingredientId), quantity: String(p.quantity) } : {}) }));
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const body = { ingredientId: Number(form.ingredientId), quantity: Number(form.quantity), unitCost: Number(form.unitCost) };
      if (form.expiryDate) body.expiryDate = form.expiryDate;
      if (form.purchaseOrderId) body.purchaseOrderId = Number(form.purchaseOrderId);
      const lot = await api('POST', '/manager/inventory/receipts', { body });
      onDone(`Đã nhập lô ${lot.lotCode}: ${qty(lot.quantityReceived, ing.unit)} ${ing.name}, hạn ${dateVN(lot.expiryDate)}${form.purchaseOrderId ? `, đóng đơn PO-${form.purchaseOrderId}` : ''}.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel stack" onSubmit={submit} style={{ maxWidth: 760 }}>
      <h2 className="panel__title">Nhận hàng từ nhà cung cấp</h2>
      <div className="form-grid">
        <label className="field">
          <span className="field__label">Theo đơn đặt hàng</span>
          <select className="input" value={form.purchaseOrderId} onChange={pickPo}>
            <option value="">Không theo đơn (mua lẻ)</option>
            {pos.map((p) => <option key={p.id} value={p.id}>PO-{p.id} · {p.ingredientName} · {qty(p.quantity, p.unit)}</option>)}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Nguyên liệu</span>
          <select className="input" value={form.ingredientId} onChange={set('ingredientId')} disabled={!!form.purchaseOrderId}>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        </label>
        <label className="field"><span className="field__label">Số lượng ({ing.unit === 'piece' ? 'cái' : ing.unit})</span><input className="input" type="number" min="0" step="any" value={form.quantity} onChange={set('quantity')} /></label>
        <label className="field"><span className="field__label">Đơn giá (đ/{ing.unit === 'piece' ? 'cái' : ing.unit})</span><input className="input" type="number" min="0" step="any" value={form.unitCost} onChange={set('unitCost')} /></label>
        <label className="field">
          <span className="field__label">Hạn sử dụng</span>
          <input className="input" type="date" min={today()} value={form.expiryDate} onChange={set('expiryDate')} />
          <span className="small muted">Bỏ trống: hôm nay + {ing.shelfLifeDays} ngày</span>
        </label>
      </div>
      {form.quantity && form.unitCost && <p className="small">Thành tiền: <strong>{vnd(Number(form.quantity) * Number(form.unitCost))}</strong></p>}
      {error && <p className="alert alert--error" role="alert">{error}</p>}
      <div><button className="button button--primary" disabled={busy || !(Number(form.quantity) > 0) || form.unitCost === ''}>Nhập kho</button></div>
    </form>
  );
}

function PurchaseOrders({ pos, onReceive, onChanged, setMsg }) {
  async function cancel(p) {
    try {
      await api('POST', `/manager/inventory/purchase-orders/${p.id}/cancel`);
      setMsg({ kind: 'ok', text: `Đã huỷ đơn PO-${p.id}.` });
      onChanged();
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    }
  }
  return (
    <section className="panel">
      <p className="small muted" style={{ marginBottom: '0.75rem' }}>Hệ thống tự gửi email đơn đặt hàng cho nhà cung cấp khi một nguyên liệu xuống dưới mức đặt hàng (mỗi nguyên liệu chỉ một đơn đang mở).</p>
      <table className="table" data-testid="po-table">
        <thead><tr><th>Mã</th><th>Nguyên liệu</th><th className="num">Số lượng</th><th>Nhà cung cấp</th><th>Gửi lúc</th><th>Trạng thái</th><th /></tr></thead>
        <tbody>
          {pos.length === 0 && <tr><td colSpan={7} className="muted">Chưa có đơn đặt hàng.</td></tr>}
          {pos.map((p) => (
            <tr key={p.id}>
              <td className="mono">PO-{p.id}</td>
              <td>{p.ingredientName}</td>
              <td className="num">{qty(p.quantity, p.unit)}</td>
              <td className="small">{p.supplierName}<br /><span className="muted">{p.supplierEmail}</span></td>
              <td className="small nowrap">{dateTime(p.createdAt)}</td>
              <td><Status s={p.status} /></td>
              <td className="nowrap">
                {p.status === 'SENT' && (
                  <div className="row">
                    <button type="button" className="button button--small button--primary" onClick={() => onReceive(p)}>Nhận hàng</button>
                    <button type="button" className="button button--small button--danger" onClick={() => cancel(p)}>Huỷ</button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Movements() {
  const [type, setType] = useState('');
  const [rows, setRows] = useState([]);
  useEffect(() => {
    api('GET', `/manager/inventory/movements?limit=100${type ? `&type=${type}` : ''}`).then((r) => setRows(r.items)).catch(() => {});
  }, [type]);
  return (
    <section className="panel">
      <div className="row" style={{ marginBottom: '0.75rem' }}>
        {[['', 'Tất cả'], ['RECEIPT', 'Nhập kho'], ['CONSUME', 'Xuất bếp'], ['WASTE', 'Huỷ']].map(([k, l]) => (
          <button key={k} type="button" className={`button button--small ${type === k ? 'button--primary' : ''}`} onClick={() => setType(k)}>{l}</button>
        ))}
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Lúc</th><th>Loại</th><th>Nguyên liệu</th><th>Lô</th><th className="num">Số lượng</th><th className="num">Giá trị</th><th>Tham chiếu</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id}>
                <td className="small nowrap">{dateTime(m.createdAt)}</td>
                <td><Status s={m.type} /></td>
                <td>{m.ingredientName}</td>
                <td className="mono small">{m.lotCode}</td>
                <td className="num">{qty(m.quantity, m.unit)}</td>
                <td className="num">{vnd(m.value)}</td>
                <td className="small muted">{/^[0-9a-f-]{36}$/.test(m.reference) ? `Đơn ${m.reference.slice(0, 8).toUpperCase()}` : m.reference}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
