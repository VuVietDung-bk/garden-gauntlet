# Eris CP09 — paired snapshot

624ván gốc:100cặp duel,100FFA,100team,12cặp Hard-reference; mỗi cặp so specialist
với Hard bị engine giới hạn cùng5cây, cùng map/seed/seat, RNG engine gốc. Không
đặt gate tỷ lệ thắng hoặc bỏ ván ngoài duration.312ván mỗi policy,0error.

| Nhóm | Specialist thắng | Filtered Hard thắng |
| --- | ---: | ---: |
| Duel /100 | 78 | 82 |
| FFA /100 | 70 | 77 |
| Team /100 | 76 | 82 |
| Hard-reference /12 | 4 | 3 |

Đây không phải chứng minh specialist mạnh hơn baseline. Nó cho thấy whitelist,
kinh tế, trap/guard, item và giới hạn chính sách ở nguồn đã đo.750Chomper,
không có coverage0;567có2ô vật lý,557có2ô hữu ích;722được che ở lần End đầu.
24cash-state trong14ván được kiểm để giải thích giữ tiền, không gọi mọi khoản
sun cao là lỗi hoặc bỏ qua phân tích legal action.

[Manifest](manifest.json), `source.json.gz`, [summary](summary.json),
[analysis](analysis.json), [telemetry verification](telemetry-verification.json)
giữ lịch đăng ký và kết quả. Raw row/telemetry/screenshot đã dọn; có thể tái tạo
bằng [helper](../README.md#tái-tạo-raw-đã-dọn-từ-seedsource-cũ).

**Sửa sau phép đo:** prefix Warp thắng ngay được ưu tiên trước build/cure.
[Post-measurement](post-measurement.json) phân biệt hai hash;19ca deterministic
và48cấu hình Campaign cùngseed kiểm sửa lỗi, không tăng mẫu độc lập hoặc gán
win-rate624ván cho policy đã sửa. Các regression này còn trong `server/test/`.
Bản phát hành hiện hành được kiểm riêng tại [CP12](../release/README.md).
