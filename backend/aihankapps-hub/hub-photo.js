/* global document, window */
// Shared "add photos" picker for the hub page (board #243, Hank #193).
// One component for commander chat, task creation and task notes: a >=56px
// button, album/camera on phones (accept image/*, no forced capture),
// file pick / drag-drop / paste on desktop, multiple previews with remove,
// and client-side JPEG conversion + downscale before upload. HEIC is
// decoded when the browser can; when it cannot, the item stays visible
// with a clear reason and an alternative instead of failing silently.
// Preview uses data: URLs because the hub CSP is img-src 'self' data: https:
// (blob: previews are blocked there, Hank #151/#152).
(function () {
  'use strict';
  const node = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  };
  const isHeic = file => /image\/hei[cf]/i.test(file.type || '') || /\.hei[cf]$/i.test(file.name || '');
  const isImage = file => /^image\//i.test(file.type || '') || isHeic(file);

  async function decode(file) {
    if (window.createImageBitmap) {
      try { return await window.createImageBitmap(file); } catch (_) { /* fall through */ }
    }
    const url = await new Promise((resolve, reject) => {
      const reader = new window.FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('read failed'));
      reader.readAsDataURL(file);
    });
    const img = new window.Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('decode failed'));
      img.src = url;
    });
    return img;
  }

  async function toJpeg(file, maxBytes) {
    const bitmap = await decode(file);
    const width = bitmap.width || bitmap.naturalWidth;
    const height = bitmap.height || bitmap.naturalHeight;
    if (!width || !height) throw new Error('decode failed');
    let scale = Math.min(1, 2048 / Math.max(width, height));
    for (let attempt = 0; attempt < 8; attempt++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const quality = Math.max(0.45, 0.88 - attempt * 0.08);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= maxBytes) return blob;
      scale *= 0.75;
    }
    throw new Error('too large after conversion');
  }

  function create(options) {
    const opts = options || {};
    const maxBytes = opts.maxBytes || 2 * 1024 * 1024;
    const maxCount = opts.maxCount || 10;
    const items = [];
    const root = node('div', 'hub-photo');
    const button = node('button', 'btn hub-photo-button', '加照片');
    button.type = 'button';
    button.setAttribute('aria-label', '加照片：選相簿、拍照或選檔案，可一次多張');
    const hint = node('span', 'hub-photo-hint', '手機選相簿／拍照，桌機可選檔、拖放或貼上');
    const input = node('input', 'hub-photo-input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.setAttribute('aria-label', '選擇照片檔案');
    const list = node('ul', 'hub-photo-list');
    const status = node('p', 'hub-photo-status');
    status.setAttribute('role', 'alert');
    const row = node('div', 'hub-photo-row');
    row.append(button, hint, input);
    root.append(row, list, status);

    function paint() {
      list.replaceChildren(...items.map(item => {
        const li = node('li', 'hub-photo-item' + (item.state === 'error' ? ' is-error' : ''));
        if (item.preview) {
          const img = node('img', 'hub-photo-thumb');
          img.src = item.preview;
          img.alt = '待上傳照片預覽：' + item.name;
          li.append(img);
        }
        const meta = node('span', 'hub-photo-meta',
          item.name + '・' + (item.state === 'processing' ? '處理中…'
            : item.state === 'error' ? item.error
            : '已準備（' + Math.max(1, Math.round(item.blob.size / 1024)) + ' KB）'));
        const remove = node('button', 'btn hub-photo-remove', '移除');
        remove.type = 'button';
        remove.setAttribute('aria-label', '移除照片 ' + item.name);
        remove.addEventListener('click', () => {
          const at = items.indexOf(item);
          if (at >= 0) items.splice(at, 1);
          status.textContent = '';
          paint();
        });
        li.append(meta, remove);
        return li;
      }));
      list.hidden = !items.length;
    }

    async function addFiles(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return; // cancelled picker: keep draft and chosen photos
      for (const file of files) {
        if (items.filter(item => item.state !== 'error').length >= maxCount) {
          status.textContent = '一次最多 ' + maxCount + ' 張，多的沒有加入';
          break;
        }
        const item = { name: file.name || '照片', state: 'processing', blob: null, preview: '', error: '' };
        items.push(item);
        paint();
        if (!isImage(file)) {
          item.state = 'error';
          item.error = '不是圖片，沒有加入上傳';
          paint();
          continue;
        }
        try {
          item.blob = await toJpeg(file, maxBytes);
          item.name = (item.name.replace(/\.[^.]+$/, '') || 'photo') + '.jpg';
          item.state = 'ready';
          const reader = new window.FileReader();
          reader.onload = () => { item.preview = reader.result; paint(); };
          reader.readAsDataURL(item.blob);
        } catch (_) {
          item.state = 'error';
          item.error = isHeic(file)
            ? '這張 HEIC 在這個瀏覽器解不開：請在相簿分享時選「最相容」轉成 JPEG 再選一次，或改用 Safari／Chrome 開這頁'
            : '這張照片處理失敗：可能檔案損壞或太大，請換一張或先縮小再選';
        }
        paint();
      }
    }

    button.addEventListener('click', () => input.click());
    input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
    root.addEventListener('dragover', event => { event.preventDefault(); root.classList.add('is-dragover'); });
    root.addEventListener('dragleave', () => root.classList.remove('is-dragover'));
    root.addEventListener('drop', event => {
      event.preventDefault();
      root.classList.remove('is-dragover');
      addFiles(event.dataTransfer && event.dataTransfer.files);
    });

    return {
      el: root,
      addFiles,
      bindPaste(target) {
        target.addEventListener('paste', event => {
          const files = Array.from((event.clipboardData && event.clipboardData.files) || []);
          if (!files.length) return;
          event.preventDefault();
          addFiles(files);
        });
        target.addEventListener('dragover', event => event.preventDefault());
        target.addEventListener('drop', event => {
          const files = event.dataTransfer && event.dataTransfer.files;
          if (!files || !files.length) return;
          event.preventDefault();
          addFiles(files);
        });
      },
      ready() { return items.filter(item => item.state === 'ready'); },
      processing() { return items.some(item => item.state === 'processing'); },
      failed() { return items.filter(item => item.state === 'error'); },
      consume(count) {
        let left = count;
        for (let i = 0; i < items.length && left > 0;) {
          if (items[i].state === 'ready') { items.splice(i, 1); left--; } else i++;
        }
        paint();
      },
      clear() { items.length = 0; status.textContent = ''; paint(); },
    };
  }

  window.HubPhoto = { create };
})();
