(() => {
  const DEFAULT_TAILSCALE = "https://gokmen-lenovo.tail4d1e04.ts.net:8765";
  const isLocalHttp = location.protocol === "http:" && (location.hostname === "127.0.0.1" || location.hostname === "localhost" || /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname));

  const state = {
    apiBase: isLocalHttp ? "" : (localStorage.getItem("yansit_api_base") || DEFAULT_TAILSCALE).replace(/\/+$/, ""),
    pin: localStorage.getItem("yansit_pin") || "",
    info: null,
    videos: [],
    currentMedia: null, // { title, url, lan_url, stream_type }
    roomCode: localStorage.getItem("yansit_room_code") || "",
    roomPoll: null,
    tvStatus: null,
    hls: null,
    resolvedCandidates: [],
    resolvedTitle: "",
    pendingSharedUrl: "",
  };

  const $ = (id) => document.getElementById(id);
  const player = $("player");
  let toastTimer = null;

  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function fmtBytes(n) {
    if (!n) return "0 B";
    const u = ["B", "KB", "MB", "GB"];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i >= 2 ? 1 : 0) + " " + u[i];
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
  }

  function apiUrl(path) {
    return (state.apiBase || "") + path;
  }

  async function apiFetch(path, opts = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    if (state.pin) headers["X-Cast-Pin"] = state.pin;
    const res = await fetch(apiUrl(path), Object.assign({}, opts, { headers }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.hata || ("HTTP " + res.status));
    return data;
  }

  function setConnUI(ok, text) {
    const pill = $("connPill");
    pill.classList.remove("ok", "err");
    pill.classList.add(ok ? "ok" : "err");
    $("connText").textContent = text;
  }

  async function checkConnection() {
    setConnUI(false, "Bağlanıyor...");
    try {
      const info = await apiFetch("/api/cast/info");
      state.info = info;
      setConnUI(true, isLocalHttp ? "Yerel Wi-Fi • Bağlı" : ("Bağlı • " + (info.lan_ip || "PC")));
      $("settingsInfo").textContent = info.lan_airplay_url
        ? `Yerel AirPlay: ${info.lan_airplay_url} | TV Ekranı: ${info.lan_tv_url}`
        : "Köprü bağlantısı aktif.";

      if (!isLocalHttp && info.lan_airplay_url) {
        $("lanAirplayLink").href = info.lan_airplay_url + (state.roomCode ? "?room=" + encodeURIComponent(state.roomCode) : "");
        $("lanBanner").classList.remove("hidden");
      } else {
        $("lanBanner").classList.add("hidden");
      }

      if (info.lan_tv_url) {
        $("tvUrlDisplay").textContent = info.lan_tv_url + "  (veya bu sitenin /tv.html sayfası)";
        $("openTvPageBtn").href = tvModeHref();
      }
      await loadVideos();
    } catch (e) {
      state.info = null;
      setConnUI(false, "PC Bağlı Değil");
      $("videoList").innerHTML = '<p class="hint">İndirici köprüsüne ulaşılamadı. Bilgisayarın ve Tailscale/Wi-Fi bağlantısının açık olduğundan emin ol. Direkt sekmesinden PC olmadan da video oynatabilirsin.</p>';
    }
  }

  function tvModeHref() {
    return isLocalHttp ? "/tv" : "./tv.html";
  }

  function setupTvModeLinks() {
    const href = tvModeHref();
    ["tvModeBtn", "openTvPageBtn"].forEach((id) => { const el = $(id); if (el) el.href = href; });
  }

  async function loadVideos() {
    if (!state.info) return;
    try {
      const data = await apiFetch("/api/cast/videos");
      state.videos = data.videos || [];
      renderVideos();
    } catch (e) {
      $("videoList").innerHTML = `<p class="hint">Videolar alınamadı: ${e.message}</p>`;
    }
  }

  function renderVideos() {
    const q = ($("videoSearch").value || "").trim().toLowerCase();
    const list = state.videos.filter((v) => !q || v.title.toLowerCase().includes(q) || v.folder.toLowerCase().includes(q));
    const wrap = $("videoList");
    if (!list.length) {
      wrap.innerHTML = '<p class="hint">Henüz tamamlanmış video bulunamadı.</p>';
      return;
    }
    wrap.innerHTML = "";
    for (const v of list) {
      const el = document.createElement("div");
      el.className = "video-item";
      const playUrl = apiUrl(v.stream_path);
      const lanUrl = v.lan_stream_url || playUrl;
      const media = { title: v.title, url: playUrl, lan_url: lanUrl, stream_type: v.ext === ".m3u8" ? "hls" : "mp4", resumeKey: "file:" + v.id };

      el.innerHTML = `
        <div class="v-title"></div>
        <div class="v-meta">
          <span class="badge"></span>
          <span>${fmtBytes(v.size_bytes)}</span>
          <span>${v.ext.replace(".", "").toUpperCase()}</span>
          ${resumeBadgeHtml(media.resumeKey)}
        </div>
        <div class="btn-row">
          <button class="btn-primary btn-sm" data-act="play" type="button">Oynat / AirPlay</button>
          <button class="btn-tv btn-sm" data-act="tv" type="button">TV'ye Gönder</button>
        </div>
      `;
      el.querySelector(".v-title").textContent = v.title;
      el.querySelector(".badge").textContent = v.folder;
      el.querySelector('[data-act="play"]').addEventListener("click", () => loadInPlayer(media, true));
      el.querySelector('[data-act="tv"]').addEventListener("click", () => sendMediaToTv(media));
      wrap.appendChild(el);
    }
  }

  // ===== KALDIĞIN YERDEN DEVAM =====
  const RESUME_STORE = "yansit_resume_v1";
  let resumeLastSave = 0;
  let pendingResume = null; // { key, time, applied, fallbackUsed }

  function readResumeStore() {
    try { return JSON.parse(localStorage.getItem(RESUME_STORE) || "{}") || {}; } catch { return {}; }
  }
  function writeResumeStore(obj) {
    try { localStorage.setItem(RESUME_STORE, JSON.stringify(obj)); } catch {}
  }
  function getResume(key) {
    if (!key) return null;
    const e = readResumeStore()[key];
    return e && Number(e.currentTime) > 5 ? e : null;
  }
  function clearResume(key) {
    if (!key) return;
    const st = readResumeStore();
    if (st[key]) { delete st[key]; writeResumeStore(st); }
  }
  function resumeBadgeHtml(key) {
    const e = getResume(key);
    return e ? `<span class="resume-badge">Kaldığın yer: ${fmtTime(e.currentTime)}</span>` : "";
  }
  function saveResume(force) {
    const m = state.currentMedia;
    if (!m || !m.resumeKey || !pendingResume || pendingResume.key !== m.resumeKey) return;
    if (!pendingResume.applied) return;
    const t = player.currentTime || 0;
    const d = Number.isFinite(player.duration) ? player.duration : 0;
    if (player.ended || (d > 60 && d - t < 15)) {
      clearResume(m.resumeKey);
      return;
    }
    if (t <= 5) return;
    const now = Date.now();
    if (!force && now - resumeLastSave < 3000) return;
    resumeLastSave = now;
    const st = readResumeStore();
    st[m.resumeKey] = { currentTime: Math.floor(t * 10) / 10, duration: Math.floor(d), updatedAt: now };
    const keys = Object.keys(st);
    if (keys.length > 300) {
      keys.sort((a, b) => (st[a].updatedAt || 0) - (st[b].updatedAt || 0));
      keys.slice(0, keys.length - 300).forEach((k) => delete st[k]);
    }
    writeResumeStore(st);
  }
  function updateRestartBtn() {
    const btn = $("restartBtn");
    if (!btn) return;
    const m = state.currentMedia;
    const show = !!(m && m.resumeKey && (getResume(m.resumeKey) || (pendingResume && pendingResume.resumed)));
    btn.classList.toggle("hidden", !show);
  }
  function applyPendingResume(fromCanPlay) {
    if (!pendingResume || pendingResume.applied) return;
    const target = pendingResume.time;
    if (!target) { pendingResume.applied = true; return; }
    const d = player.duration;
    if (Number.isFinite(d) && d > 0 && target >= d - 15) { pendingResume.applied = true; clearResume(pendingResume.key); return; }
    try { player.currentTime = target; } catch {}
    if (Math.abs((player.currentTime || 0) - target) < 2) {
      pendingResume.applied = true;
      pendingResume.resumed = true;
      toast("Kaldığın yerden devam (" + fmtTime(target) + ")");
      updateRestartBtn();
    } else if (fromCanPlay) {
      pendingResume.applied = true;
      if ((player.currentTime || 0) > 5) pendingResume.resumed = true;
    }
  }
  function prepareResume(media) {
    const key = media && media.resumeKey;
    const e = getResume(key);
    pendingResume = { key: key || "", time: e ? Number(e.currentTime) : 0, applied: !e, fallbackUsed: false, resumed: false };
    updateRestartBtn();
  }

  player.addEventListener("loadedmetadata", () => applyPendingResume(false));
  player.addEventListener("canplay", () => {
    if (pendingResume && !pendingResume.applied) {
      pendingResume.fallbackUsed = true;
      applyPendingResume(true);
    }
  });
  player.addEventListener("seeked", () => {
    if (pendingResume && !pendingResume.applied && pendingResume.time && Math.abs((player.currentTime || 0) - pendingResume.time) < 2) {
      pendingResume.applied = true;
      pendingResume.resumed = true;
      toast("Kaldığın yerden devam (" + fmtTime(pendingResume.time) + ")");
      updateRestartBtn();
      return;
    }
    saveResume(true);
  });
  player.addEventListener("timeupdate", () => saveResume(false));
  player.addEventListener("pause", () => saveResume(true));
  player.addEventListener("ended", () => { if (state.currentMedia) clearResume(state.currentMedia.resumeKey); if (pendingResume) pendingResume.resumed = false; updateRestartBtn(); renderVideosSafe(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveResume(true); });
  window.addEventListener("pagehide", () => saveResume(true));
  window.addEventListener("beforeunload", () => saveResume(true));

  function renderVideosSafe() {
    try { if (state.videos && state.videos.length) renderVideos(); } catch {}
  }

  function destroyHls() {
    if (state.hls) {
      try { state.hls.destroy(); } catch {}
      state.hls = null;
    }
  }

  function loadInPlayer(media, autoPlay = true) {
    saveResume(true);
    state.currentMedia = media;
    prepareResume(media);
    $("nowTitle").textContent = media.title || "Video";
    $("nowMeta").textContent = media.stream_type === "hls" ? "HLS Akışı (.m3u8)" : "Video Akışı (.mp4)";
    ensurePipAllowed();
    updateMediaSessionMetadata();
    destroyHls();

    const isHls = media.stream_type === "hls" || /\.m3u8(\?|$)/i.test(media.url);
    const nativeHls = player.canPlayType("application/vnd.apple.mpegurl");

    if (isHls && !nativeHls && window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls();
      hls.loadSource(media.url);
      hls.attachMedia(player);
      state.hls = hls;
    } else {
      player.src = media.url;
      player.load();
    }

    if (autoPlay) {
      player.play().catch(() => {});
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function triggerAirPlay() {
    if (!state.currentMedia) {
      toast("Önce oynatılacak bir video seç");
      return;
    }
    const hint = $("airplayHint");
    if (!isLocalHttp && state.info && state.info.lan_airplay_url && state.currentMedia.url.includes("ts.net")) {
      hint.innerHTML = 'Not: TV Tailscale ağına bağlı değilse AirPlay yerel Wi-Fi ister. En sorunsuz AirPlay için yukarıdaki <strong>Yerel Aç</strong> butonuna dokun veya <strong>TV Ekranına Gönder</strong> kullan.';
      hint.classList.remove("hidden");
    } else {
      hint.classList.add("hidden");
    }

    if (typeof player.webkitShowPlaybackTargetPicker === "function") {
      try {
        player.webkitShowPlaybackTargetPicker();
      } catch (e) {
        toast("AirPlay seçici açılamadı: " + e.message);
      }
    } else {
      toast("Bu tarayıcıda Safari AirPlay seçicisi yok — TV Ekranına Gönder'i kullan");
    }
  }

  function setResolveBusy(busy, text) {
    const status = $("resolveStatus");
    $("resolveSpinner").classList.toggle("hidden", !busy);
    if (text) status.textContent = text;
    $("resolveBtn").disabled = busy;
    $("resolveAndTvBtn").disabled = busy;
  }

  function candidateMedia(c, title, idx) {
    const src = state.resolvedSource || "";
    return {
      title: title || "Çözülen Video",
      url: apiUrl(c.proxy_path),
      lan_url: c.lan_proxy_url || apiUrl(c.proxy_path),
      stream_type: c.stream_type || "mp4",
      resumeKey: src ? "url:" + src + (idx ? "#akis" + (idx + 1) : "") : "",
    };
  }

  function renderCandidates(list) {
    const box = $("candidateBox");
    const sel = $("candidateSelect");
    sel.innerHTML = "";
    if (!list || list.length < 2) { box.classList.add("hidden"); return; }
    list.forEach((c, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = (i + 1) + ". " + (c.label || (c.stream_type || "mp4").toUpperCase());
      sel.appendChild(o);
    });
    sel.value = "0";
    box.classList.remove("hidden");
  }

  async function resolveLink(andSendToTv) {
    let raw = ($("resolveUrlInput").value || "").trim();
    const m = raw.match(/https?:\/\/[^\s]+/i);
    if (m) raw = m[0];
    if (!raw) { toast("Bir link yapıştır"); return; }
    $("resolveUrlInput").value = raw;
    if (!state.info) {
      await checkConnection();
      if (!state.info) { toast("Önce İndirici köprüsüne bağlan"); return; }
    }
    setResolveBusy(true, "Video akışı bulunuyor (gömülü oynatıcılar dahil)...");
    $("resolveActions").classList.add("hidden");
    $("candidateBox").classList.add("hidden");
    const started = Date.now();
    const tick = setInterval(() => {
      const sec = Math.round((Date.now() - started) / 1000);
      if (sec >= 6) $("resolveStatus").textContent = "Video akışı bulunuyor (gömülü oynatıcılar dahil)... " + sec + " sn";
    }, 1000);
    try {
      const res = await apiFetch("/api/cast/resolve", {
        method: "POST",
        body: JSON.stringify({ url: raw }),
      });
      const cands = (res.candidates && res.candidates.length) ? res.candidates : [res];
      state.resolvedCandidates = cands;
      state.resolvedTitle = res.title || "Çözülen Video";
      state.resolvedSource = raw;
      const media = candidateMedia(cands[0], state.resolvedTitle, 0);
      const stageText = { direct: "doğrudan akış", "yt-dlp": "site çözücü", browser: "gömülü oynatıcı yakalandı" }[res.stage] || "";
      const extra = cands.length > 1 ? " • " + cands.length + " akış" : "";
      setResolveBusy(false, "Hazır: " + media.title + " (" + media.stream_type.toUpperCase() + (stageText ? " • " + stageText : "") + extra + ")");
      renderCandidates(cands);
      $("resolveActions").classList.remove("hidden");
      loadInPlayer(media, !andSendToTv);
      if (andSendToTv) {
        await sendMediaToTv(media);
      } else {
        toast("Video hazır — Oynat veya AirPlay ile TV'ye Yansıt");
      }
    } catch (e) {
      setResolveBusy(false, "Çözülemedi: " + e.message);
      toast("Link çözülemedi");
    } finally {
      clearInterval(tick);
      $("resolveSpinner").classList.add("hidden");
      $("resolveBtn").disabled = false;
      $("resolveAndTvBtn").disabled = false;
    }
  }

  function handleSharedUrl() {
    const params = new URLSearchParams(location.search);
    let shared = (params.get("url") || params.get("text") || params.get("link") || "").trim();
    const m = shared.match(/https?:\/\/[^\s]+/i);
    if (!m) return;
    shared = m[0];
    state.pendingSharedUrl = shared;
    switchTab("resolve");
    $("resolveUrlInput").value = shared;
    try {
      params.delete("url"); params.delete("text"); params.delete("link");
      const q = params.toString();
      history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + location.hash);
    } catch {}
    resolveLink(false);
  }

  // ===== TV ROOM REMOTE =====
  function setRoomConnected(code) {
    state.roomCode = code;
    localStorage.setItem("yansit_room_code", code);
    $("roomCodeInput").value = code;
    $("roomBadge").textContent = "Oda " + code;
    $("roomBadge").classList.remove("hidden");
    $("disconnectRoomBtn").classList.remove("hidden");
    $("remoteBox").classList.remove("hidden");
    startRoomPolling();
  }

  function disconnectRoom() {
    state.roomCode = "";
    localStorage.removeItem("yansit_room_code");
    $("roomBadge").classList.add("hidden");
    $("disconnectRoomBtn").classList.add("hidden");
    $("remoteBox").classList.add("hidden");
    if (state.roomPoll) { clearInterval(state.roomPoll); state.roomPoll = null; }
  }

  async function pollRoom() {
    if (!state.roomCode || !state.info) return;
    try {
      const data = await apiFetch("/api/cast/room/" + encodeURIComponent(state.roomCode));
      const st = data.tv_status || {};
      state.tvStatus = st;
      $("tvNowTitle").textContent = (data.media && data.media.title) || st.title || "TV hazır — video bekleniyor";
      $("tvNowState").textContent = st.error ? ("Hata: " + st.error) : (st.playing ? "Oynatılıyor" : "Duraklatıldı");
      const cur = Number(st.currentTime || 0);
      const dur = Number(st.duration || 0);
      $("tvCurTime").textContent = fmtTime(cur);
      $("tvDurTime").textContent = fmtTime(dur);
      if (dur > 0) {
        $("tvSeekSlider").max = Math.floor(dur);
        $("tvSeekSlider").value = Math.floor(cur);
      }
    } catch {}
  }

  function startRoomPolling() {
    if (state.roomPoll) clearInterval(state.roomPoll);
    pollRoom();
    state.roomPoll = setInterval(pollRoom, 2000);
  }

  async function sendRoomCommand(payload) {
    if (!state.roomCode) {
      switchTab("remote");
      toast("Önce TV'deki 4 haneli oda kodunu gir");
      return false;
    }
    if (!state.info) {
      toast("İndirici köprüsü bağlı değil");
      return false;
    }
    try {
      await apiFetch("/api/cast/room/" + encodeURIComponent(state.roomCode) + "/command", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      return true;
    } catch (e) {
      toast("TV komutu gönderilemedi: " + e.message);
      return false;
    }
  }

  async function sendMediaToTv(media) {
    if (!media) { toast("Önce bir video seç"); return; }
    state.currentMedia = media;
    const ok = await sendRoomCommand({
      action: "load",
      media: {
        title: media.title,
        url: media.lan_url || media.url,
        fallback_url: media.url,
        stream_type: media.stream_type || "mp4",
      },
    });
    if (ok) {
      toast("TV ekranına gönderildi: " + media.title);
      switchTab("remote");
    }
  }

  function switchTab(name) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-" + name));
  }

  // ===== KÜÇÜK PENCERE (PiP) + KİLİT EKRANI / ARKA PLAN KONTROLLERİ =====
  const btnPip = $("btnPip");

  function isStandalonePwa() {
    try {
      return window.navigator.standalone === true || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
    } catch { return false; }
  }

  function pipIsActive() {
    try {
      if (typeof player.webkitPresentationMode === "string" && player.webkitPresentationMode === "picture-in-picture") return true;
    } catch {}
    try { return !!document.pictureInPictureElement && document.pictureInPictureElement === player; } catch { return false; }
  }

  function updatePipButton() {
    if (!btnPip) return;
    const on = pipIsActive();
    btnPip.classList.toggle("active", on);
    btnPip.setAttribute("aria-pressed", on ? "true" : "false");
    btnPip.textContent = on ? "⧉ Küçük Pencere Açık" : "⧉ Küçük Pencere";
  }

  function hasLoadedVideo() {
    return !!(state.currentMedia || player.currentSrc || player.src);
  }

  function ensurePipAllowed() {
    try { player.disablePictureInPicture = false; } catch {}
    try { player.removeAttribute("disablepictureinpicture"); } catch {}
    try { player.setAttribute("playsinline", ""); player.setAttribute("webkit-playsinline", ""); } catch {}
  }

  function togglePip() {
    if (!hasLoadedVideo()) { toast("Önce oynatılacak bir video seç"); return; }
    ensurePipAllowed();

    // iOS Safari / WebKit
    if (typeof player.webkitSetPresentationMode === "function") {
      if (player.webkitPresentationMode === "picture-in-picture") {
        try { player.webkitSetPresentationMode("inline"); } catch (e) { toast("Küçük pencere kapatılamadı"); }
        updatePipButton();
        return;
      }
      let supported = true;
      try {
        if (typeof player.webkitSupportsPresentationMode === "function") supported = !!player.webkitSupportsPresentationMode("picture-in-picture");
      } catch {}
      if (!supported) {
        if (typeof player.webkitEnterFullscreen === "function") {
          if (player.paused) player.play().catch(() => {});
          try { player.webkitEnterFullscreen(); } catch {}
          toast(isStandalonePwa()
            ? "Ana ekran uygulamasında küçük pencere açılamadı; video tam ekrana alındı. Tam ekrandayken aşağı kaydırarak dene."
            : "Küçük pencere şu an kullanılamıyor; video tam ekrana alındı.");
        } else {
          toast("Bu görünümde küçük pencere desteklenmiyor");
        }
        return;
      }
      // iOS küçük pencereyi yalnızca oynayan videoda açık tutar
      if (player.paused) player.play().catch(() => {});
      try {
        player.webkitSetPresentationMode("picture-in-picture");
      } catch (e) {
        toast("Küçük pencere açılamadı: " + (e && e.message ? e.message : e));
      }
      setTimeout(updatePipButton, 300);
      return;
    }

    // Standart PiP (Chrome, Edge, Android, masaüstü Safari)
    if (document.pictureInPictureEnabled && typeof player.requestPictureInPicture === "function") {
      if (document.pictureInPictureElement) {
        document.exitPictureInPicture().catch(() => {});
      } else {
        if (player.paused) player.play().catch(() => {});
        player.requestPictureInPicture().then(updatePipButton).catch(() => toast("Küçük pencere açılamadı"));
      }
      return;
    }

    if (typeof player.webkitEnterFullscreen === "function") {
      try { player.webkitEnterFullscreen(); } catch {}
      toast("Bu tarayıcı küçük pencereyi desteklemiyor; video tam ekrana alındı");
      return;
    }
    toast("Bu tarayıcı küçük pencereyi (PiP) desteklemiyor");
  }

  if (btnPip) btnPip.addEventListener("click", togglePip);
  player.addEventListener("webkitpresentationmodechanged", updatePipButton);
  player.addEventListener("enterpictureinpicture", updatePipButton);
  player.addEventListener("leavepictureinpicture", updatePipButton);
  ensurePipAllowed();

  // --- MediaSession: kilit ekranı / kontrol merkezi ---
  function msSupported() { return "mediaSession" in navigator; }

  function updateMediaSessionMetadata() {
    if (!msSupported() || typeof window.MediaMetadata !== "function") return;
    const m = state.currentMedia;
    const title = (m && m.title) || ($("nowTitle") && $("nowTitle").textContent) || "Yansıt";
    const art = (p, size) => ({ src: new URL(p, location.href).href, sizes: size, type: "image/png" });
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || "Yansıt",
        artist: "Yansıt",
        album: "Canlı / Yerel Akış",
        artwork: [art("./icons/icon-192.png", "192x192"), art("./icons/icon-512.png", "512x512")],
      });
    } catch {}
  }

  function setMsPlaybackState(s) {
    if (!msSupported()) return;
    try { navigator.mediaSession.playbackState = s; } catch {}
  }

  let msLastPos = 0;
  function updateMsPosition(force) {
    if (!msSupported() || typeof navigator.mediaSession.setPositionState !== "function") return;
    const now = Date.now();
    if (!force && now - msLastPos < 1000) return;
    msLastPos = now;
    const d = player.duration;
    const t = player.currentTime || 0;
    if (!Number.isFinite(d) || d <= 0 || !Number.isFinite(t) || t < 0 || t > d) return;
    let rate = Number(player.playbackRate);
    if (!Number.isFinite(rate) || rate === 0) rate = 1;
    try {
      navigator.mediaSession.setPositionState({ duration: d, playbackRate: rate, position: t });
    } catch {}
  }

  function msSeekBy(delta) {
    const d = player.duration;
    let next = (player.currentTime || 0) + delta;
    if (next < 0) next = 0;
    if (Number.isFinite(d) && d > 0 && next > d) next = d;
    try { player.currentTime = next; } catch {}
    updateMsPosition(true);
  }

  function setupMediaSession() {
    if (!msSupported() || typeof navigator.mediaSession.setActionHandler !== "function") return;
    const set = (action, handler) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch {}
    };
    set("play", () => { player.play().catch(() => {}); });
    set("pause", () => { try { player.pause(); } catch {} });
    set("seekbackward", (details) => { msSeekBy(-((details && details.seekOffset) || 15)); });
    set("seekforward", (details) => { msSeekBy((details && details.seekOffset) || 15); });
    set("seekto", (details) => {
      if (!details || !Number.isFinite(details.seekTime)) return;
      if (details.fastSeek && typeof player.fastSeek === "function") {
        try { player.fastSeek(details.seekTime); } catch { try { player.currentTime = details.seekTime; } catch {} }
      } else {
        try { player.currentTime = details.seekTime; } catch {}
      }
      updateMsPosition(true);
    });
    set("stop", () => { try { player.pause(); } catch {} });
  }

  setupMediaSession();
  player.addEventListener("loadedmetadata", () => { updateMediaSessionMetadata(); updateMsPosition(true); });
  player.addEventListener("play", () => { updateMediaSessionMetadata(); setMsPlaybackState("playing"); updateMsPosition(true); });
  player.addEventListener("playing", () => setMsPlaybackState("playing"));
  player.addEventListener("pause", () => { if (!player.ended) setMsPlaybackState("paused"); updateMsPosition(true); });
  player.addEventListener("ended", () => setMsPlaybackState("none"));
  player.addEventListener("seeked", () => updateMsPosition(true));
  player.addEventListener("ratechange", () => updateMsPosition(true));
  player.addEventListener("timeupdate", () => updateMsPosition(false));

  // ===== EVENTS =====
  document.querySelectorAll(".tab").forEach((t) => {
    t.addEventListener("click", () => switchTab(t.dataset.tab));
  });

  $("connPill").addEventListener("click", () => {
    $("apiBaseInput").value = state.apiBase || location.origin;
    $("pinInput").value = state.pin;
    $("settingsCard").classList.toggle("hidden");
  });
  $("closeSettingsBtn").addEventListener("click", () => $("settingsCard").classList.add("hidden"));
  $("saveSettingsBtn").addEventListener("click", () => {
    state.apiBase = ($("apiBaseInput").value || "").trim().replace(/\/+$/, "");
    state.pin = ($("pinInput").value || "").trim();
    localStorage.setItem("yansit_api_base", state.apiBase);
    localStorage.setItem("yansit_pin", state.pin);
    $("settingsCard").classList.add("hidden");
    checkConnection();
  });
  $("testConnBtn").addEventListener("click", checkConnection);

  $("airplayBtn").addEventListener("click", triggerAirPlay);
  $("restartBtn").addEventListener("click", () => {
    const m = state.currentMedia;
    if (!m) return;
    if (pendingResume) { pendingResume.applied = true; pendingResume.resumed = false; pendingResume.time = 0; }
    clearResume(m.resumeKey);
    try { player.currentTime = 0; } catch {}
    player.play().catch(() => {});
    $("restartBtn").classList.add("hidden");
    renderVideosSafe();
    toast("Baştan başlatıldı");
  });
  $("sendToTvBtn").addEventListener("click", () => sendMediaToTv(state.currentMedia));
  $("refreshVideosBtn").addEventListener("click", loadVideos);
  $("videoSearch").addEventListener("input", renderVideos);

  $("resolveBtn").addEventListener("click", () => resolveLink(false));
  $("resolveAndTvBtn").addEventListener("click", () => resolveLink(true));
  $("resolveUrlInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); resolveLink(false); } });
  $("resolvePlayBtn").addEventListener("click", () => {
    if (!state.currentMedia) { toast("Önce bir link çöz"); return; }
    player.play().catch(() => toast("Oynatmak için video üzerindeki ▶ tuşuna dokun"));
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  $("resolveAirplayBtn").addEventListener("click", () => {
    if (state.currentMedia && player.paused) player.play().catch(() => {});
    triggerAirPlay();
  });
  $("candidateSelect").addEventListener("change", (e) => {
    const i = Number(e.target.value || 0);
    const c = state.resolvedCandidates[i];
    if (!c) return;
    loadInPlayer(candidateMedia(c, state.resolvedTitle, i), true);
    toast("Akış değiştirildi: " + (c.label || (i + 1)));
  });

  $("playDirectBtn").addEventListener("click", () => {
    const u = ($("directUrlInput").value || "").trim();
    if (!u) { toast("Bir akış linki gir"); return; }
    loadInPlayer({ title: "Doğrudan Akış", url: u, lan_url: u, stream_type: /\.m3u8/i.test(u) ? "hls" : "mp4", resumeKey: "url:" + u }, true);
  });
  $("sendDirectTvBtn").addEventListener("click", () => {
    const u = ($("directUrlInput").value || "").trim();
    if (!u) { toast("Bir akış linki gir"); return; }
    sendMediaToTv({ title: "Doğrudan Akış", url: u, lan_url: u, stream_type: /\.m3u8/i.test(u) ? "hls" : "mp4" });
  });
  $("localFileInput").addEventListener("change", (ev) => {
    const f = ev.target.files && ev.target.files[0];
    if (!f) return;
    const blobUrl = URL.createObjectURL(f);
    loadInPlayer({ title: f.name, url: blobUrl, lan_url: blobUrl, stream_type: "mp4", resumeKey: "local:" + f.name + ":" + f.size }, true);
    toast("Yerel video yüklendi");
  });

  $("connectRoomBtn").addEventListener("click", async () => {
    const code = ($("roomCodeInput").value || "").replace(/\D/g, "").slice(0, 4);
    if (code.length !== 4) { toast("4 haneli oda kodunu gir"); return; }
    try {
      await apiFetch("/api/cast/room/" + code);
      setRoomConnected(code);
      toast("TV odasına bağlandı: " + code);
    } catch (e) {
      toast("Oda bulunamadı: " + code);
    }
  });
  $("disconnectRoomBtn").addEventListener("click", disconnectRoom);

  $("rmPlayBtn").addEventListener("click", () => sendRoomCommand({ action: "play" }));
  $("rmPauseBtn").addEventListener("click", () => sendRoomCommand({ action: "pause" }));
  $("rmBackBtn").addEventListener("click", () => {
    const t = Math.max(0, Number((state.tvStatus && state.tvStatus.currentTime) || 0) - 10);
    sendRoomCommand({ action: "seek", time: t });
  });
  $("rmFwdBtn").addEventListener("click", () => {
    const t = Number((state.tvStatus && state.tvStatus.currentTime) || 0) + 10;
    sendRoomCommand({ action: "seek", time: t });
  });
  $("tvSeekSlider").addEventListener("change", (e) => {
    sendRoomCommand({ action: "seek", time: Number(e.target.value || 0) });
  });
  $("rmMuteBtn").addEventListener("click", () => sendRoomCommand({ action: "mute" }));
  $("rmStopBtn").addEventListener("click", () => sendRoomCommand({ action: "stop" }));

  // Check ?room=XXXX from QR code
  const params = new URLSearchParams(location.search);
  const qrRoom = (params.get("room") || "").replace(/\D/g, "").slice(0, 4);
  if (qrRoom.length === 4) {
    state.roomCode = qrRoom;
    localStorage.setItem("yansit_room_code", qrRoom);
  }
  if (state.roomCode) {
    setRoomConnected(state.roomCode);
    if (qrRoom) switchTab("remote");
  }

  $("tvUrlDisplay").textContent = isLocalHttp ? (location.origin + "/tv") : (location.origin + location.pathname.replace(/[^/]*$/, "tv.html"));

  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  setupTvModeLinks();
  checkConnection().then(() => handleSharedUrl());
})();
