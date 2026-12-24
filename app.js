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
        $("openTvPageBtn").href = isLocalHttp ? "/tv" : "./tv.html";
      }
      await loadVideos();
    } catch (e) {
      state.info = null;
      setConnUI(false, "PC Bağlı Değil");
      $("videoList").innerHTML = '<p class="hint">İndirici köprüsüne ulaşılamadı. Bilgisayarın ve Tailscale/Wi-Fi bağlantısının açık olduğundan emin ol. Direkt sekmesinden PC olmadan da video oynatabilirsin.</p>';
    }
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
      const media = { title: v.title, url: playUrl, lan_url: lanUrl, stream_type: v.ext === ".m3u8" ? "hls" : "mp4" };

      el.innerHTML = `
        <div class="v-title"></div>
        <div class="v-meta">
          <span class="badge"></span>
          <span>${fmtBytes(v.size_bytes)}</span>
          <span>${v.ext.replace(".", "").toUpperCase()}</span>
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

  function destroyHls() {
    if (state.hls) {
      try { state.hls.destroy(); } catch {}
      state.hls = null;
    }
  }

  function loadInPlayer(media, autoPlay = true) {
    state.currentMedia = media;
    $("nowTitle").textContent = media.title || "Video";
    $("nowMeta").textContent = media.stream_type === "hls" ? "HLS Akışı (.m3u8)" : "Video Akışı (.mp4)";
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

  async function resolveLink(andSendToTv) {
    const raw = ($("resolveUrlInput").value || "").trim();
    if (!raw) { toast("Bir link yapıştır"); return; }
    if (!state.info) { toast("Önce İndirici köprüsüne bağlan"); return; }
    const status = $("resolveStatus");
    status.textContent = "Video akışı çözülüyor, birkaç saniye bekle...";
    $("resolveBtn").disabled = true;
    $("resolveAndTvBtn").disabled = true;
    try {
      const res = await apiFetch("/api/cast/resolve", {
        method: "POST",
        body: JSON.stringify({ url: raw }),
      });
      const media = {
        title: res.title || "Çözülen Video",
        url: apiUrl(res.proxy_path),
        lan_url: res.lan_proxy_url || apiUrl(res.proxy_path),
        stream_type: res.stream_type || "mp4",
      };
      status.textContent = `Hazır: ${media.title} (${media.stream_type.toUpperCase()})`;
      loadInPlayer(media, !andSendToTv);
      if (andSendToTv) {
        await sendMediaToTv(media);
      } else {
        toast("Video hazır — AirPlay veya TV'ye gönderebilirsin");
      }
    } catch (e) {
      status.textContent = "Çözülemedi: " + e.message;
      toast("Link çözülemedi");
    } finally {
      $("resolveBtn").disabled = false;
      $("resolveAndTvBtn").disabled = false;
    }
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
  $("sendToTvBtn").addEventListener("click", () => sendMediaToTv(state.currentMedia));
  $("refreshVideosBtn").addEventListener("click", loadVideos);
  $("videoSearch").addEventListener("input", renderVideos);

  $("resolveBtn").addEventListener("click", () => resolveLink(false));
  $("resolveAndTvBtn").addEventListener("click", () => resolveLink(true));

  $("playDirectBtn").addEventListener("click", () => {
    const u = ($("directUrlInput").value || "").trim();
    if (!u) { toast("Bir akış linki gir"); return; }
    loadInPlayer({ title: "Doğrudan Akış", url: u, lan_url: u, stream_type: /\.m3u8/i.test(u) ? "hls" : "mp4" }, true);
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
    loadInPlayer({ title: f.name, url: blobUrl, lan_url: blobUrl, stream_type: "mp4" }, true);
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

  checkConnection();
})();
