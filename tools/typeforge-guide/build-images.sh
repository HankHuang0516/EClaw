#!/bin/bash
# 雙城烽火攻略資料庫的圖：從遊戲原圖做出網頁用的小圖（需要 cwebp 和 ffmpeg）。
# 用法：bash build-images.sh <原圖 assets 資料夾> <輸出的 assets 資料夾>
#   道具：畫面上最大 190px，做 2 倍（384px）的 webp。
#   兵種：原圖是 6×4 格的動作表，頁面只會顯示左上第一格（256×256），只留那一格。
#   英雄：卡片用動圖的第一格（256×256，跟動圖同樣大小），動圖本身不動。
#   總覽的戰場圖：維持 1080px 寬，只換成 webp。
#   圖示：側欄 47px 和瀏覽器分頁用，192px。
set -euo pipefail
src="$1"; out="$2"
mkdir -p "${out}/items" "${out}/units" "${out}/heroes"
for f in "${src}"/items/*.png; do
  name=$(basename "${f}" .png)
  # 小寫檔名是沒有任何頁面用到的舊圖；只有「疾弦蠟」的原圖是小寫
  [ "${name}" = "quickstring" ] && name=Quickstring
  case "${name}" in [A-Z]*) cwebp -quiet -q 82 -resize 384 384 "${f}" -o "${out}/items/${name}.webp" ;; esac
done
for f in "${src}"/units/*.png; do
  cwebp -quiet -q 88 -crop 0 0 256 256 "${f}" -o "${out}/units/$(basename "${f}" .png).webp"
done
for f in "${src}"/heroes/*.gif; do
  still="${out}/heroes/$(basename "${f}" .gif).webp"
  ffmpeg -v error -y -i "${f}" -frames:v 1 -f image2pipe -c:v png - | cwebp -quiet -q 90 -o "${still}" -- -
done
cwebp -quiet -q 80 "${src}/battle-gameplay.png" -o "${out}/battle-gameplay.webp"
ffmpeg -v error -y -i "${src}/app-icon.png" -vf scale=192:192:flags=lanczos "${out}/app-icon-192.png"
