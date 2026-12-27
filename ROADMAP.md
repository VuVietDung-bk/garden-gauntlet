# Garden Gauntlet — Checklist phát triển

Cập nhật CP12: bàn giao bản Campaign năm màn để người dùng tự deploy Render.
Checklist này giữ công việc tiếp theo và các điều kiện đã chốt. Các subcheck đã
xong, nhật ký thử tham số và đường dẫn artifact hết dùng đã được gom lại; bằng
chứng còn giá trị nằm ở [docs/qa](docs/qa/README.md).

## Các phần đã hoàn thành

| Mục | Kết quả và nơi bảo trì |
| --- | --- |
| B01–B04 | Hợp đồng luật, fixture và harness đối chứng. Giữ input tái sử dụng trong `scripts/ui-fixtures/`, runner trong `scripts/ai-baseline/`. |
| U01–U06 | UI gameplay, điều hướng, trạng thái và công cụ. Giữ [prototype U01](docs/design/U01/index.html). Không yêu cầu Android/iOS hoặc người playtest theo chỉ đạo người dùng. |
| U07–U09 | Bố cục theo U01, asset riêng 20 cây/8 item và portrait bot. Nguồn `art/garden.js`; không chỉnh bản SVG sinh ra. |
| A01–A08 | Medium giữ policy Hard cũ; Hard có tìm chuỗi hành động, kinh tế, chiến thuật map và shop. |
| A09–A11 | Baby giữ Easy cũ; Easy spam kinh tế và tiêu sun đơn giản. [Đợt nghiệm thu 2.000 ván lịch sử](docs/qa/history/easy/results.md). |
| A12 | Kinh tế/đội hình Hard theo ván mẫu; [thiết kế hiện hành và giới hạn](docs/ai/hard/README.md). A12.17–18 thử nhỏ đã được thay bằng [1.000 ván ngẫu nhiên](docs/qa/history/hard/results.md), không tiếp tục cân theo vài seed. |
| R01–R03 | Headless, HTTP/WS, khôi phục phòng, Chromium desktop/hẹp và bàn giao người dùng tự deploy. Kiểm hiện hành chạy bằng `npm run test:release`. |
| JSON ván vừa xong | Download đúng room vừa hoàn thành, v1 tái dựng được, không đưa token/tài khoản vào file. Không lưu full replay lịch sử vào DB. |
| DB01–DB02 | Chuẩn hóa SQL, RLS, transaction, import legacy, adapter file/PG và kiểm migration trên PostgreSQL thử nghiệm. [Hướng dẫn lưu trữ](server/campaign-storage.md). |

## Campaign — Luật không được thay ngầm

- [x] Năm màn Race: Baby Tiny/5 lap, Easy Mini/4, Medium Small/3, Hard Medium/2, Eris map riêng/2. Settings/map/challenge ở [shared/campaign.json](shared/campaign.json), có validate và snapshot phiên bản.
- [x] Thắng thường 1 sao; chọn n trong bốn challenge và thắng được n+1 sao. Modifier không ghi “bot” áp cho người chơi. Từng handler chạy thật, không chỉ là khai báo JSON.
- [x] Solo ghi xanh; co-op 2–3 người ghi vàng khi bất kỳ human thắng. Lưu best bằng MAX, không cộng dồn. `xanh=soloBest`, `vàng=max(0,coopBest-soloBest)`, `rỗng=5-max(soloBest,coopBest)`.
- [x] Qua màn mở màn chuẩn kế tiếp; qua cả bốn màn chuẩn mới host màn Eris. Chỉ thắng Eris solo đủ bốn challenge, tức 5 xanh, mới mở bot trong trận thường. 5 vàng hay trộn sao không thay được điều kiện này.
- [x] Human rớt mạng hóa đá: miễn damage/effect, bỏ lượt, cây vẫn hoạt động; rejoin giải đá và chơi từ lượt tiếp theo. Tất cả human out thì abandoned, không sao/unlock. Spectator không giữ run sống.
- [x] Spore Mine vẫn phá cây của mình như FFA; liên minh co-op không miễn nổ cây. 2v2 thường vẫn dùng đội ghế 1+4/2+3.
- [x] Eris chỉ trồng Sunflower, Twin Sunflower, Wall-nut, Tall-nut, Chomper và dùng shop; không Survival. Chomper tầm hai ô phía trước, ưu tiên hai ô đường hữu ích, có bảo vệ Nut và quản lý kinh tế/đồ.
- [x] Challenge Eris: bắt đầu checkpoint đầu; human cấm Puff/Chomper; Eris có 20 Antidote+1 Mine; Chomper Eris recharge 3 và giá 300. Chomper thường giá 350, digestion 12; planting recharge khác digestion.

## CP01–CP11 — Đã hoàn tất

- [x] **CP01:** Chốt hợp đồng, map/lap và challenge. [Spec được duyệt](docs/campaign/CP01.md), [guide cấu hình hiện hành](shared/campaign.md).
- [x] **CP02:** Catalogue/resolver dùng chung, target theo side, snapshot bất biến, từ chối setting/modifier/profile/map không hỗ trợ.
- [x] **CP03:** Tính sao/record/receipt thuần; một lần thắng gắn đúng challenge/run; màu sao và tie ổn định, không union challenge qua nhiều ván.
- [x] **CP04:** Migration v3, attempt/participant/result/progress/unlock, pending-result recovery; file/PG cùng hợp đồng, transaction và cấp thưởng idempotent.
- [x] **CP05:** Tạo và chạy solo authoritative; prerequisite, account-bound resume, thắng/thua/retry/restart và chốt thưởng từ engine.
- [x] **CP06:** Bốn màn chuẩn đủ 16 handler, mọi tập challenge; đặt cây/move/income/shop/item/recharge/checkpoint/maxHP áp đúng bên và đúng luật.
- [x] **CP07:** Co-op invitation/Ready/host, 2–3 human+boss, không takeover human hóa đá; account nhận thưởng, không gắn nhầm spectator.
- [x] **CP08:** UI catalogue/challenge/luật/ready/run/result, record riêng với thưởng ván, refresh, retry, tải JSON và lỗi lưu thưởng.
- [x] **CP09:** Profile registry có version, whitelist ở engine, policy Eris riêng, portrait, map, challenge, prerequisite/unlock/selection. Giữ kết quả [624 ván Eris](docs/qa/eris/README.md) đúng source đã đo; bản sửa prefix Warp có kiểm riêng, không nhận vơ tỷ lệ thắng cũ.
- [x] **CP10:** API public/private boundary, replay snapshots/rules/catalogue/receipt, v1 compatibility và exact reconstruction; history chỉ metadata gọn. [API](server/campaign-api.md).
- [x] **CP11:** 240 ca khởi tạo (5 màn×16 tập×3 cỡ nhóm), HTTP/WS, file/PG, RLS, concurrent/retry/rollback/crash/restart, ordinary modes, Chromium desktop/hẹp, chơi hết ván thật và mở Eris 5 xanh không fixture.
- [x] **CP11 đo seed:** [1.200/1.200 ván hoàn thành](docs/qa/campaign/README.md), 0 error/interrupted/timeout; đủ 240 ô×5 seed. Human do Medium điều khiển, không suy ra tỷ lệ thắng người thật hoặc tự đổi challenge theo mẫu.
- [x] **CP11 ngoài khoảng:** 18 ngắn, 0 dài; giữ trong mẫu số và kiểm terminal/reward/plot/tiền/whitelist. Khoảng 0,5–2× mẫu NguyenLong 253 lượt được scale theo ghế/đường/lap. Game dài vẫn phải hoạt động; test scheduler cap tạo interrupted, không giả thắng; không thêm production turn cap.

## CP12 — Phát hành và bàn giao

- [x] **CP12.1 — Chốt bản bàn giao.** 55/55 suite phát hành và 29 ván đầy đủ đã qua. Rà CP01–CP11, giữ số liệu lịch sử đúng fingerprint; chạy bộ phát hành sau cleanup. Ghi command, Node, rule/source hash, kết quả thực tế trong [QA phát hành](docs/qa/release/README.md). Không yêu cầu thiết bị hoặc người playtest.
- [x] **CP12.2 — Nội dung chạy thật.** Đủ 20 challenge/80 tập con/240 cấu hình human; năm màn có map/lap đã chốt. Kiểm full solo/co-op, win/loss, restart/rejoin, export và unlock 5 xanh thật; không xem JSON khai báo là nghiệm thu.
- [x] **CP12.3 — Cờ phát hành.** `GG_CAMPAIGN_ENABLED` điều khiển solo/co-op capability của server, client khóa Play/Invite và giải thích khi tắt; WS không tạo run. Restore run đang chơi khi tắt phải interrupted, 0 sao/unlock. Record và bot đã unlock vẫn giữ; `GG_ERIS_ENABLED` là cờ riêng. Kiểm trận thường vẫn hoạt động.
- [x] **CP12.4 — Thứ tự khởi động.** Migration/recovery chạy trong `db.init()` trước listen. V2 sạch tự lên v3, không cần `GG_MIGRATE_LEGACY`. Test migration lỗi không mở HTTP/WS, cùng kiểm PG fresh/legacy/v2/v3/idempotency và room restore.
- [x] **CP12.5 — Vận hành Render.** [DEPLOY.md](DEPLOY.md) có build/start/health, Node major, một writer, giữ secret, backup/restore, cutover, disable/rollback và hậu kiểm riêng. Blueprint để manual deploy. Người dùng tự deploy; không truy cập/chỉnh production trong nghiệm thu workspace.
- [x] **CP12.6 — Tài liệu và vệ sinh repo.** README phản ánh Campaign/Eris đang chạy; giải thích sao, account/reconnect, map/settings và download. Track checklist và spec có giá trị, bỏ journal/output cũ, giữ input người dùng và source/seed cần tái đo. SVG/public game sinh lại từ nguồn; checkout sạch đã build/start và 13 suite test qua; đưa nguồn và hồ sơ này vào commit/push bàn giao.

## Tiếp theo — Người dùng deploy và hậu kiểm production

Các mục này không thuộc xác nhận đã deploy của CP12. Xem từng bước trong
[DEPLOY.md](DEPLOY.md#after-deployment--production-checklist).

- [ ] Backup và thử restore ở DB riêng, ghi số hàng/room/secret hiện hành; dừng writer cũ sau snapshot cuối trước cutover.
- [ ] Deploy commit đã bàn giao lên Render một instance, đúng URL/secret/flags; xác nhận startup PG, `/health`, migration v3 và capabilities.
- [ ] Kiểm tài khoản/map/preset/history cũ; record Campaign qua refresh/restart, solo xanh/co-op vàng, disconnect/rejoin và tải JSON.
- [ ] Kiểm quyền Supabase, Data API isolation, remove legacy flag nếu đã import; giữ backup/archive và mở traffic sau hậu kiểm.
- [ ] **DB03.1 còn lại:** người dùng đã báo áp RLS fix. Chưa đối chiếu trực tiếp production role/ACL/Security Advisor trong workspace; kiểm lại bằng owner và API role khi deploy.
- [ ] **DB03.2–5:** chỉ bật import nếu còn `public.gg_store`; normalized v2 tự lên v3. Đối chiếu số hàng/ID/token/rejoin, giữ archive/backup; có write mới thì lưu lại trước rollback. Không boot backend legacy lên DB đã migrate.

## Backlog riêng — chưa triển khai

- [ ] **BL04 — Cân bằng:** mở lại bằng mẫu rộng đăng ký trước, thống kê income/gift/hazard/death/turn và META all/others/lowest. Không chỉnh bot theo seed đẹp; timeout/lỗi giữ trong mẫu số, tách kết quả theo mode/map.
- [ ] **BL05 — Effect mới:** xét burn/leak upkeep, thorns khi hit, chains/buildlock và reverse/detour. Mỗi đề xuất cần mục đích, nguồn nhận, counterplay, UI và fixture trước khi viết handler.
- [ ] **BL06 — Cây mới:** xét Gatling/Threepeater, Spikeweed, Cherry Bomb, Winter Melon và cây chặn đường khi có nhu cầu. Định nghĩa hook, giá/recharge/counter và ảnh hưởng AI; cây chặn phải kiểm graph một chiều/custom map.
- [ ] **BL07 — Settings:** rà plotReach, shovel max/refund, semantics và giới hạn engine; validate lobby trước khi mở input.
- [ ] **BL08 — Online:** xem nhu cầu preset công khai UI và xác thực email trong đợt riêng; không mở rộng scope phát hành Campaign này.
- [ ] **Campaign tiếp:** người dùng chỉnh map/settings ở JSON; profile đặc biệt mới cần ID/version, whitelist, challenge, solo-five unlock và bộ test như Eris. Chưa tự thêm bot ngoài phạm vi đã duyệt.
