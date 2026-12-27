# Đo thứ tự Baby/Easy/Medium — acceptance-compound

| Nhóm | Đối chứng | Thắng / toàn lô | Mẫu chính | Tỷ lệ mẫu chính | CI 95% | Ngắn / dài / chưa phân xử | Gate |
| --- | --- | ---: | ---: | ---: | --- | ---: | --- |
| race-duel | easy > baby | 165/200 | 162/194 | 83.5% | 78.1%–88.6% | 4 / 2 / 0 | Qua |
| race-duel | medium > easy | 197/200 | 196/199 | 98.5% | 96.5%–100.0% | 1 / 0 / 0 | Qua |
| race-ffa | easy > baby | 108/200 | 88/104 | 84.6% | 77.3%–91.3% | 4 / 92 / 71 | Qua |
| race-ffa | medium > easy | 190/200 | 175/180 | 97.2% | 94.6%–99.4% | 1 / 19 / 4 | Qua |
| team | easy > baby | 184/200 | 180/194 | 92.8% | 88.7%–96.4% | 5 / 1 / 0 | Qua |
| team | medium > easy | 198/200 | 192/192 | 100.0% | 100.0%–100.0% | 8 / 0 / 0 | Qua |
| survival-duel | easy > baby | 184/200 | 184/200 | 92.0% | 88.5%–95.5% | 0 / 0 / 0 | Qua |
| survival-duel | medium > easy | 200/200 | 200/200 | 100.0% | 100.0%–100.0% | 0 / 0 / 0 | Qua |
| survival-ffa | easy > baby | 177/200 | 177/200 | 88.5% | 84.0%–93.0% | 0 / 0 / 0 | Qua |
| survival-ffa | medium > easy | 200/200 | 200/200 | 100.0% | 100.0%–100.0% | 0 / 0 / 0 | Qua |

Race/team dùng khoảng đã chốt; Survival không lọc thời lượng Race. Gate nghiệm thu cần >70%, cận dưới CI >50% và >=100 ván mẫu chính mỗi nhóm. Work chỉ dùng tìm lỗi/tham số, không thay nghiệm thu.
