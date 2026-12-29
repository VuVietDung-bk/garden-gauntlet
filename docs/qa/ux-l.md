# UX-L — Nghiệm thu bố cục laptop

Đo giao diện trước UX-L và sau UX-L bằng Chromium 159.0.8154.6 trên cùng bản
server thử cục bộ, với tài khoản độc lập cho từng vai. Dùng ba viewport CSS ở
zoom 100%. Mẫu Campaign được chụp trước khi áp dụng bố cục chung. Tại chiều
cao 650 px, mép dưới của Play trong mẫu nằm ở y=513.

## Kết quả trọn luồng

Mỗi ô là số sự kiện cuộn trang / số lần đổi hướng cuộn / số bảng mở, trước →
sau. Đếm mọi thay đổi `window.scrollY`, kể cả trang tự cuộn khi focus hoặc
khi Chromium đưa điều khiển vào vùng nhìn. Một thao tác có thể tạo nhiều sự
kiện. Đo từ khi bắt đầu chọn đến khi vào đúng phòng hoặc trận. Cử chỉ thử
cuộn nội dung của hộp thoại được kiểm riêng. Scroll trong hộp thoại dùng
`scrollTop` của vùng nội dung.

| Luồng và kết quả | 1366×768 | 1280×720 | 1280×650 |
| --- | --- | --- | --- |
| Campaign solo chọn Baby, bật bốn challenge và vào trận | 2/1/0 → 0/0/0 | 2/1/0 → 0/0/0 | 2/1/0 → 0/0/0 |
| Local đổi map, controller ghế 4 và vào trận | 1/0/0 → 0/0/1 | 1/0/0 → 0/0/1 | 2/0/0 → 0/0/1 |
| Online đặt Starting sun thành 87 và tạo phòng | 2/0/1 → 0/0/1 | 3/1/1 → 0/0/1 | 3/1/1 → 0/0/1 |
| Guest Online nhập mã sai, sửa và vào đúng phòng | 0/0/0 → 0/0/0 | 0/0/0 → 0/0/0 | 0/0/0 → 0/0/0 |
| Host Online đổi map, thêm hai AI, Ready và Start đủ bốn ghế | 0/0/0 → 0/0/0 | 0/0/0 → 0/0/0 | 0/0/0 → 0/0/0 |
| Guest Online Ready và vào trận | 0/0/0 → 0/0/0 | 0/0/0 → 0/0/0 | 0/0/0 → 0/0/0 |
| Guest Campaign nhập mã và vào nhóm | 0/0/0 → 0/0/0 | 0/0/0 → 0/0/0 | 0/0/0 → 0/0/0 |
| Host Campaign bật bốn challenge, Ready và Start đủ ba người và boss | 2/0/1 → 0/0/1 | 1/0/1 → 0/0/1 | 1/0/1 → 0/0/1 |
| Guest Campaign đọc bốn challenge đã chọn, Ready và vào trận | 2/1/1 → 0/0/0 | 2/1/1 → 0/0/0 | 3/1/1 → 0/0/0 |

Tổng 27 lượt kiểm. Cuộn trang giảm từ 29 xuống 0, đổi hướng từ 8 xuống 0.
Chín lần mở bảng ở mỗi bản. Local dùng thêm một lần mở thư viện để so map
và vẫn có thể đổi map bằng selector tại chỗ. Guest Campaign thấy challenge
đã chốt ngay trong lobby nên bớt một lần mở bảng.

Đã đối chiếu ảnh chụp trước/sau tại ba kích thước. Kiểm thêm 45 vị trí nút
mặc định, gồm Home, đăng nhập, Watch, Account và Map Maker. Ca đầy ghế dùng
tên dài liền chữ. Lỗi mã phòng và nút Join cùng nằm trong viewport. Khi đóng
bảng map, focus trở về Browse maps và selector hiển thị map đã áp dụng.
Stage rules nhận PageDown, Close còn nhìn thấy và Escape trả focus về nút mở.
Advanced giữ Apply ngoài vùng cuộn và giữ giá trị cũ khi thoát bằng Escape.

Lobby Campaign lấy danh sách challenge từ màn hiện hành của phòng. Khi đổi
sang màn khác, áp dụng màn mới rồi mở lại bảng để chọn challenge của màn đó.

## Chạy lại

```bash
npm run build
GG_PLAYWRIGHT=/path/to/playwright GG_CHROMIUM=/path/to/chrome \
  GG_UXL_SCREENSHOTS=/tmp/gg-uxl-screens node scripts/campaign/laptop-flow-check.js
GG_PLAYWRIGHT=/path/to/playwright GG_CHROMIUM=/path/to/chrome \
  node scripts/campaign/setup-layout-check.js
```

Để đối chứng, chạy cùng script với `GG_UXL_BASELINE` trỏ vào một thư mục
chứa `index.html`, `app.js`, `styles.css` và `net.js` trước UX-L. Dùng một thư mục tạm cho ảnh
và JSON, theo chính sách lưu hồ sơ QA. Việc đo lại độ trễ trên Render do
người dùng thực hiện sau khi hoàn thành toàn bộ UI.
