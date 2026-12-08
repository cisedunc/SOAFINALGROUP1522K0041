// API error codes -> what the user should know and do (Vietnamese UI)
const MESSAGES = {
  NETWORK_ERROR: 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.',
  INVALID_CREDENTIALS: 'Sai tên đăng nhập hoặc mật khẩu.',
  UNAUTHENTICATED: 'Phiên đăng nhập đã hết. Vui lòng đăng nhập lại.',
  INVALID_TOKEN: 'Phiên đăng nhập đã hết. Vui lòng đăng nhập lại.',
  VALIDATION_ERROR: 'Thông tin chưa hợp lệ. Kiểm tra lại các ô đã nhập.',
  FORBIDDEN: 'Bạn không có quyền thực hiện thao tác này.',
  TOO_MANY_REQUESTS: 'Thao tác quá nhanh. Vui lòng đợi một chút.',
  SERVICE_UNAVAILABLE: 'Hệ thống đang bận. Vui lòng thử lại sau ít phút.',
  UPSTREAM_UNAVAILABLE: 'Hệ thống đang bận. Vui lòng thử lại sau ít phút.',
  EMPLOYEES_ONLY: 'Chỉ nhân viên mới đặt được món.',
  // ordering
  DISH_NOT_ON_MENU: 'Món này không có trong thực đơn hôm nay.',
  ORDERING_CLOSED: 'Món này đã hết giờ đặt.',
  DUPLICATE_DISH: 'Mỗi món chỉ chọn một lần, dùng số lượng để đặt nhiều phần.',
  INSUFFICIENT_STOCK: 'Bếp vừa hết nguyên liệu cho món này. Bạn chưa bị trừ tiền.',
  INSUFFICIENT_BALANCE: 'Số dư ví không đủ. Nạp thêm tại quầy thu ngân rồi đặt lại.',
  ORDER_INTERRUPTED: 'Đơn bị gián đoạn và đã được huỷ, tiền (nếu đã trừ) đã hoàn lại.',
  ORDER_NOT_FOUND: 'Không tìm thấy đơn.',
  ORDER_NOT_CANCELLABLE: 'Đơn này không còn huỷ được (bếp đã nấu hoặc đơn đã xong).',
  KITCHEN_ALREADY_STARTED: 'Bếp đã bắt đầu nấu đơn này nên không huỷ được.',
  IDEMPOTENCY_KEY_REQUIRED: 'Thiếu mã chống đặt trùng. Tải lại trang rồi thử lại.',
  // kitchen
  TICKET_ALREADY_MOVED: 'Phiếu này vừa được người khác cập nhật. Bảng đã được làm mới.',
  TICKET_NOT_FOUND: 'Không tìm thấy phiếu bếp.',
  PICKUP_CODE_NOT_FOUND: 'Không có đơn hôm nay với mã này.',
  NOT_READY: 'Món của mã này chưa nấu xong.',
  ALREADY_SERVED: 'Mã này đã nhận món rồi.',
  STAFF_ONLY: 'Chỉ nhân viên bếp hoặc quản lý mới làm được thao tác này.',
  INVALID_TRANSITION: 'Trạng thái đơn đã thay đổi. Tải lại trang.',
  STOCK_SHORTAGE: 'Kho không đủ nguyên liệu để xuất cho đơn này. Kiểm tra lại tồn kho.',
  // stock
  EXPIRY_IN_PAST: 'Hạn sử dụng phải từ hôm nay trở đi.',
  PURCHASE_ORDER_NOT_OPEN: 'Đơn đặt hàng này đã nhận hoặc đã huỷ.',
  LOT_NOT_FOUND: 'Không tìm thấy lô hàng.',
  NOT_ENOUGH_IN_LOT: 'Số lượng lớn hơn số còn lại của lô (hoặc lô đã hết/hết hạn).',
  INGREDIENT_NOT_FOUND: 'Không tìm thấy nguyên liệu.',
  // menu
  UNKNOWN_INGREDIENT: 'Công thức có nguyên liệu không có trong kho.',
  DUPLICATE_INGREDIENT: 'Mỗi nguyên liệu chỉ ghi một lần trong công thức.',
  DISH_EXISTS: 'Đã có món trùng tên.',
  DISH_NOT_FOUND: 'Không tìm thấy món.',
  UNKNOWN_DISH: 'Có món không tồn tại hoặc đã ngừng bán.',
  DATE_IN_PAST: 'Không sửa được thực đơn của ngày đã qua.',
  INVALID_SALE_WINDOW: 'Giờ mở bán phải trước giờ đóng.',
  // wallet
  USER_NOT_FOUND: 'Không tìm thấy nhân viên.',
};

export function messageFor(code, body) {
  if (code === 'INSUFFICIENT_STOCK' && body?.details?.shortages?.length) {
    return `Không đủ nguyên liệu: ${body.details.shortages.map((s) => s.name).join(', ')}. Bạn chưa bị trừ tiền.`;
  }
  return MESSAGES[code] || body?.message || 'Có lỗi xảy ra. Vui lòng thử lại.';
}

export const LABEL = {
  PENDING: 'Đang xử lý',
  PAID: 'Đã thanh toán',
  PREPARING: 'Đang nấu',
  READY: 'Sẵn sàng nhận',
  SERVED: 'Đã nhận món',
  CANCELLED: 'Đã huỷ',
  FAILED: 'Không thành công',
  QUEUED: 'Chờ nấu',
  SERVING: 'Đang giao',
  ACTIVE: 'Đang dùng',
  DEPLETED: 'Đã dùng hết',
  EXPIRED: 'Hết hạn',
  SENT: 'Đã gửi NCC',
  RECEIVED: 'Đã nhận hàng',
  TOPUP: 'Nạp tiền',
  PAYMENT: 'Thanh toán',
  REFUND: 'Hoàn tiền',
  RECEIPT: 'Nhập kho',
  CONSUME: 'Xuất bếp',
  WASTE: 'Huỷ',
};

export const Status = ({ s }) => <span className={`status status--${String(s).toLowerCase()}`}>{LABEL[s] || s}</span>;
