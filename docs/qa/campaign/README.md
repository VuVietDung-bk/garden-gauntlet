# Campaign CP11 — 1.200 ván

Đủ năm màn×16 mask×3 cỡ nhóm×5 seed ngẫu nhiên đăng ký trước. Human controller
Medium; boss/policy và settings thật. **1.200 kết thúc, 0 error/interrupted/
timeout**; 1.182 trong khoảng duration, 18 ngắn, 0 dài. Giữ mọi outcome trong
mẫu số. Lượt toàn bàn44–408; mean decision2,91ms, max336,73ms trên máy thử.

| Màn | Solo human thắng /80 | 2 human thắng /80 | 3 human thắng /80 |
| --- | ---: | ---: | ---: |
| Baby | 80 | 80 | 80 |
| Easy | 54 | 72 | 79 |
| Medium | 11 | 46 | 63 |
| Hard | 7 | 55 | 67 |
| Eris | 20 | 50 | 60 |

[Summary](summary.json) giữ240ô, [manifest](manifest.json) giữseed/limits/identity,
`source.json.gz` giữ nguồn. [Audit](audit.json) ghi kết quả kiểm mọi row/outlier
trước cleanup; [balance notes](balance-notes.md) ghi giới hạn. Chỉ5seed/ô,
không gán tỷ lệ thắng cho người thật hay đổi challenge theo lô này.

Raw rows, snapshot outlier và report/render trung gian đã bỏ vì tái tạo được;
[cách dựng lại](../README.md#tái-tạo-raw-đã-dọn-từ-seedsource-cũ). Cờ phát hành
CP12 làm đổi byte loader, không sửa policy/gameplay của lô; vẫn dùng frozen
source khi muốn tái hiện chính xác thay vì sửa identity trong report cũ.
