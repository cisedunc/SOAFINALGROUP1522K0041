import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { addDays, dateVN, qty, today, vnd } from '../format';

const EMPTY = { id: null, name: '', description: '', price: '', active: true, recipe: [{ ingredientId: '', quantity: '' }] };

export default function MenuAdmin() {
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(() => api('GET', '/manager/dishes').then(setData).catch((err) => setMsg({ kind: 'error', text: err.message })), []);
  useEffect(() => { load(); }, [load]);

  if (!data) return <p className="loading">Đang tải…</p>;
  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Món & thực đơn</h1>
          <p className="page-sub">Mỗi món có công thức định lượng: đặt một phần là giữ đúng chừng ấy nguyên liệu trong kho</p>
        </div>
      </div>
      {msg && <p className={`alert alert--${msg.kind}`} role="status" style={{ marginBottom: '1rem' }}>{msg.text}</p>}
      <div className="grid-2" style={{ gridTemplateColumns: 'minmax(0, 1.25fr) minmax(340px, 1fr)' }}>
        <section className="panel stack">
          <div className="row">
            <h2 className="panel__title" style={{ margin: 0 }}>Món và công thức</h2>
            <span className="spacer" />
            <button type="button" className="button button--small" onClick={() => setEditing({ ...EMPTY, recipe: [{ ingredientId: '', quantity: '' }] })}>Thêm món</button>
          </div>
          <table className="table">
            <thead><tr><th>Món</th><th className="num">Giá</th><th>Công thức / 1 phần</th><th className="num">Nấu được</th><th /></tr></thead>
            <tbody>
              {data.items.map((d) => (
                <tr key={d.id}>
                  <td>{d.name}{!d.active && <><br /><span className="badge badge--bad">Ngừng bán</span></>}</td>
                  <td className="num">{vnd(d.price)}</td>
                  <td className="small">{d.recipe.map((r) => `${r.ingredientName} ${qty(r.quantity, r.unit)}`).join(' · ')}</td>
                  <td className="num">{d.portionsAvailable} phần</td>
                  <td><button type="button" className="button button--small" onClick={() => setEditing({ ...d, price: String(d.price), recipe: d.recipe.map((r) => ({ ingredientId: String(r.ingredientId), quantity: String(r.quantity) })) })}>Sửa</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {editing && <DishForm key={editing.id ?? 'new'} dish={editing} ingredients={data.ingredients} onClose={() => setEditing(null)} onSaved={(t) => { setMsg({ kind: 'ok', text: t }); setEditing(null); load(); }} />}
        </section>
        <DayMenu dishes={data.items} setMsg={setMsg} />
      </div>
    </>
  );
}

function DishForm({ dish, ingredients, onClose, onSaved }) {
  const [f, setF] = useState(dish);
  const [error, setError] = useState('');
  const setRow = (k, field, v) => setF((x) => ({ ...x, recipe: x.recipe.map((r, i) => (i === k ? { ...r, [field]: v } : r)) }));

  async function submit(e) {
    e.preventDefault();
    setError('');
    const body = {
      name: f.name,
      description: f.description,
      price: Number(f.price),
      active: f.active,
      recipe: f.recipe.filter((r) => r.ingredientId).map((r) => ({ ingredientId: Number(r.ingredientId), quantity: Number(r.quantity) })),
    };
    try {
      if (f.id) await api('PUT', `/manager/dishes/${f.id}`, { body });
      else await api('POST', '/manager/dishes', { body });
      onSaved(`Đã lưu món “${f.name}”.`);
    } catch (err) {
      setError(err.details?.length ? `${err.message} (${err.details.map((d) => d.field).join(', ')})` : err.message);
    }
  }

  const unitOf = (id) => ingredients.find((i) => String(i.id) === String(id))?.unit;
  return (
    <form className="inline-form" onSubmit={submit}>
      <strong>{f.id ? `Sửa món: ${dish.name}` : 'Món mới'}</strong>
      <div className="form-grid">
        <label className="field"><span className="field__label">Tên món</span><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field"><span className="field__label">Giá (đ)</span><input className="input" type="number" min="5000" step="1000" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></label>
      </div>
      <label className="field"><span className="field__label">Mô tả</span><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <span className="field__label">Công thức cho 1 phần</span>
      {f.recipe.map((r, k) => (
        <div key={k} className="recipe-row">
          <select className="input" aria-label="Nguyên liệu" value={r.ingredientId} onChange={(e) => setRow(k, 'ingredientId', e.target.value)}>
            <option value="">Chọn nguyên liệu</option>
            {ingredients.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
          <input className="input" aria-label="Định lượng" type="number" min="0" step="any" placeholder={unitOf(r.ingredientId) === 'piece' ? 'cái' : unitOf(r.ingredientId) || 'g'} value={r.quantity} onChange={(e) => setRow(k, 'quantity', e.target.value)} />
          <button type="button" className="link-button small" onClick={() => setF({ ...f, recipe: f.recipe.filter((_, i) => i !== k) })}>Bỏ</button>
        </div>
      ))}
      <div className="row">
        <button type="button" className="button button--small" onClick={() => setF({ ...f, recipe: [...f.recipe, { ingredientId: '', quantity: '' }] })}>+ Nguyên liệu</button>
        <label className="row small"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Đang bán</label>
      </div>
      {error && <p className="alert alert--error" role="alert">{error}</p>}
      <div className="row">
        <button className="button button--small button--primary">Lưu món</button>
        <button type="button" className="link-button small" onClick={onClose}>Đóng</button>
      </div>
    </form>
  );
}

function DayMenu({ dishes, setMsg }) {
  const [date, setDate] = useState(today());
  const [rows, setRows] = useState(null); // dishId -> { on, saleFrom, saleUntil }

  useEffect(() => {
    setRows(null);
    api('GET', `/manager/menus/${date}`)
      .then((r) => {
        const m = {};
        for (const d of dishes) m[d.id] = { on: false, saleFrom: '08:00', saleUntil: '20:00' };
        for (const i of r.items) m[i.dishId] = { on: true, saleFrom: i.saleFrom, saleUntil: i.saleUntil };
        setRows(m);
      })
      .catch((err) => setMsg({ kind: 'error', text: err.message }));
  }, [date, dishes, setMsg]);

  async function save() {
    try {
      const items = Object.entries(rows).filter(([, v]) => v.on).map(([id, v]) => ({ dishId: Number(id), saleFrom: v.saleFrom, saleUntil: v.saleUntil }));
      await api('PUT', `/manager/menus/${date}`, { body: { items } });
      setMsg({ kind: 'ok', text: `Đã lưu thực đơn ngày ${dateVN(date)} (${items.length} món).` });
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    }
  }
  const set = (id, patch) => setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } }));

  return (
    <section className="panel stack">
      <h2 className="panel__title" style={{ margin: 0 }}>Thực đơn theo ngày</h2>
      <div className="row">
        <button type="button" className={`button button--small ${date === today() ? 'button--primary' : ''}`} onClick={() => setDate(today())}>Hôm nay</button>
        <button type="button" className={`button button--small ${date === addDays(today(), 1) ? 'button--primary' : ''}`} onClick={() => setDate(addDays(today(), 1))}>Ngày mai</button>
        <input type="date" className="input" style={{ width: 'auto' }} min={today()} value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      {!rows ? <p className="loading">Đang tải…</p> : (
        <>
          <table className="table">
            <thead><tr><th>Bán</th><th>Món</th><th>Giờ bán</th></tr></thead>
            <tbody>
              {dishes.filter((d) => d.active).map((d) => (
                <tr key={d.id}>
                  <td><input type="checkbox" aria-label={`Bán ${d.name}`} checked={rows[d.id]?.on || false} onChange={(e) => set(d.id, { on: e.target.checked })} /></td>
                  <td>{d.name}</td>
                  <td className="row" style={{ flexWrap: 'nowrap' }}>
                    <input type="time" className="input input--time" aria-label="Mở bán" value={rows[d.id]?.saleFrom || '08:00'} onChange={(e) => set(d.id, { saleFrom: e.target.value })} disabled={!rows[d.id]?.on} />
                    <input type="time" className="input input--time" aria-label="Đóng" value={rows[d.id]?.saleUntil || '20:00'} onChange={(e) => set(d.id, { saleUntil: e.target.value })} disabled={!rows[d.id]?.on} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div><button type="button" className="button button--primary" onClick={save}>Lưu thực đơn</button></div>
        </>
      )}
    </section>
  );
}
