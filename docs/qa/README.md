# QA — hồ sơ giữ lại và tái tạo

Giữ input không tái tạo được, manifest seed đăng ký trước, source đóng băng và
kết quả tổng hợp có ích. Bỏ ảnh chụp, log, database fixture, raw row/telemetry và
report trung gian có thể chạy lại. Các file lớn không trở thành kho training;
raw ván mẫu người dùng vẫn private trong `server/.data/`. Tải JSON ván mới xong
trong giao diện để thu thập thêm dữ liệu riêng.

| Hồ sơ | Phạm vi |
| --- | --- |
| [Campaign](campaign/README.md) | CP11: 1.200 ván, năm màn×16 challenge mask×3 party×5 seed; không có lỗi/cap |
| [UX00 và PERF01](perf01.md) | Bố cục ngoài ván, đối chứng Start và hướng dẫn đọc trace Campaign |
| [UX05–UX07](ux05-ux07.md) | Account, Guide, Map Maker, cuộn trước/sau, zoom 200% và ảnh đối chứng màn đấu |
| [UX03–UX04](ux03-ux04.md) | Home, bootstrap, Local, Online và Watch qua luồng thật trên laptop |
| [UX02](ux02.md) | Lobby Campaign, luồng mời, lỗi mạng, Ready/Start và lưu kết quả |
| [UX01](ux01.md) | Campaign catalogue, 20 lượt chọn và mở ván hoặc phòng ở hai khung laptop |
| [UX-L](ux-l.md) | 27 lượt kiểm trọn luồng trên laptop, đối chiếu cuộn trang và focus |
| [Eris](eris/README.md) | CP09: 624 ván paired, policy đã đóng băng; prefix Warp sửa sau được ghi riêng |
| [Hard lịch sử](history/hard/results.md) | 1.000 ván RNG gốc trước Campaign; giữ seed, source và thống kê |
| [Easy lịch sử](history/easy/results.md) | 2.000 ván Baby/Easy/Medium, mỗi nguồn đúng manifest |
| `cp10-cp11/` | Hồ sơ xác nhận trước CP12, không phải chạy lại dưới fingerprint mới |
| [Phát hành CP12](release/README.md) | Kiểm bản bàn giao sau cleanup, migration, restart, HTTP/WS, Chromium |
| [Cleanup](cleanup.json) | Dung lượng/file trước–sau và script một lần đã bỏ |

Các JSON lịch sử giữ nguyên source identity, kể cả các đường dẫn output cũ bên
trong report. Chúng là ghi nhận đã kiểm ở thời điểm đó; output gốc đã được dọn.
Không dùng đường dẫn còn ghi trong report như lời hứa raw row vẫn tồn tại.
Report mới luôn dùng thư mục evidence mới và source hiện hành.

## Kiểm bản hiện hành

```bash
npm ci
npm run build
npm test
GG_TEST_PG_URL=postgresql://USER@localhost:PORT/postgres \
GG_PG_SSL=false \
GG_PLAYWRIGHT=/path/to/playwright \
GG_CHROMIUM=/path/to/chrome \
npm run test:release -- server/test/evidence/new-release
node scripts/campaign/review-acceptance.js server/test/evidence/new-release docs/qa/campaign
```

PostgreSQL phải là cluster thử có quyền tạo/drop database. Không dùng production.
Chromium chạy desktop và viewport hẹp; không Android/iOS hoặc human playtest.
Bộ release ghi hash source, kết quả từng suite, lifecycle và ảnh vào thư mục
ignored. Reviewer kiểm source hiện hành, replay đầy đủ không fixture, privacy,
modes thường và hồ sơ tổng hợp CP11 lịch sử, không biến 1.200 ván thành mẫu mới.

## Đo lô mới, chưa đọc outcome trước

```bash
node scripts/campaign/measure-acceptance.js register server/test/evidence/new-study 5
node scripts/campaign/measure-acceptance.js run server/test/evidence/new-study 2
node scripts/campaign/measure-acceptance.js summary server/test/evidence/new-study
node scripts/campaign/report-acceptance.js server/test/evidence/new-study
```

Giữ nguyên source trong cả lô, không thay seed hay dừng sau kết quả đẹp. Lô mới
sinh OS-random seed mới, không tái dùng lô lịch sử để cân bot. Thời lượng trong
0,5–2× mẫu253 được scale theo map/ghế/lap chỉ dùng đọc số liệu; ngắn/dài/error/
timeout vẫn giữ ở mẫu số. Không tính cap thành thắng và không ép production có
turn cap. Human controller Medium là kiểm chức năng/cân bằng với controller đó,
không phải ước lượng người thật.

## Tái tạo raw đã dọn từ seed/source cũ

Tạo checkout riêng của commit đã bàn giao, rồi chạy helper từ checkout gốc:

```bash
git worktree add --detach /tmp/gg-reproduce HEAD
node scripts/campaign/restore-measurement.js campaign /tmp/gg-reproduce
cd /tmp/gg-reproduce
npm ci
node scripts/campaign/measure-acceptance.js run server/test/evidence/reproduced-campaign 2
node scripts/campaign/report-acceptance.js server/test/evidence/reproduced-campaign
```

Helper chỉ nhận archive Campaign/Eris do repo giữ, kiểm SHA/path và từ chối ghi
đè workspace hiện tại hoặc output cũ. Nó chép frozen files/manifest vào checkout
riêng. Ván dùng cùng seed/policy/map; wall time và UUID không phải dữ liệu có thể
khớp byte. Sau khi xong, xóa worktree thử nếu không cần output.

Eris dùng `restore-measurement.js eris ...`, sau đó `measure-eris.js run
server/test/evidence/reproduced-eris 2`, `measure-eris.js summary ...`,
`report-eris.js ...`; có thể chạy `collect-eris-telemetry.js` và `audit-eris.js`
trên lô tái tạo khi cần phân tích từng nước. Đó là replay lô cũ, không phải số
mẫu độc lập tăng thêm. Archive Hard/Easy trước Campaign là số liệu lịch sử;
các script so SHA/before-after chỉ dùng một lần đã được loại. Nghiên cứu mới
nên dùng runner/hợp đồng hiện hành, ghi matchup/RNG/source rõ ràng.

## Ván mẫu người dùng

`study-plans.js` và `study-placement.js` dựng lại từ raw JSONL riêng với trusted
bundle ở `docs/ai/hard/rules/`. Header chỉ chọn hash nguồn đã tin cậy, không đưa
mã thực thi từ replay vào engine. Metadata gọn giữ map,253turn và digest report;
không giữ hàng MB bản phân tích lặp lại. Không commit dữ liệu account/session.
