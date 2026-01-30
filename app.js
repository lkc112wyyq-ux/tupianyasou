/*
  交互与压缩逻辑说明（给初学者看的）：

  1) 用户选择一张图片（File 对象）
  2) 我们把它显示在“原图预览”中（用 URL.createObjectURL）
  3) 当用户点击“开始压缩”：
     - 用 ImageBitmap/HTMLImageElement 读入图片
     - 按“缩放比例”计算新宽高
     - 用 Canvas 把图片画到新尺寸
     - 用 canvas.toBlob 导出压缩后的图片 Blob（JPEG/WebP 可调质量）
  4) 把压缩后的 Blob 显示在“压缩后预览”，并提供下载链接

  注意：
  - PNG 的“质量”参数在浏览器里通常不生效（PNG 是无损格式）
  - 即使输出 PNG，缩放也会让体积变小（因为像素变少了）
*/

(() => {
  /** @type {HTMLInputElement} */
  const fileInput = document.getElementById("fileInput");
  const dropZone = document.getElementById("dropZone");
  const resetBtn = document.getElementById("resetBtn");
  const compressBtn = document.getElementById("compressBtn");
  const downloadBtn = document.getElementById("downloadBtn");

  const scaleRange = document.getElementById("scaleRange");
  const scaleOut = document.getElementById("scaleOut");

  const formatSelect = document.getElementById("formatSelect");
  const qualityGroup = document.getElementById("qualityGroup");
  const qualityRange = document.getElementById("qualityRange");
  const qualityOut = document.getElementById("qualityOut");

  const beforeImg = document.getElementById("beforeImg");
  const afterImg = document.getElementById("afterImg");
  const beforeEmpty = document.getElementById("beforeEmpty");
  const afterEmpty = document.getElementById("afterEmpty");

  const beforeSize = document.getElementById("beforeSize");
  const afterSize = document.getElementById("afterSize");
  const savedPct = document.getElementById("savedPct");
  const statusText = document.getElementById("statusText");
  const beforeMeta = document.getElementById("beforeMeta");
  const afterMeta = document.getElementById("afterMeta");

  const fitBtn = document.getElementById("fitBtn");
  const actualBtn = document.getElementById("actualBtn");
  const previewStages = Array.from(document.querySelectorAll(".preview__stage"));

  /** @type {File | null} */
  let originalFile = null;

  /** @type {string | null} */
  let originalObjectUrl = null;

  /** @type {Blob | null} */
  let compressedBlob = null;

  /** @type {string | null} */
  let compressedObjectUrl = null;

  function setStatus(text) {
    statusText.textContent = text;
  }

  function setButtonsEnabled(hasFile) {
    compressBtn.disabled = !hasFile;
    resetBtn.disabled = !hasFile;
  }

  function setDownloadEnabled(enabled) {
    downloadBtn.setAttribute("aria-disabled", enabled ? "false" : "true");
    downloadBtn.style.pointerEvents = enabled ? "auto" : "none";
    if (!enabled) {
      downloadBtn.removeAttribute("href");
      downloadBtn.removeAttribute("download");
    }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let value = bytes;
    let i = 0;
    while (value >= 1024 && i < units.length - 1) {
      value /= 1024;
      i += 1;
    }
    return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function getFileExtFromMime(mime) {
    if (mime === "image/jpeg") return "jpg";
    if (mime === "image/png") return "png";
    if (mime === "image/webp") return "webp";
    if (mime === "image/gif") return "gif";
    return "img";
  }

  function getBaseName(filename) {
    // 去掉最后一个扩展名：photo.test.png -> photo.test
    const idx = filename.lastIndexOf(".");
    if (idx <= 0) return filename;
    return filename.slice(0, idx);
  }

  function updateQualityUiByFormat(targetMime) {
    // JPEG / WebP 才启用质量；PNG 不启用
    const enable = targetMime === "image/jpeg" || targetMime === "image/webp";
    qualityGroup.style.opacity = enable ? "1" : "0.55";
    qualityRange.disabled = !enable;
  }

  function computeSaved(before, after) {
    if (!before || !after || after > before) return "—";
    const pct = ((before - after) / before) * 100;
    return `${pct.toFixed(1)}%`;
  }

  function revokeUrlSafely(url) {
    try {
      if (url) URL.revokeObjectURL(url);
    } catch {
      // 忽略：释放失败不影响功能
    }
  }

  function showOriginalPreview(file) {
    revokeUrlSafely(originalObjectUrl);
    originalObjectUrl = URL.createObjectURL(file);
    beforeImg.src = originalObjectUrl;
    beforeImg.style.opacity = "1";
    beforeEmpty.style.display = "none";

    beforeSize.textContent = formatBytes(file.size);
    beforeMeta.textContent = `${formatBytes(file.size)} · ${file.type || "未知格式"}`;
  }

  function clearCompressedPreview() {
    compressedBlob = null;
    revokeUrlSafely(compressedObjectUrl);
    compressedObjectUrl = null;

    afterImg.removeAttribute("src");
    afterImg.style.opacity = "0";
    afterEmpty.style.display = "grid";

    afterSize.textContent = "-";
    afterMeta.textContent = "-";
    savedPct.textContent = "-";
    setDownloadEnabled(false);
  }

  function resetAll() {
    originalFile = null;
    revokeUrlSafely(originalObjectUrl);
    originalObjectUrl = null;

    beforeImg.removeAttribute("src");
    beforeImg.style.opacity = "0";
    beforeEmpty.style.display = "grid";
    beforeSize.textContent = "-";
    beforeMeta.textContent = "-";

    clearCompressedPreview();
    setButtonsEnabled(false);
    setStatus("提示：上传后点击“开始压缩”，压缩后的结果会出现在右侧预览区。");
    fileInput.value = "";
  }

  function setPreviewMode(mode) {
    previewStages.forEach((stage) => stage.setAttribute("data-mode", mode));
    if (mode === "fit") {
      fitBtn.classList.add("seg__btn--active");
      actualBtn.classList.remove("seg__btn--active");
    } else {
      actualBtn.classList.add("seg__btn--active");
      fitBtn.classList.remove("seg__btn--active");
    }
  }

  async function loadImageForCanvas(file) {
    // 优先用 createImageBitmap（速度快、解码更稳定），不支持时退回到 <img>
    if ("createImageBitmap" in window) {
      try {
        const bitmap = await createImageBitmap(file);
        return { kind: "bitmap", bitmap };
      } catch {
        // 退回到 img
      }
    }

    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.decoding = "async";
      img.src = url;
      await new Promise((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("图片加载失败"));
      });
      return { kind: "img", img };
    } finally {
      revokeUrlSafely(url);
    }
  }

  async function compressCurrentImage() {
    if (!originalFile) return;

    setStatus("正在压缩…（在本地完成）");
    compressBtn.disabled = true;

    // 读取参数
    const scalePct = Number(scaleRange.value) / 100;
    const quality = Number(qualityRange.value) / 100;
    const selected = formatSelect.value;
    const targetMime = selected === "keep" ? (originalFile.type || "image/png") : selected;

    updateQualityUiByFormat(targetMime);
    clearCompressedPreview();

    try {
      const loaded = await loadImageForCanvas(originalFile);
      const width = loaded.kind === "bitmap" ? loaded.bitmap.width : loaded.img.naturalWidth;
      const height = loaded.kind === "bitmap" ? loaded.bitmap.height : loaded.img.naturalHeight;

      // 防止极端值：至少 1 像素
      const newW = Math.max(1, Math.round(width * scalePct));
      const newH = Math.max(1, Math.round(height * scalePct));

      // 创建 Canvas 并绘制
      const canvas = document.createElement("canvas");
      canvas.width = newW;
      canvas.height = newH;

      const ctx = canvas.getContext("2d", { alpha: true });
      if (!ctx) throw new Error("Canvas 不可用（浏览器不支持）");

      // 平滑缩放，减少锯齿
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      if (loaded.kind === "bitmap") {
        ctx.drawImage(loaded.bitmap, 0, 0, newW, newH);
        // 释放 bitmap 资源
        loaded.bitmap.close?.();
      } else {
        ctx.drawImage(loaded.img, 0, 0, newW, newH);
      }

      // 导出 Blob（PNG 忽略质量；JPEG/WebP 可用 quality）
      const blob = await new Promise((resolve, reject) => {
        const cb = (b) => (b ? resolve(b) : reject(new Error("导出失败：浏览器返回空结果")));
        if (targetMime === "image/jpeg" || targetMime === "image/webp") {
          canvas.toBlob(cb, targetMime, quality);
        } else {
          canvas.toBlob(cb, targetMime);
        }
      });

      compressedBlob = blob;
      revokeUrlSafely(compressedObjectUrl);
      compressedObjectUrl = URL.createObjectURL(blob);

      afterImg.src = compressedObjectUrl;
      afterImg.style.opacity = "1";
      afterEmpty.style.display = "none";

      afterSize.textContent = formatBytes(blob.size);
      savedPct.textContent = computeSaved(originalFile.size, blob.size);
      afterMeta.textContent = `${formatBytes(blob.size)} · ${targetMime} · ${newW}×${newH}`;

      // 配置下载
      const ext = getFileExtFromMime(targetMime);
      const base = getBaseName(originalFile.name || "image");
      const dlName = `${base}-compressed-${Math.round(scalePct * 100)}pct.${ext}`;

      downloadBtn.href = compressedObjectUrl;
      downloadBtn.download = dlName;
      setDownloadEnabled(true);

      setStatus("完成：你可以预览效果并下载压缩后的图片。");
    } catch (err) {
      console.error(err);
      setStatus(`压缩失败：${err?.message || "未知错误"}（可尝试换一张图或更换输出格式）`);
      clearCompressedPreview();
    } finally {
      compressBtn.disabled = !originalFile;
    }
  }

  function acceptFile(file) {
    if (!file) return;
    if (!file.type || !file.type.startsWith("image/")) {
      setStatus("这不是图片文件，请选择 PNG/JPG/WebP 等图片。");
      return;
    }

    originalFile = file;
    showOriginalPreview(file);
    clearCompressedPreview();
    setButtonsEnabled(true);

    // 默认按“保持原格式”决定是否显示质量
    const targetMime = formatSelect.value === "keep" ? (file.type || "image/png") : formatSelect.value;
    updateQualityUiByFormat(targetMime);

    setStatus("已上传：现在可以调整参数并点击“开始压缩”。");
  }

  // ===== 事件绑定：控件数值显示 =====
  function syncScale() {
    scaleOut.value = `${scaleRange.value}%`;
  }
  function syncQuality() {
    qualityOut.value = `${qualityRange.value}`;
  }

  scaleRange.addEventListener("input", () => {
    syncScale();
  });
  qualityRange.addEventListener("input", () => {
    syncQuality();
  });
  formatSelect.addEventListener("change", () => {
    const targetMime =
      formatSelect.value === "keep"
        ? (originalFile?.type || "image/png")
        : formatSelect.value;
    updateQualityUiByFormat(targetMime);
    if (originalFile) {
      // 更改格式后，提示用户重新压缩
      setStatus("格式已更改：请点击“开始压缩”生成新的结果。");
      clearCompressedPreview();
    }
  });

  // ===== 上传与拖拽 =====
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    acceptFile(file);
  });

  // 让整个上传区域也能触发选择（提升易用性）
  dropZone.addEventListener("click", () => {
    fileInput.click();
  });
  dropZone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput.click();
    }
  });

  // 拖拽体验：进入/悬停/离开时改变样式
  ["dragenter", "dragover"].forEach((evt) => {
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.add("uploader--drag");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.remove("uploader--drag");
    });
  });
  dropZone.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files && e.dataTransfer.files[0];
    acceptFile(file);
  });

  // ===== 按钮 =====
  compressBtn.addEventListener("click", () => {
    compressCurrentImage();
  });
  resetBtn.addEventListener("click", () => {
    resetAll();
  });

  // 下载按钮：如果不可用，阻止默认行为（避免跳到 #）
  downloadBtn.addEventListener("click", (e) => {
    if (downloadBtn.getAttribute("aria-disabled") === "true") {
      e.preventDefault();
    }
  });

  // ===== 预览模式切换 =====
  fitBtn.addEventListener("click", () => setPreviewMode("fit"));
  actualBtn.addEventListener("click", () => setPreviewMode("actual"));

  // 初始化默认值显示
  syncScale();
  syncQuality();
  updateQualityUiByFormat(formatSelect.value === "keep" ? "image/png" : formatSelect.value);
  setPreviewMode("fit");
  setButtonsEnabled(false);
  setDownloadEnabled(false);

  // 页面卸载前，释放 objectURL，避免内存泄漏
  window.addEventListener("beforeunload", () => {
    revokeUrlSafely(originalObjectUrl);
    revokeUrlSafely(compressedObjectUrl);
  });
})();

