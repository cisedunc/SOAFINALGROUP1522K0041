const money = new Intl.NumberFormat('vi-VN');
const number = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });

export const vnd = (n) => (n === null || n === undefined ? '—' : `${money.format(Math.round(n))} đ`);
export const qty = (n, unit) => (n === null || n === undefined ? '—' : `${number.format(n)} ${unit === 'piece' ? 'cái' : unit || ''}`.trim());

// "02/12/2026 15:54"
export const dateTime = (iso) =>
  iso ? new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
export const timeOnly = (iso) => (iso ? new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '—');
export const dateVN = (ymd) => (ymd ? ymd.split('-').reverse().join('/') : '—');

/** Today in the restaurant's time zone (Asia/Ho_Chi_Minh), as YYYY-MM-DD. */
export const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
export const addDays = (ymd, n) => new Date(Date.parse(ymd) + n * 864e5).toISOString().slice(0, 10);

export const shortId = (id) => id?.slice(0, 8).toUpperCase();
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`.replace('.', ''));
