# U01 — Mẫu giao diện gốc

Giữ lại mẫu người dùng dùng làm hướng thiết kế, cùng HTML/CSS, nét vẽ, fixture
và font gốc. Đây là prototype tĩnh lịch sử; giao diện chạy thật ở `public/app.js`
và `public/styles.css` đã có các chỉnh sửa sau đó theo yêu cầu người dùng.

```bash
python3 -m http.server 4173 --bind 127.0.0.1 --directory docs/design/U01
```

Mở http://127.0.0.1:4173 để xem Fork, Placement và Almanac. Font Source Sans 3
và Bricolage Grotesque nằm tại `fonts/`, kèm giấy phép OFL. Bảng màu giấy/ngọc
và bố cục bàn giữa, người chơi trái, thao tác phải là đầu vào thiết kế. Màu ghế
chạy thật đã đổi về Red/Lime/Blue/Yellow theo yêu cầu sau này.

Ảnh chụp và report số đo cũ đã bỏ vì có thể render lại từ mẫu. Fixture engine
được test UI dùng tiếp đã tách vào `scripts/ui-fixtures/b01-input.json`.
