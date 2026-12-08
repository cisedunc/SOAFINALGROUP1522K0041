/**
 * Five concurrency scenarios from real lunch-hour situations, fired in parallel through the gateway.
 * Run on fresh data:  npm run db:reset && npm run test:concurrency
 * Each scenario prints what happened and checks the invariant; the exit code is 1 if any check fails.
 */
const { api, login, placeOrder, randomUUID } = require('../tests/helpers');

const vnToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
let failures = 0;
const t = {};
const check = (ok, msg) => {
  console.log(`  ${ok ? 'ĐẠT ' : 'LỖI '} ${msg}`);
  if (!ok) failures++;
};
const title = (s) => console.log(`\n=== ${s}`);
const balance = async (u) => (await api('GET', '/users/me', { token: t[u] })).body.balance;
const ingredient = async (name) => (await api('GET', '/manager/inventory/ingredients', { token: t.quanly })).body.items.find((i) => i.name === name);
const portions = async (dishId) => (await api('GET', '/menu/today', { token: t.an })).body.items.find((d) => d.dishId === dishId).portionsAvailable;
const show = (r) => `${r.status} ${r.status < 300 ? r.body.order?.status || r.body.status : r.body.code}`;
const statusCount = (rs) => rs.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {});

(async () => {
  for (const u of ['an', 'binh', 'chau', 'dung', 'em', 'giang', 'hai', 'khanh', 'bep', 'quay', 'quanly']) t[u] = await login(u);
  await api('PUT', `/manager/menus/${vnToday()}`, { token: t.quanly, body: { items: [1, 2, 3, 4].map((dishId) => ({ dishId, saleFrom: '00:00', saleUntil: '23:59' })) } });
  await api('POST', '/manager/inventory/jobs/run', { token: t.quanly });

  // ------------------------------------------------------------------------------------------
  title('1. Hai đơn cùng lúc, ví chỉ đủ một đơn (Châu còn 60.000 đ: Cơm gà 35.000 + Bún bò 40.000)');
  const bo0 = await ingredient('Thịt bò');
  const ga0 = await ingredient('Đùi gà');
  const s1 = await Promise.all([placeOrder(t.chau, [{ dishId: 1, quantity: 1 }]), placeOrder(t.chau, [{ dishId: 3, quantity: 1 }])]);
  console.log('  Kết quả:', s1.map(show).join(' | '));
  const paid1 = s1.filter((r) => r.status === 201);
  check(paid1.length === 1 && s1.some((r) => r.body.code === 'INSUFFICIENT_BALANCE'), 'đúng một đơn được thanh toán, đơn kia 422 INSUFFICIENT_BALANCE');
  check((await balance('chau')) === 60000 - paid1[0].body.order.total, `ví Châu không âm: còn ${await balance('chau')} đ`);
  const bo1 = await ingredient('Thịt bò');
  const ga1 = await ingredient('Đùi gà');
  check(bo1.reserved - bo0.reserved + (ga1.reserved - ga0.reserved) === (paid1[0].body.order.items[0].dishId === 1 ? 180 : 80), 'nguyên liệu của đơn bị từ chối đã được trả lại kho');

  // ------------------------------------------------------------------------------------------
  title('2. Bảy người cùng bấm đặt Cơm sườn khi bếp chỉ còn sườn cho 5 phần');
  console.log(`  Trước: còn ${await portions(2)} phần, sườn khả dụng ${(await ingredient('Sườn heo')).available} g`);
  const people = ['an', 'binh', 'dung', 'em', 'giang', 'hai', 'khanh'];
  const before2 = Object.fromEntries(await Promise.all(people.map(async (u) => [u, await balance(u)])));
  const s2 = await Promise.all(people.map((u) => placeOrder(t[u], [{ dishId: 2, quantity: 1 }])));
  console.log('  Kết quả:', JSON.stringify(statusCount(s2)), s2.map((r, i) => `${people[i]}:${r.status}`).join(' '));
  check(s2.filter((r) => r.status === 201).length === 5, '5 đơn PAID');
  check(s2.filter((r) => r.status === 409 && r.body.code === 'INSUFFICIENT_STOCK').length === 2, '2 đơn 409 INSUFFICIENT_STOCK (hết món, không trừ tiền)');
  const suon = await ingredient('Sườn heo');
  check(suon.available === 0 && suon.reserved === 750, `không bán vượt: sườn giữ ${suon.reserved} g, khả dụng ${suon.available} g`);
  let charged = 0;
  for (const [i, u] of people.entries()) if (before2[u] - (await balance(u)) === (s2[i].status === 201 ? 38000 : 0)) charged++;
  check(charged === 7, 'chỉ người có đơn PAID bị trừ 38.000 đ');
  t.suonOrders = s2.filter((r) => r.status === 201).map((r) => r.body.order);

  // ------------------------------------------------------------------------------------------
  title('3. Mạng chậm, người dùng bấm "Đặt món" 5 lần (cùng Idempotency-Key)');
  const key = randomUUID();
  const b3 = await balance('khanh');
  const s3 = await Promise.all(Array.from({ length: 5 }, () => placeOrder(t.khanh, [{ dishId: 4, quantity: 1 }], { key })));
  const ids = new Set(s3.map((r) => r.body.order?.id).filter(Boolean));
  console.log('  Kết quả:', s3.map((r) => r.status).join(' '));
  check(ids.size === 1, `chỉ 1 đơn được tạo (${[...ids][0]?.slice(0, 8)}…)`);
  check(b3 - (await balance('khanh')) === 30000, 'chỉ trừ tiền một lần (30.000 đ)');

  // ------------------------------------------------------------------------------------------
  title('4. Hai nhân viên quầy cùng quét một mã nhận món');
  const o4 = t.suonOrders[0];
  await api('POST', `/kitchen/tickets/${o4.id}/start`, { token: t.bep });
  await api('POST', `/kitchen/tickets/${o4.id}/ready`, { token: t.bep });
  const s0 = await ingredient('Sườn heo');
  const s4 = await Promise.all([
    api('POST', '/kitchen/serve', { token: t.bep, body: { pickupCode: o4.pickupCode } }),
    api('POST', '/kitchen/serve', { token: t.quay, body: { pickupCode: o4.pickupCode } }),
  ]);
  console.log('  Kết quả:', s4.map(show).join(' | '));
  check(s4.filter((r) => r.status === 200).length === 1, 'đúng một lần giao khay');
  const s1b = await ingredient('Sườn heo');
  check(s0.onHand - s1b.onHand === 150, `kho chỉ trừ 150 g sườn một lần (trừ ${s0.onHand - s1b.onHand} g)`);

  // ------------------------------------------------------------------------------------------
  title('5. Quản lý huỷ đơn đúng lúc bếp bấm "Bắt đầu nấu"');
  const o5 = t.suonOrders[1];
  const who = people.find((u, i) => s2[i].body.order?.id === o5.id);
  const b5 = await balance(who);
  const s5 = await Promise.all([
    api('POST', `/staff/orders/${o5.id}/cancel`, { token: t.quanly, body: { reason: 'Khách báo nhầm món' } }),
    api('POST', `/kitchen/tickets/${o5.id}/start`, { token: t.bep }),
  ]);
  console.log(`  Huỷ: ${show(s5[0])} | Bắt đầu nấu: ${show(s5[1])}`);
  check(s5.filter((r) => r.status === 200).length === 1, 'đúng một thao tác thắng');
  const final = (await api('GET', `/orders/${o5.id}`, { token: t[who] })).body;
  const refunded = (await balance(who)) - b5;
  const ticket = (await api('GET', '/kitchen/tickets', { token: t.bep })).body.items.find((x) => x.orderId === o5.id);
  const consistent = (final.status === 'CANCELLED' && refunded === 38000 && ticket.status === 'CANCELLED') || (final.status === 'PREPARING' && refunded === 0 && ticket.status === 'PREPARING');
  check(consistent, `trạng thái khớp nhau: đơn ${final.status}, phiếu bếp ${ticket.status}, hoàn ${refunded} đ`);

  console.log(failures ? `\n${failures} kiểm tra KHÔNG đạt` : '\nTất cả kiểm tra đều đạt.');
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
