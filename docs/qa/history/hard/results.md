# Kết quả lịch sử 1.000 ván Hard trước Campaign

Không phải số đo mới của bản Campaign/Eris. Fingerprint và seed được giữ ở manifest.

Nguồn `0319d8a6b0e1afefbb6691eacb722aee26efe90f2d4b26233cede094a6f3b19b`, 100 nhóm seed mới, 50 Medium/50 Large. RNG gốc; cùng nhóm seed dùng bốn lần đổi ghế hoặc hai lần đổi đội. CI 95% bootstrap 10.000 lần theo nguyên nhóm, phân tầng map. Không phải so trước/sau.

| Mode | Hard thắng toàn lô | Tỷ lệ | CI 95% theo seed | Normal thắng | Timeout | Lỗi |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| Race FFA 1 Hard/3 Normal | 306/400 | 76.5% | 72.3%–80.5% | 80 | 14 | 0 |
| 2 Hard/2 Normal | 190/200 | 95.0% | 92.0%–97.5% | 10 | 0 | 0 |
| Survival FFA 1 Hard/3 Normal | 345/400 | 86.3% | 82.5%–89.8% | 55 | 0 | 0 |

Tỷ lệ toàn lô giữ timeout/lỗi trong mẫu số, không tính chúng là thắng cho bên nào. Survival là loại người, không dùng bộ lọc thời lượng Race.

| Mode đua | Thắng trong khoảng | Tỷ lệ | CI 95% theo seed | Ngắn (Hard thắng) | Dài (Hard thắng) |
| --- | ---: | ---: | --- | ---: | ---: |
| Race FFA 1 Hard/3 Normal | 287/362 | 79.3% | 74.9%–83.3% | 13 (13) | 25 (6) |
| 2 Hard/2 Normal | 172/182 | 94.5% | 91.2%–97.4% | 16 (16) | 2 (2) |

Khoảng theo ván người chơi 253 lượt, 0,5–2 lần sau quy đổi tuyến/checkpoint/ghế/lap; Race/2v2 hai lap. Ngoài khoảng vẫn chạy tới kết quả hoặc 1.200 lượt toàn bàn. Survival cap 600. Tỷ lệ trong khoảng là kết quả có điều kiện theo thời lượng; đọc cùng toàn lô để thấy ảnh hưởng lọc mẫu.

## Race FFA 1 Hard/3 Normal

| Map | Toàn lô | Trong khoảng |
| --- | ---: | ---: |
| medium | 149/200 (74.5%) | 140/191 (73.3%) |
| large | 157/200 (78.5%) | 147/171 (86.0%) |

| Ghế Hard / vị trí đội | Toàn lô | Trong khoảng |
| --- | ---: | ---: |
| 1 | 83/100 (83.0%) | 79/94 (84.0%) |
| 2 | 75/100 (75.0%) | 70/90 (77.8%) |
| 3 | 71/100 (71.0%) | 65/86 (75.6%) |
| 4 | 77/100 (77.0%) | 73/92 (79.3%) |

Số liệu cây/đội hình dùng 362 ván, 362 bot Hard; chia theo bot, có trồng bù. Hỏa lực hình học cao nhất trung bình: tiềm năng 212.39, sẵn sàng 210.72, được Nut che 194.41. Không gồm cây global như Banana hoặc tick Poison; không phải damage chắc chắn gây ra hoặc miễn nhiễm Mine.

## 2 Hard/2 Normal

| Map | Toàn lô | Trong khoảng |
| --- | ---: | ---: |
| medium | 95/100 (95.0%) | 89/94 (94.7%) |
| large | 95/100 (95.0%) | 83/88 (94.3%) |

| Ghế Hard / vị trí đội | Toàn lô | Trong khoảng |
| --- | ---: | ---: |
| Hard ở 1+4 | 94/100 (94.0%) | 87/93 (93.5%) |
| Hard ở 2+3 | 96/100 (96.0%) | 85/89 (95.5%) |

Số liệu cây/đội hình dùng 182 ván, 364 bot Hard; chia theo bot, có trồng bù. Hỏa lực hình học cao nhất trung bình: tiềm năng 170.01, sẵn sàng 167.01, được Nut che 150.21. Không gồm cây global như Banana hoặc tick Poison; không phải damage chắc chắn gây ra hoặc miễn nhiễm Mine.

## Survival FFA 1 Hard/3 Normal

| Map | Toàn lô | Trong khoảng |
| --- | ---: | ---: |
| medium | 167/200 (83.5%) | Không áp dụng |
| large | 178/200 (89.0%) | Không áp dụng |

| Ghế Hard / vị trí đội | Toàn lô | Trong khoảng |
| --- | ---: | ---: |
| 1 | 78/100 (78.0%) | Không áp dụng |
| 2 | 89/100 (89.0%) | Không áp dụng |
| 3 | 87/100 (87.0%) | Không áp dụng |
| 4 | 91/100 (91.0%) | Không áp dụng |

Số liệu cây/đội hình dùng 400 ván, 400 bot Hard; chia theo bot, có trồng bù. Hỏa lực hình học cao nhất trung bình: tiềm năng 160.13, sẵn sàng 151.39, được Nut che 118.58. Không gồm cây global như Banana hoặc tick Poison; không phải damage chắc chắn gây ra hoặc miễn nhiễm Mine.

[Đủ 20 cây Hard/Normal](plant-means.md) · [Toàn bộ số đo](summary.json) · [Manifest seed](manifest.json) · [Phương pháp và lưu trữ](../../README.md).
