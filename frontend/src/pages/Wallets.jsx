import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { newKey, vnd } from '../format';

export default function Wallets() {
  const [people, setPeople] = useState(null);
  const [who, setWho] = useState('');
  const [amount, setAmount] = useState('');
  const [key, setKey] = useState(newKey); // one top-up = one key, so a double click cannot add the cash twice
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api('GET', '/manager/employees').then((r) => setPeople(r.items)).catch((err) => setMsg({ kind: 'error', text: err.message })), []);
  useEffect(() => { load(); }, [load]);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const p = people.find((x) => String(x.id) === who);
      const r = await api('POST', `/manager/wallets/${who}/topups`, { body: { amount: Number(amount), note: 'Nạp tiền mặt tại quầy' }, headers: { 'idempotency-key': key } });
      setMsg({ kind: 'ok', text: `Đã nạp ${vnd(r.amount)} cho ${p.fullName}. Số dư mới: ${vnd(r.balanceAfter)}.` });
      setAmount('');
      setKey(newKey());
      load();
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Ví nhân viên</h1>
          <p className="page-sub">Nhân viên đưa tiền mặt ở quầy, quản lý nạp vào ví để đặt món</p>
        </div>
      </div>
      {msg && <p className={`alert alert--${msg.kind}`} role="status" style={{ marginBottom: '1rem' }}>{msg.text}</p>}
      <div className="grid-2">
        <section className="panel">
          {!people ? <p className="loading">Đang tải…</p> : (
            <table className="table">
              <thead><tr><th>Mã NV</th><th>Họ tên</th><th>Phòng ban</th><th className="num">Số dư</th></tr></thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id} className={String(p.id) === who ? 'is-selected' : ''} onClick={() => { setWho(String(p.id)); setKey(newKey()); }} style={{ cursor: 'pointer' }}>
                    <td className="mono small">{p.employeeCode}</td>
                    <td>{p.fullName}</td>
                    <td className="small muted">{p.department}</td>
                    <td className={`num ${p.balance < 40000 ? 'text-warn' : ''}`}>{vnd(p.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <form className="panel stack" onSubmit={submit}>
          <h2 className="panel__title" style={{ margin: 0 }}>Nạp tiền</h2>
          <label className="field">
            <span className="field__label">Nhân viên</span>
            <select className="input" value={who} onChange={(e) => { setWho(e.target.value); setKey(newKey()); }}>
              <option value="">Chọn nhân viên</option>
              {(people || []).map((p) => <option key={p.id} value={p.id}>{p.employeeCode} · {p.fullName}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Số tiền (10.000 – 5.000.000 đ)</span>
            <input className="input" type="number" min="10000" step="1000" value={amount} onChange={(e) => { setAmount(e.target.value); setKey(newKey()); }} />
          </label>
          <div className="row">
            {[50000, 100000, 200000, 500000].map((v) => <button key={v} type="button" className="button button--small" onClick={() => { setAmount(String(v)); setKey(newKey()); }}>{vnd(v)}</button>)}
          </div>
          <button className="button button--primary" disabled={busy || !who || !(Number(amount) >= 10000)}>Nạp {amount ? vnd(Number(amount)) : ''}</button>
        </form>
      </div>
    </>
  );
}
