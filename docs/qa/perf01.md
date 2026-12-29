# UX00 và PERF01 — Giao diện khởi động và độ trễ Campaign

## Giao diện dùng làm mẫu

Mẫu UX00 chạy trực tiếp trong app. Campaign đặt boss, map, số sao của cấu hình
đang chọn và nút chơi trước danh sách màn và bảng luật. Lobby đặt mã phòng,
roster, Ready và Start trước chi tiết challenge. Một nhóm nút dùng chung giữa
Campaign, Local và Online đặt hành động đầu tiên gần tiêu đề. Giữ màu giấy, màu
mực, font và chân dung của game. Nội dung luật vẫn truy cập được từ cùng màn.

| Hành động | Trước, desktop y | Sau, desktop y | Trước, khung 390 y | Sau, khung 390 y |
| --- | ---: | ---: | ---: | ---: |
| Local Start game | 1.010 | 122 | — | 97 |
| Online Create room | 904 | 246 | — | 221 |
| Online lobby Ready | 950 | 494 | — | 527 |
| Campaign Play stage | 1.155 | 236 | 1.519 | 211 |
| Campaign lobby Ready | 1.111 | 407 | 1.203 | 388 |

Các mốc trước nằm ở bản Render. Mốc sau là Chromium với cấu hình mặc định
trên workspace, y từ đầu trang. Số ghế ở lobby ảnh hưởng vị trí. Kiểm riêng
lobby đủ ba người ở khung hẹp và thao tác Start trong luồng co-op hiện có.
Mỗi độ rộng trong kiểm tra bố cục có 15 điểm vào, gồm login, Home, setup Local,
Create/Join Online, lobby, Watch, Account, Map Maker và Campaign. Tất cả hiện
trong viewport đầu và trang không cuộn ngang. [Kiểm tra bố cục](../../scripts/campaign/setup-layout-check.js) · [Kiểm tra co-op](../../scripts/campaign/coop-browser-check.js).

Quy ước để dùng trong UX01–UX06. `ScreenHeader` đặt tên màn và nút quay lại,
`SetupActions` giữ hành động chính trước và trạng thái cạnh nút. Dùng `role=status`
cho trạng thái chờ, `role=alert` cho lỗi cần xử lý và `details` cho luật/tuỳ chọn
dài. Các màu và khoảng cách cùng họ với [prototype U01](../design/U01/index.html).
Màn hẹp cho nút tự xuống hàng, không dùng thanh phủ lên nội dung.

## So sánh luồng mở ván

Node 22, PostgreSQL 14 riêng, HTTP và WebSocket thật qua loopback. Mỗi ô có
20 lần Start. Đối chứng loopback chạy bảy nhóm. Phép so trước/sau thêm 30 ms
vào mỗi phản hồi TCP từ PostgreSQL. Đây là thí nghiệm nhạy theo độ trễ DB trên
máy thử. Phép đo Render công khai được ghi riêng bên dưới. Phòng thường dùng
cùng một số human, một bot, map và số lap tương ứng. `wide` là Twin Groves
129 ô, `small` là Acorn Patch 46 ô. Đo Start từ WS send đến state đầu tiên
phía host. Trung vị và p95 dùng nearest rank.

| Phòng | Loopback trước p95 | DB +30 ms trước, p50 / p95 | DB +30 ms sau, p50 / p95 |
| --- | ---: | ---: | ---: |
| Solo small | 47 ms | 387 / 478 ms | 118 / 131 ms |
| Co-op 2 small | 40 ms | 491 / 566 ms | 117 / 122 ms |
| Co-op 3 small | 41 ms | 541 / 580 ms | 120 / 123 ms |
| Co-op 2 wide | 46 ms | 496 / 579 ms | 126 / 138 ms |
| Co-op 3 wide | 44 ms | 529 / 545 ms | 127 / 135 ms |
| Online 2 small | 1,60 ms | — | 1,44 / 1,80 ms |
| Online 3 wide | 3,00 ms | — | 2,42 / 2,73 ms |

Ở đợt DB +30 ms trước, hai nhóm đối chứng Online không hoàn tất do runner
chưa bật trace cho `lobby_set`. Đã giữ lỗi này trong kết quả thô, sửa dụng cụ
và chạy cả hai nhóm Online loopback với mã server trước tối ưu. Hai nhóm
Online ở cột sau đều đủ 20 mẫu. Năm nhóm Campaign hoàn tất đủ 100 lần Start
mỗi bản. Lô sau đủ 140 lần Start, 0 lỗi và 0 timeout. Phía guest có p95
122–139 ms trong co-op và Ready p95 0,53–0,88 ms ở player loopback.

Một trace co-op ba người trên map nhỏ trước tối ưu có khoảng 157 ms kiểm
quyền và tài khoản, 244 ms ghi attempt, 147 ms lưu snapshot và 1,4 ms gửi
room/state. Ca tương ứng sau tối ưu có 31 ms kiểm quyền và tài khoản, 43 ms
ghi attempt, 38 ms ghi snapshot và 0,6 ms gửi. Các span lồng nhau không cộng
thêm vào tổng. Truy vấn theo batch vẫn xác nhận tài khoản và tiến trình của
host. Attempt và các ghế mới được ghi bằng một câu SQL nguyên tử, UUID đã
có được đối chiếu dưới lock. Bản ghi phòng mới dùng một upsert chung hàng
đợi với snapshot toàn server để bảo toàn thứ tự commit. Bàn chỉ xuất hiện
sau khi upsert thành công. [Luồng Start](../../server/campaign-rooms.js) · [Ghi attempt](../../server/campaign-postgres.js) · [Ghi room](../../server/db-postgres.js).

Khôi phục qua lần nâng cấp chấp nhận đúng fingerprint đang chạy trên Render
và đúng fingerprint mới đã được duyệt. Khi có thay đổi gameplay sau này, bộ
đối chiếu hai fingerprint sẽ không tự mở rộng tương thích. Test giữ nguyên
trạng thái ván, lobby và replay qua nâng cấp. Test fault giữ snapshot đầu
chứng minh chủ phòng reconnect, spectator và game intent đều không thấy
ván trước khi có bản lưu. Test lưu kết quả vẫn chạy mất DB, restart,
ghi đồng thời và retry không cấp sao hai lần. [Kiểm tra restore](../../server/test/campaign-restore.js).

## Vì sao chọn các tối ưu này

- **Vào phòng.** Socket thường nối và auth trong khi người dùng đang đọc
  catalogue. Tái sử dụng socket khi bấm vào chế độ. Link mời đi thẳng tới auth
  và join, phần catalogue chỉ tải khi quay lại. Catalogue công khai dùng
  ETag xác thực lại ở mỗi lần vào. Progress và unlock luôn đọc theo phiên
  tài khoản khi vào hoặc trở về sau khi lưu kết quả.
- **Trong phòng.** Pending hiển thị ngay khi Ready/Start hoặc chỉnh luật.
  Trạng thái Ready đổi sau phản hồi có revision phù hợp. Khi mạng chậm,
  pending vẫn hiển thị và nút không gửi cùng lệnh lần nữa. Khi thao tác lỗi,
  người chơi thấy thông báo và có thể thử lại.
- **Kích thước frame.** State đầu wide khoảng 29,6 kB (nhỏ khoảng 12,3 kB).
  Trên Render, các bước đi Baby đã đo khoảng 12 kB và cách nhau gần 300 ms.
  Trace local cho thấy serialize/broadcast dưới 2 ms trong các ca Start,
  còn chờ DB chiếm phần lớn. Ước tính trần hữu ích của giảm payload ở
  đường 2 Mb/s là 118 ms cho frame 29,6 kB trước overhead. Fixture Three
  Orchards có 80 cây và 87 dòng log chứa 61,6 kB JSON game. Map 29,2 kB,
  log 8,5 kB, danh sách cây 13,8 kB và các trường avatar trong state 32 byte.
  Ảnh avatar tải lên nằm ở room metadata nên không lặp theo từng bước. Tiếp tục đo
  log/avatar/frame cuối ván ở map rộng nếu có khiếu nại riêng trên mạng
  chậm. Đợt này giữ protocol snapshot hiện tại, nên resync, fork và tải
  replay vẫn đi đường cũ.
- **Lưu sao.** Có trace riêng từ `saving` đến receipt. Trong lô DB +30 ms, p95
  sau sửa vẫn 585–788 ms và ở nhóm co-op 3 có lúc cao hơn lô trước. Thay đổi
  đường Start không giải quyết độ trễ ghi kết quả. Giao diện vẫn chờ receipt
  thật và thể hiện rõ đang lưu.

## Chạy lại phép đo

Chạy benchmark vào PostgreSQL local dùng riêng có quyền tạo/xóa database.
Runner tự tạo DB mỗi lần. `GG_PERF_DB_DELAY_MS` là độ trễ mô phỏng phía trả
dữ liệu. Tài khoản và phòng đều tự tạo trong riêng lần chạy.

```sh
GG_TEST_PG_URL=postgresql://postgres@127.0.0.1:55413/postgres \
GG_PERF_DB_DELAY_MS=30 node scripts/campaign/measure-room-latency.js /tmp/gg-perf.json

GG_TEST_PG_URL=postgresql://postgres@127.0.0.1:55413/postgres \
GG_PERF_DB_DELAY_MS=30 GG_PERF_GROUPS=coop3-wide GG_PERF_BACKGROUND_ROOMS=8 \
GG_PERF_BROWSER_SAMPLES=20 GG_PLAYWRIGHT=/path/to/playwright GG_CHROMIUM=/path/to/chrome \
node scripts/campaign/measure-room-latency.js /tmp/gg-perf-browser.json
```

Mốc cold của server thử được ghi riêng ở `bootMs`. Các vòng thử Ready/Start
đều diễn ra sau khi service khởi động. Phần kết quả dùng vị trí cuối được gắn
nhãn fixture và chỉ phục vụ đo lưu sao. Mọi phép đo Start đi qua luồng tạo
ván thật. Để chạy bản trước, xuất checkout `08c5d44` riêng, dùng runner trên
với `GG_PERF_GROUPS=solo-small,coop2-small,coop3-small,coop2-wide,coop3-wide`
và cùng thiết lập DB. Thay đổi trace `lobby_set` chỉ cần nếu đo phòng thường
trên bản trước.

Để xem trace khi triển khai, bật `GG_CAMPAIGN_TIMING=true` và mở trang kiểm
với `?perf=1`. Server ghi JSON `gg.campaign.timing`, browser ghi buffer
`window.ggCampaignTimings`. Ghép bằng `traceId`, dùng thời gian đơn điệu của
từng phía. `screen.afterPaint` là sau hai nhịp animation frame của browser.
Log dùng operation, duration, room count và byte, không chứa nội dung
snapshot, mã phòng, email hoặc token. Tắt flag sau phiên đo.

## Tải nền, Chromium và ngân sách phản hồi

Thêm tám phòng Race đang hoạt động trên Three Orchards rồi chạy co-op ba
human trên Twin Groves, 20 Start mỗi bản ở cùng mức DB +30 ms.

| Chỉ số | Trước | Sau |
| --- | ---: | ---: |
| Phòng ghi ở đường Start | 9 | 1 |
| Snapshot trung vị | 1.329.757 B | 179.082 B |
| Snapshot save p50 / p95 | 189 / 237 ms | 42 / 141 ms |
| Start tới state host p50 / p95 | 595 / 645 ms | 131 / 238 ms |

Hai lô Chromium, mỗi lô 20 Start co-op hai human, có tám phòng nền. Proxy
thêm 125 ms mỗi chiều trên đường player và 30 ms phía DB. Dùng cùng bộ
quan sát DOM để lấy click đến sau lần bàn đầu tiên được paint. Thời gian
chờ tới nút pending đo bằng client trace ở bản sau.

| Chỉ số Chromium | Trước p50 / p95 | Sau p50 / p95 |
| --- | ---: | ---: |
| Start click → board paint | 808 / 866 ms | 381 / 397 ms |
| Start click → pending commit | — | 0,4 / 0,5 ms |

Cùng phương pháp, p95 click → paint giảm khoảng 54%. Ready p95 0,82 ms
ở lô có tám phòng nền khi RTT loopback p95 0,69 ms. Giữ mục tiêu 100 ms
cho pending, Ready chênh RTT không quá 150 ms và p95 Start 2,5 s. Các mốc
đạt trong môi trường thử. Điều kiện đo lại sau deploy là cùng region người đo
và cùng phương pháp click → paint trên Render. Lần boot mới ở hai lô
Chromium mất 789 ms kể cả khởi tạo DB riêng. Đây là boot của test service,
được ghi riêng ngoài 20 mẫu warm.

55/55 suite phát hành qua, gồm 24 ván thật ở bài lifecycle, toàn bộ luồng
browser, PostgreSQL và kiểm replay. Sau suite, chạy riêng ca PG xác nhận
snapshot phòng mới đọc được trước shutdown và không xóa dòng phòng nền.

## Đối chiếu Render

Bản công khai vẫn chạy fingerprint CP12. Lần đầu lúc **19:52 ICT, 28/12/2026**,
sau hơn 15 phút không có request từ lượt audit này, trả HTTP 200 ở
`/health` sau 490 ms (TTFB 490 ms, edge HKG, 0 WS tại lúc trả response).
Không quan sát được pha khởi động lạnh; traffic của người dùng khác và
cấu hình instance không nằm trong phạm vi đo. Ghi lần này riêng khỏi mẫu
warm. Boot ở môi trường thử đã được đo riêng, không dùng nó thay cho Render.

Sau đó hai phòng Baby co-op thử mới ở khung giờ đo thứ hai nhận board
phía host sau **4.057 và 5.139 ms**. Guest nhận ở cùng mốc làm tròn. Ping
ứng dụng 258–263 ms (5 mẫu), Ready 261–266 ms (4 mẫu), auth socket
649–656 ms (2 mẫu). Hai phòng thử đã chờ receipt abandon sau khi rời.
Kết quả phù hợp với lô PERF00 ở [ROADMAP](../../ROADMAP.md) và là số
của bản trước tối ưu. Sau deploy, chạy lại cùng phép đo warm và đọc trace
server. Dashboard hoặc log host mới có thể xác nhận cold start, region DB,
pool wait và CPU production.
