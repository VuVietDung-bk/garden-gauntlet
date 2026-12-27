# Nhận xét cân bằng CP11

Đợt này giữ nguyên map/lap/challenge và policy đã chốt. Số liệu là **Medium
điều khiển human**, không phải người thật; mỗi nhóm 80 ván trộn đủ 16 bộ
challenge, mỗi bộ năm seed. Không dùng bảng gộp để xếp độ khó của một bộ
challenge cụ thể hoặc kết luận tác động nhân quả của riêng một checkbox.

| Màn | Human thắng solo | Hai human | Ba human |
| --- | ---: | ---: | ---: |
| Baby | 80/80 | 80/80 | 80/80 |
| Easy | 54/80 | 72/80 | 79/80 |
| Medium | 11/80 | 46/80 | 63/80 |
| Hard | 7/80 | 55/80 | 67/80 |
| Eris | 20/80 | 50/80 | 60/80 |

- **Baby hiện là màn nhập môn rất nhẹ** đối với controller Medium, kể cả các
  biến thể challenge trong mẫu này. Đây là quan sát rõ nhất; không tự buff bot
  random hoặc sửa bốn challenge mà người dùng đã chọn.
- **Co-op dễ hơn đáng kể trong mẫu.** Điều này phù hợp luật chỉ cần một human
  thắng và cả đội có thêm lượt/tài nguyên/cây. Không thêm hệ số buff boss theo
  số human. Sao vàng vẫn không thay điều kiện mở bot bằng năm xanh.
- **Medium/Hard solo khó với controller này.** Không diễn giải 11/80 hay 7/80
  thành tỷ lệ người thật. Từng bộ challenge chỉ có năm mẫu; xem các ô trong
  `summary.json` trước khi bàn thay luật hay thay chiến thuật.
- **Không có lỗi hoàn thành:** 1.200 kết thúc, 0 interrupted/timeout/decision-cap.
  Độ dài 44–408 lượt; 1.182 trong cửa sổ và 18 ngắn, không có ván dài vượt
  cửa sổ. Không loại 18 ván ngắn khỏi thống kê.
- **18 ván ngắn đều là boss thắng bằng engine.** Snapshot, resource/plot/
  whitelist và log finish đều được giữ ở `audit.json`. Bảy trường hợp có
  thông báo Warp lên Start ngay trong năm dòng log cuối; các trường hợp khác
  có finish/lap/chiến thắng thật. Đây không phải timeout bị tính thành thắng;
  không suy chỉ từ thời lượng rằng bot gặp lỗi hay RNG quyết định mọi ván.
- **Chơi đủ bốn challenge Eris có thể thắng thật:** bộ lifecycle HTTP/WS đã
  đi hết game và mở Eris solo năm xanh, không đặt sẵn vị trí cuối hay ghi
  thẳng sao. Bằng chứng riêng này chứng minh luồng luật/mở khóa; việc retry
  đến một thắng không được tính thành một phép đo sức mạnh công bằng.

Không có ngưỡng tỷ lệ thắng được đặt trước cho Campaign. CP11 đóng về luật,
tích hợp và phép đo cân bằng trên cấu hình đã chốt; không khẳng định năm
màn đã cân bằng tối ưu cho mọi trình độ. Nếu sau này muốn điều chỉnh, cần
chốt mục tiêu theo từng màn/bộ challenge rồi dùng lô seed mới; giữ đợt này
làm mốc, không chỉnh và đánh giá lại trên chính các seed thắng/thua này.
