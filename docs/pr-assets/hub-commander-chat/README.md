# 中樞「跟值班總指揮說」對話框截圖（#43）

PNG 以單行 base64 存成 `.png.b64`（connector 推不了 binary）。假資料試畫，含已修改、已讀、空席狀態。

還原（Linux）：

```sh
for f in *.png.b64; do base64 -d "$f" > "${f%.b64}"; done
```

還原（macOS，`base64 -D`）：

```sh
for f in *.png.b64; do base64 -D -i "$f" -o "${f%.b64}"; done
```

檔案：

- `commander-chat-390.png.b64` — 手機 390 淺色
- `commander-chat-390-dark.png.b64` — 手機 390 深色
- `commander-chat-1280.png.b64` — 電腦 1280
