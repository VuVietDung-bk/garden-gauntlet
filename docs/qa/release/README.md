# CP12 — bản bàn giao

**55/55 suite phát hành qua**, Node22.12.0, PostgreSQL14 thử nghiệm riêng,
Chromium desktop/hẹp. [checks.json](checks.json) ghi command, trạng thái, elapsed,
rules/source hashes; [review.json](review.json) ghi kết quả kiểm bằng chứng thực.
Không deploy Render, không truy cập Supabase production, không mobile/human
playtest. Các mục hậu kiểm production nằm riêng trong ROADMAP/DEPLOY.

- Cờ Campaign: catalogue/capability, chặn tạo solo/co-op qua WS, client khóa nút và giải thích, restore bị interrupt0sao, giữ records/unlock và trận thường hoạt động.
- Boot: DB migration/recovery lỗi thì không HTTP/WS listen. PG fresh/legacy/v2→v3, RLS/ACL, FK/index, idempotency, concurrent/retry/rollback/crash/restart đã qua các suite storage.
- Luật:5màn,20challenge,80mask/240cấu hình, profile/whitelist, modifier đúng phía, mine/alliance, petrification, item/giá/recharge và score/unlock.
- [Lifecycle](lifecycle.json):29ván đầy đủ, không fixture game/award, giữ mọi retry. Đủ5map/lap, solo thắng/thua, refresh/restart,2/3human và non-host thắng. Có thắng Eris solo4challenge mở5xanh thật. Đây là kiểm chức năng, không phải29mẫu sức mạnh vô tư.
- Replay: tải JSONv1 đầy đủ, reconstruct khớp, receipt đúng, không account/session. Rawfile có thể sinh lại; giữ [digest và kết quả kiểm](replay-verification.json).
- Trận thường:Local/Online/Spectator/Preferences tại1440/390px,24check; Node/browser parity68cảnh; avatar9contract; control/preference7check. Report chi tiết là kết quả tại thời điểm kiểm, đường dẫn ảnh trong đó trỏ output đã dọn.
- Dữ liệu ván mẫu sau cleanup vẫn khớp2.008transition,295quyết định Hard lịch sử và digest placement gốc: [kết quả](human-reconstruction.json). Archive mới lưu đủ profile/Eris dependency; archive5file cũ vẫn đọc được.

Lô1.200ván CP11 và624ván Eris giữ identity riêng, không biến thành số đo mới
vì thêm cờ phát hành. Tham chiếu [Campaign](../campaign/README.md) và
[Eris](../eris/README.md) để đọc giới hạn.

## Checkout sạch

Lần đầu phát hiện3test ghi vào thư mục output chưa tạo. Đã sửa từngtest để tự
tạo thư mục; không giải quyết bằng giữ lại folder cũ. `npm test` cũng kiểm
protocol và archive, tổng13suite. Kết quả checkout mới cuối cùng được ghi trong
[clean-checkout.json](clean-checkout.json), cùng kiểm source/seed restore của
hai archive Campaign/Eris.

## Chạy lại

Dùng command ở [QA guide](../README.md#kiểm-bản-hiện-hành). Full replay, logs,
screens và fakefixtureDB chỉ nằm ở thư mục ignored trong lần kiểm; không đẩy
các output đó lên Git. Seed/nguồn/tổng hợp vẫn có thể dùng để tái tạo khi cần.
