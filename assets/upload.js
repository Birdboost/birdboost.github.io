/* Birdboost uploads: sends a photo or short video to the "community" storage in Supabase.
   Photos are resized on the phone first (max 2000px), so uploads are quick on mobile data.
   Files land in community/incoming/ under a random name; nothing is shown anywhere until Birdboost approves it. */
window.BBUpload = (() => {
  const CFG = window.BB_CONFIG || {};
  const ok = !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && !/PASTE/.test(CFG.SUPABASE_URL));
  const MAX = 25 * 1024 * 1024;
  // Work out the type when the phone doesn't say (some Android pickers leave it empty).
  const EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif",
                mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", m4v: "video/mp4" };
  const typeOf = (f) => f.type || EXT[(String(f.name || "").split(".").pop() || "").toLowerCase()] || "";
  // Decode a photo: createImageBitmap first, then a plain <img> (Safari decodes iPhone HEIC photos this way).
  async function decode(file) {
    try { return await createImageBitmap(file); } catch (e) {}
    const url = URL.createObjectURL(file);
    try {
      const im = new Image(); im.decoding = "async"; im.src = url;
      await im.decode();
      if (!im.naturalWidth) throw new Error("no size");
      return im;
    } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  // Every photo is redrawn and leaves the phone as a fresh JPEG of at most 2000px: quick on mobile data,
  // and it shows in every browser (iPhone HEIC photos don't show on Android or Windows).
  async function shrink(file, type) {
    if (!/^image\//.test(type)) return file;
    const heic = /hei[cf]/.test(type);
    let src;
    try { src = await decode(file); } catch (e) { if (heic) throw new Error("heic"); return file; }
    const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
    const k = Math.min(1, 2000 / Math.max(w, h));
    const c = document.createElement("canvas"); c.width = Math.round(w * k); c.height = Math.round(h * k);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(src, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.86));
    if (!blob) { if (heic) throw new Error("heic"); return file; }
    // Always the fresh copy: it has no hidden details (like the GPS location phones save in photos).
    return new File([blob], "photo.jpg", { type: "image/jpeg" });
  }
  async function send(file, onProgress) {
    if (!ok) throw new Error("not_set_up");
    if (!file) throw new Error("no_file");
    let type = typeOf(file);
    if (!/^(image|video)\//.test(type)) throw new Error("not_media");
    file = await shrink(file, type); type = file.type || type;
    if (file.size > MAX) throw new Error("too_big");
    const ext = (type.split("/")[1] || "bin").replace("quicktime", "mov").replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "");
    const name = "incoming/" + new Date().toISOString().slice(0, 10) + "-" + crypto.randomUUID() + "." + ext;
    await new Promise((res, rej) => {
      const x = new XMLHttpRequest();
      x.open("POST", CFG.SUPABASE_URL + "/storage/v1/object/community/" + name);
      x.setRequestHeader("apikey", CFG.SUPABASE_ANON_KEY);
      x.setRequestHeader("Authorization", "Bearer " + CFG.SUPABASE_ANON_KEY);
      x.setRequestHeader("Content-Type", type);
      x.setRequestHeader("x-upsert", "false");
      if (onProgress) x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      x.timeout = 180000; x.ontimeout = () => rej(new Error("network"));
      x.onload = () => x.status < 300 ? res() : rej(new Error(x.status === 413 || /too large|size/i.test(x.responseText) ? "too_big" : /mime|type/i.test(x.responseText) ? "not_media" : "upload_" + x.status));
      x.onerror = () => rej(new Error("network"));
      x.send(file);
    });
    return CFG.SUPABASE_URL + "/storage/v1/object/public/community/" + name;
  }
  // Plain words for every way an upload can fail.
  const message = (e) => ({ too_big: "That file is over 25 MB. Try a photo, or a video under about 20 seconds.",
    not_media: "That file isn't a photo or video we can use. Try a JPG photo or an MP4 or MOV video.",
    heic: "This browser can't open that iPhone photo. Send it from your iPhone, or choose a JPG instead.",
    network: "The upload didn't finish. Check your connection and try again.", not_set_up: "Uploads aren't switched on yet." }[e && e.message] || "We couldn't upload it just now. Please try again.");
  // Only show photos and videos that live in Birdboost's own community storage.
  const BASE = (CFG.SUPABASE_URL || "").replace(/\/+$/, "") + "/storage/v1/object/public/community/";
  const isOurs = (u) => !!CFG.SUPABASE_URL && typeof u === "string" && u.startsWith(BASE) && /^[A-Za-z0-9._\/-]+$/.test(u.slice(BASE.length));
  return { send, ok, message, isOurs };
})();
