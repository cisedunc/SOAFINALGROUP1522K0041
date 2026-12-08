/**
 * End-to-end UI test (Playwright): one lunch, in a real browser, against the real backend.
 *   an orders (2 dishes + note) -> sees the pickup code -> kitchen starts and finishes the ticket
 *   -> counter serves by code (stock leaves the oldest lot) -> an sees "served"
 *   -> manager: report with real food cost, waste of a spoiled lot, receives the auto purchase order,
 *      cancels a paid order (refund), tops up a wallet
 *
 * Setup once:   npm i -D playwright && npx playwright install chromium
 * Run (Docker): WEB_URL=http://localhost:3000 node scripts/e2e-ui.js
 * SCREENSHOTS=<dir> saves a screenshot of every step (for the report and slides). Needs fresh seed data.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const WEB = process.env.WEB_URL || 'http://localhost:3000';
const SHOTS = process.env.SCREENSHOTS;
let step = 0;
let failures = 0;

async function shot(page, name) {
  step++;
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${String(step).padStart(2, '0')}-${name}.png`), fullPage: true });
  }
}
async function expectText(page, text, label) {
  try {
    await page.getByText(text).first().waitFor({ timeout: 8000 });
    console.log(`  ĐẠT  ${label}`);
  } catch {
    console.log(`  LỖI  ${label} (không thấy "${text}")`);
    failures++;
  }
}
async function login(page, username) {
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Tên đăng nhập').fill(username);
  await page.getByLabel('Mật khẩu').fill('123456');
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await page.getByRole('button', { name: 'Đăng xuất' }).waitFor();
}
async function logout(page) {
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await page.getByRole('heading', { name: 'Đăng nhập' }).waitFor();
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, locale: 'vi-VN' });
  page.on('dialog', (d) => d.dismiss());

  console.log('1. Nhân viên đặt món');
  await page.goto(`${WEB}/login`);
  await shot(page, 'dang-nhap');
  await login(page, 'an');
  await expectText(page, 'Còn 5 phần', 'thực đơn hiện số phần còn lại tính từ kho (Cơm sườn: 5 phần)');
  await shot(page, 'thuc-don');
  await page.getByRole('button', { name: 'Thêm Cơm gà xối mỡ' }).click();
  await page.getByRole('button', { name: 'Thêm Cơm sườn nướng' }).click();
  await page.getByPlaceholder('Ví dụ: thêm cơm').fill('Thêm cơm, ít cay');
  await shot(page, 'khay');
  await page.getByRole('button', { name: /Đặt món · trả/ }).click();
  await page.getByTestId('pickup-code').waitFor();
  const code = (await page.getByTestId('pickup-code').textContent()).trim();
  console.log(`  ĐẠT  đặt thành công, mã nhận món ${code}`);
  await expectText(page, 'Ví: 427.000 đ', 'ví bị trừ 73.000 đ');
  await expectText(page, 'Còn 4 phần', 'số phần Cơm sườn giảm còn 4');
  await shot(page, 'dat-thanh-cong');
  await page.getByRole('link', { name: 'Đơn của tôi' }).click();
  await expectText(page, 'Đã thanh toán', 'đơn hiện trạng thái Đã thanh toán');
  await shot(page, 'don-cua-toi');
  await logout(page);

  console.log('2. Bếp nấu và giao khay theo mã');
  await login(page, 'bep');
  const ticket = page.getByTestId(`ticket-${code}`);
  await ticket.waitFor();
  await expectText(page, 'Thêm cơm, ít cay', 'phiếu bếp có ghi chú của khách');
  await expectText(page, 'Cần nấu:', 'bảng tổng hợp số phần cần nấu');
  await shot(page, 'bang-bep');
  await ticket.getByRole('button', { name: 'Bắt đầu nấu' }).click();
  await page.getByTestId(`ticket-${code}`).getByRole('button', { name: /Đã xong/ }).click();
  await page.getByTestId(`ticket-${code}`).getByRole('button', { name: 'Giao khay' }).waitFor();
  await shot(page, 'san-sang');
  await page.getByPlaceholder('MÃ NHẬN').fill('ZZZZZZ');
  await page.getByRole('button', { name: 'Giao khay' }).first().click();
  await expectText(page, 'Không có đơn hôm nay với mã này', 'mã sai bị từ chối');
  await page.getByPlaceholder('MÃ NHẬN').fill(code);
  await page.getByRole('button', { name: 'Giao khay' }).first().click();
  await expectText(page, 'Đã giao khay cho Nguyễn Văn An', 'giao khay đúng mã, kho trừ nguyên liệu');
  await shot(page, 'da-giao');
  await logout(page);

  console.log('3. Quản lý: kho, báo cáo, huỷ đơn, nạp ví');
  // another order to cancel later
  await login(page, 'binh');
  await page.getByRole('button', { name: 'Thêm Bún bò Huế' }).click();
  await page.getByRole('button', { name: /Đặt món · trả/ }).click();
  await page.getByTestId('pickup-code').waitFor();
  const code2 = (await page.getByTestId('pickup-code').textContent()).trim();
  await logout(page);

  await login(page, 'quanly');
  await expectText(page, 'Báo cáo trong ngày', 'quản lý vào trang báo cáo');
  await expectText(page, 'Hết hạn sử dụng', 'lô đùi gà hết hạn đã tự huỷ và tính vào hao hụt');
  await expectText(page, '15.240 đ', 'giá vốn thật của Cơm gà từ lô đã xuất (15.240 đ)');
  await shot(page, 'bao-cao');

  await page.getByRole('link', { name: 'Kho nguyên liệu' }).click();
  await page.getByTestId('stock-table').waitFor();
  await page.getByRole('button', { name: 'Rau cải' }).click();
  await page.getByTestId('lots').waitFor();
  await shot(page, 'kho-lo-fefo');
  await page.getByRole('button', { name: 'Huỷ hỏng' }).first().click();
  await page.getByLabel(/Số lượng/).fill('200');
  await page.getByPlaceholder('Ví dụ: rau dập').fill('Rau dập, úng');
  await page.getByRole('button', { name: 'Ghi nhận huỷ' }).click();
  await expectText(page, 'Đã huỷ 200 g Rau cải', 'ghi nhận rau hỏng');

  await page.getByRole('tab', { name: /Đơn đặt hàng NCC/ }).click();
  await expectText(page, 'Lò mổ Tân Thành', 'đơn đặt sườn tự gửi cho nhà cung cấp');
  await shot(page, 'don-dat-hang');
  await page.getByRole('button', { name: 'Nhận hàng' }).first().click();
  await page.getByLabel(/Đơn giá/).fill('92');
  await shot(page, 'nhap-hang');
  await page.getByRole('button', { name: 'Nhập kho' }).click();
  await expectText(page, 'đóng đơn PO-', 'nhập lô mới và đóng đơn đặt hàng');

  await page.getByRole('link', { name: 'Đơn hôm nay' }).click();
  const row = page.getByRole('row').filter({ hasText: code2 });
  await row.getByRole('button', { name: 'Huỷ đơn' }).click();
  await page.getByLabel('Lý do huỷ').fill('Hết bún bò');
  await page.getByRole('button', { name: 'Huỷ & hoàn tiền' }).click();
  await expectText(page, 'hoàn 40.000 đ vào ví', 'huỷ đơn đã thanh toán, hoàn tiền');
  await shot(page, 'huy-don');

  await page.getByRole('link', { name: 'Ví nhân viên' }).click();
  await page.getByRole('combobox').selectOption({ label: 'NV003 · Lê Minh Châu' });
  await page.getByRole('button', { name: '100.000 đ' }).click();
  await page.getByRole('button', { name: /^Nạp 100.000/ }).click();
  await expectText(page, 'Số dư mới: 160.000 đ', 'nạp tiền mặt vào ví');
  await shot(page, 'nap-vi');

  await page.getByRole('link', { name: 'Món & thực đơn' }).click();
  await expectText(page, 'Công thức / 1 phần', 'trang món và công thức');
  await shot(page, 'mon-cong-thuc');
  await page.getByRole('link', { name: 'Báo cáo' }).click();
  await expectText(page, 'Rau dập, úng', 'báo cáo có hao hụt vừa ghi');
  await shot(page, 'bao-cao-cuoi-ngay');

  await browser.close();
  console.log(failures ? `\n${failures} bước KHÔNG đạt` : '\nTất cả bước đều đạt.');
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
