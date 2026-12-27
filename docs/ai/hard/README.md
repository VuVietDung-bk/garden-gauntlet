# Hard — chiến thuật và cách tiếp tục nghiên cứu

Nguồn hiện hành là `shared/ai-hard.js`, dispatcher ở `shared/ai.js`. Medium giữ
policy Hard cũ; Eris là profile riêng trong `shared/ai-eris.js`. Không dùng tỷ lệ
thắng của một fingerprint để tuyên bố kết quả cho policy khác.

## Những điều đã học từ ván NguyenLong

Ván tham chiếu Twin Groves, 4 ghế, 2 lap kết thúc lượt toàn bàn **253**. Đã phát
lại 2.008 chuyển trạng thái. Dữ liệu người chơi gốc vẫn nằm trong thư mục private
`server/.data/study/`; không upload lên Git. Metadata gọn ở
[nguyenlong-plans.json](nguyenlong-plans.json); trusted source bundle tương ứng
được giữ để đọc ván cũ khi engine thay đổi.

- Xây kinh tế trước. Sunflower rải, Twin mới gom cụm có Nut; tránh chiếm ô chiến lược đáng dành cho đội hình. Đích khoảng +400 sun/lượt, mất farm có thể bù nhưng vẫn ưu tiên combat khi đã vào late game.
- Đánh giá permanent threat bằng graph/map: trước checkpoint chưa chiếm, gần đích, trước dãy Hazard/Mixed. Setup Bamboo/control, Repeater+Torchwood và Tall-nut; Wall chỉ đỡ một cây, Tall bảo vệ cụm trước Mine.
- Immediate threat cần cơ hội cụ thể có hiệu quả lâu dài, không spam theo vị trí runner. Ví dụ Chard lượt149 đẩy Hard về vùng Goo/Bramble/Magnet ở lượt150; không suy rằng mọi cây đặt gần runner đều đáng tiền.
- Giữ Aegis cho bứt tốc gần checkpoint cuối/đích. Chọn Medium làm mục tiêu vì đã có shop/Warp; không chỉ vì vị trí/HP. Cụm ba Repeater+Torchwood cuối ván và hai Banana là dự phòng bị Medium Warp, theo xác nhận người chơi.
- Shop là fallback khi không còn đặt cây tốt hoặc tích ít đồ hữu ích; không để hàng nghìn sun mà pass vô cớ. Rocket/Mine cần nhịp đánh vào Nut recharge và vị trí chiến lược; có thể chèn Puff/Sunflower/Pea hy sinh để cản đặt Nut.
- Pea bị cấm ngoài chèn Mine. Cây chiến đấu/hỗ trợ giá gốc từ175 cần Nut, chỉ cho gate20% đặt trần; Banana luôn cần vùng bảo vệ. Không hiểu gate20% là đúng20% số cây đã xây sẽ trần.
- Snow/Goo/Witch cùng loài cách mục tiêu tối thiểu6 ô, Bramble4. Snow/Bramble chỉ đáng đầu tư từ khi đối thủ hoàn thành lap đầu nếu >=2lap, hoặc đi3/5 đường nếu1lap. Bamboo/Witch có vai trò khác trong giai đoạn sớm.

Đây là các nguyên tắc/policy đã triển khai, không bảo đảm bot chơi như người
hoặc mọi quyết định đều tối ưu. Xem [đợt Hard 1.000 ván lịch sử](../../qa/history/hard/results.md)
và [cách đọc bằng chứng](../../qa/README.md). Không dùng custom map chật để chốt
sức mạnh; vẫn kiểm luật và khả năng tiếp tục ở trạng thái bất thường.

## Công cụ còn dùng được

- `scripts/ai-hard/study.js`, `study-plans.js`, `study-placement.js`: thu thập có chủ đích và phát lại từng nước, kinh tế, vị trí/counterfactual. Raw replay người dùng là đầu vào riêng, không fixture công khai.
- `replay-rules.js`: đóng băng/kiểm trusted source theo hash; không chạy mã từ replay người dùng.
- `evaluation-protocol.js`: scale cửa sổ0,5–2× mẫu253 theo ghế/lap/đường. RNG engine gốc là chuẩn cho seed study. Chance controller tách namespace chỉ phục vụ thử phản chứng/đối chứng riêng và phải ghi rõ khi dùng.
- `benchmark.js`/`scripts/ai-baseline/`: harness paired và thống kê; báo đúng matchup. Race FFA nghiệm thu dùng1Hard/3Normal, không nhầm với2Hard/2Normal trong benchmark lịch sử khác.
- `scripts/campaign/measure-eris.js`, `measure-acceptance.js`: runner ngẫu nhiên có manifest đăng ký trước và giữ mọi kết quả. Không sửa policy trong khi đang chạy lô đóng băng.

Các script một lần phụ thuộc report/source SHA cũ đã được bỏ. Báo cáo chi tiết,
ảnh và raw row tái tạo được cũng đã bỏ; seed/nguồn/tổng hợp có giá trị nằm ở
`docs/qa/`. Chạy lô mới vào thư mục evidence mới thay vì ghi đè hồ sơ lịch sử.
