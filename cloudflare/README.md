# Cốt Đờ Store — backend

- Trang khách: https://cotdostore.github.io/shopweb/customer-portal/
- Trang quản trị: https://cotdostore.github.io/shopweb/admin/
- API/bot: https://cotdo-messenger-bot.kazuto121100.workers.dev

Sửa giao diện trực tiếp trong `admin/`, `customer-portal/` và `portal-assets/`.
GitHub Pages chuyển link `/chatgpt/` cũ sang `/customer-portal/`; repo không giữ bản sao giao diện ở thư mục cũ.
`prices-core.js` là nguồn duy nhất của logic giá dùng chung cho web và bot.
`portal-assets/duration.mjs` là nguồn duy nhất của cách tính hạn dùng.
Thư mục `cloudflare/` chỉ giữ backend, schema và công cụ triển khai.

## Đóng gói và triển khai

Cần Node.js 18 trở lên:

```powershell
node cloudflare/build.mjs
```

Kết quả nằm trong `dist/modules.json`, được Git bỏ qua. Build không sinh file web.
Cấu hình Worker và D1 nằm trong `deployment.json`; schema nằm trong `portal/schema.sql`.

Upload các module bằng Cloudflare API dạng multipart, main module `bot/worker.js`.
Kế thừa toàn bộ bindings hiện có với `bindings_inherit=strict`, giữ Durable Object và cron.
Giữ các secret `PAGE_ACCESS_TOKEN`, `VERIFY_TOKEN`, `PORTAL_KEY`; không ghi secret vào repo.
Không đổi `PORTAL_KEY` khi dữ liệu D1 vẫn dùng khóa cũ.

## Đồng bộ Docs và quản lý khách

File Apps Script duy nhất nằm tại `portal-assets/Code.gs` và `portal-assets/appsscript.json`.
Script properties: `PORTAL_SYNC_URL`, `PORTAL_SYNC_TOKEN`.
Mỗi lượt chạy, script gọi GET `/portal/api/sync` bằng sync token để lấy các Docs của tài khoản đang bật trên web, rồi POST nội dung về cùng endpoint. Không trả thông tin khách hay mật khẩu trong danh sách.
Thêm, đổi hoặc tắt Docs ngay trên trang quản trị; không cần sửa Script properties hay tạo lại token. `PORTAL_DOC_IDS` cũ được bỏ qua.
Google account chạy script vẫn cần quyền đọc từng Docs. Nếu Docs chưa được chia sẻ cho account đó, script không thể đọc.
Nâng cấp bản cũ: triển khai backend mới trước, thay `Code.gs` trong dự án Apps Script hiện có. Giữ nguyên hai properties và trigger `syncPortal`; không cần cấp thêm scope.
Chạy `installSync` một lần để đọc Docs mỗi 5 phút; trang khách kiểm tra lại mỗi 15 giây.
Docs hỗ trợ mẫu cũ (email và mật khẩu ở hai dòng liên tiếp, hyperlink xác minh) hoặc nhãn `Tk:`, `Mk:`, `Link 2fa: https://…`. Trong tab được chọn, lấy tài khoản đầu tiên; mật khẩu và link HTTPS 2FA phải nằm sau email đó và trước email tài khoản kế tiếp, không lấy chéo từ tài khoản khác.
Netflix (mã dịch vụ `netflix`, `netflix-…` hoặc `netflix1`, …) dùng mẫu riêng: `Email: fixture@example.test`, `Access key: key-do-shop-cap` (hoặc `Access code:`), `Tên profile: Khách 01`, `PIN: 0123`, `Link 2fa: https://example.test/netflix-verify`, mỗi trường một dòng (cũng hỗ trợ `Profile:` và `Mã PIN:`). Có thể đặt các dòng trong cùng một đoạn văn hoặc trong bảng. PIN giữ nguyên 4 chữ số, kể cả số 0 đầu. Chỉ lấy các trường thuộc email đầu tiên, không ghép với email tiếp theo. Web khách hiển thị email, access key, tên profile, PIN và nút lấy mã 2FA cho Netflix; các dịch vụ khác giữ nguyên tài khoản, mật khẩu và 2FA. Triển khai backend mới trước, sau đó thay `portal-assets/Code.gs` trong dự án Apps Script hiện có và chạy `syncPortal`; giữ nguyên token, properties, scope và trigger.
Một Docs có thể liên kết nhiều tài khoản qua các tab khác nhau: dán nguyên link `https://docs.google.com/document/d/ID/edit?tab=t.0` vào nguồn của mục thứ nhất, dùng link tới tab khác cho mục tiếp theo. `t.0` là ID thật của tab, không phải số thứ tự. Script đọc Docs một lần mỗi lượt và gửi riêng thông tin của từng tab. Tab được chỉ định mà bị xóa/không tồn tại sẽ báo lỗi, không lấy tab khác. Đổi nguồn hoặc mã dịch vụ sẽ xóa thông tin cũ của mục đó cho đến khi đồng bộ thành công. Không cần đổi schema, token hay trigger; thay Code.gs trước khi thêm các liên kết theo tab.
Nếu Docs có nhiều tab, ưu tiên tab chứa email tài khoản, rồi tên `acc chính`/`main`/`primary`, sau đó `đang dùng`/`active`/`current`. Hạ ưu tiên tab hết hạn, cũ, backup hoặc nằm trong tab lưu trữ. Cùng mức ưu tiên thì lấy tab đứng trước trong thứ tự tài liệu. Đây là suy đoán từ nội dung và tên tab, không kiểm tra tài khoản có đăng nhập được hay không. Docs một tab vẫn hoạt động như cũ. Sau khi nâng cấp Code.gs, giữ nguyên trigger và token hiện có.
Token GitHub quản trị phải có quyền Admin đối với `cotdostore/shopweb`.
Phiên quản trị chỉ giữ trong bộ nhớ tab và hết hạn sau hai giờ.

Lệnh Page: `/id ID`, `/cap ID gpt 3month`, `/block ID`, `/unblock ID`, `/taikhoan ID`, `/xoa ID`.
`/admin` mở menu. Tài khoản cá nhân có PSID khớp `PORTAL_ADMIN_PSID`, sau khi tin nhắn được Meta xác minh, dùng `/id`, `/cap`, `/taikhoan`, `/block`, `/unblock`, `/xoa` để quản lý mọi ID khách, kể cả ID tạo từ web hoặc cuộc chat khác. Các cuộc chat khác vẫn chỉ xem, khóa, mở khóa và xóa ID của chính mình. `/cap` từ phía Page giữ luồng cấp dịch vụ hiện có.
Nút Xóa ID trên web và lệnh `/xoa` dùng chung transaction xóa khách, quyền và phiên;
tài khoản dịch vụ dùng chung vẫn giữ nguyên.
Nút Xóa trong danh sách tài khoản dịch vụ xóa bản kết nối, thông tin đăng nhập đã mã hóa và quyền cấp của tài khoản đó trong một transaction. Google Docs gốc, khách hàng và các gói khác giữ nguyên; Docs đã xóa khỏi danh sách sẽ không còn được script tự đồng bộ.
