(() => {
  const DEFAULT_TAILSCALE = "https://gokmen-lenovo.tail4d1e04.ts.net:8765";
  const GITHUB_PWA = "https://gokmen123.github.io/yansit-ios-pwa/";
  const params = new URLSearchParams(location.search);
  const isLocalHttp = location.protocol === "http:" && (location.hostname === "127.0.0.1" || location.hostname === "localhost" || /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname));
  const apiBase = (params.get("api") || (isLocalHttp ? "" : DEFAULT_TAILSCALE)).replace(/\/+$/, "");

  const $ = (id) => document.getElementById(id);
  const video = $("tvVideo");

  let roomCode = "";
  let lastSeq = 0;
  let hls = null;
  let hudTimer = null;
  let currentTitle = "";

  async function apiFetch(path, opts = {}) {
    const res = await fetch(apiBase + path, Object.assign({
      headers: { "Content-Type": "application/json" }
    }, opts));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
    return data;
  }

  function showHud(actionText) {
    $("hudTitle").textContent = currentTitle || "Yansıt TV";
    $("hudSub").textContent = "Oda " + roomCode;
    $("hudAction").textContent = actionText || "Oynatılıyor";
    $("tvHud").classList.remove("fade");
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => $("tvHud").classList.add("fade"), 3500);
  }

  function destroyHls() {
    if (hls) {
      try { hls.destroy(); } catch {}
      hls = null;
    }
  }

  async function loadMedia(media) {
    currentTitle = media.title || "Video";
    $("waitingScreen").classList.add("hidden");
    $("playerStage").classList.remove("hidden");
    $("playOverlay").classList.add("hidden");
    showHud("Yükleniyor...");
    destroyHls();

    const src = media.url || media.fallback_url;
    const isHls = media.stream_type === "hls" || /\.m3u8(\?|$)/i.test(src);
    const nativeHls = video.canPlayType("application/vnd.apple.mpegurl");

    if (isHls && !nativeHls && window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls();
      hls.loadSource(src);
      hls.attachMedia(video);
    } else {
      video.src = src;
      video.load();
    }

    try {
      await video.play();
      showHud("Oynatılıyor");
    } catch {
      $("playOverlay").classList.remove("hidden");
      showHud("Başlatmak için OK'e bas");
    }
  }

  function stopMedia() {
    destroyHls();
    video.pause();
    video.removeAttribute("src");
    video.load();
    currentTitle = "";
    $("playerStage").classList.add("hidden");
    $("waitingScreen").classList.remove("hidden");
  }

  async function applyCommand(cmd, media) {
    if (!cmd || !cmd.action) return;
    switch (cmd.action) {
      case "load":
        if (media) await loadMedia(media);
        break;
      case "play":
        try { await video.play(); $("playOverlay").classList.add("hidden"); } catch { $("playOverlay").classList.remove("hidden"); }
        showHud("Oynatılıyor");
        break;
      case "pause":
        video.pause();
        showHud("Duraklatıldı");
        break;
      case "seek":
        if (Number.isFinite(Number(cmd.time))) {
          video.currentTime = Math.max(0, Number(cmd.time));
          showHud("Sarıldı");
        }
        break;
      case "mute":
        video.muted = !video.muted;
        showHud(video.muted ? "Sessiz" : "Ses Açık");
        break;
      case "volume":
        if (Number.isFinite(Number(cmd.volume))) {
          video.volume = Math.min(1, Math.max(0, Number(cmd.volume)));
          showHud("Ses %" + Math.round(video.volume * 100));
        }
        break;
      case "stop":
        stopMedia();
        break;
    }
  }

  async function initRoom() {
    try {
      const saved = sessionStorage.getItem("yansit_tv_room");
      if (saved) {
        try {
          await apiFetch("/api/cast/room/" + saved);
          roomCode = saved;
        } catch { roomCode = ""; }
      }
      if (!roomCode) {
        const res = await apiFetch("/api/cast/room/create", { method: "POST", body: "{}" });
        roomCode = res.code;
        sessionStorage.setItem("yansit_tv_room", roomCode);
      }

      $("tvCode").textContent = roomCode.split("").join(" ");
      const remoteUrl = isLocalHttp
        ? (location.origin + "/yansit/?room=" + roomCode)
        : (GITHUB_PWA + "?room=" + roomCode);
      $("tvStatusText").textContent = "Hazır • " + remoteUrl;
      if (window.SimpleQR) {
        $("tvQr").innerHTML = window.SimpleQR.toSVG(remoteUrl);
      }

      setInterval(pollCommands, 1200);
      setInterval(reportStatus, 2200);
    } catch (e) {
      $("tvStatusText").textContent = "Köprüye bağlanılamadı: " + e.message + " — 5 sn içinde tekrar denenecek";
      setTimeout(initRoom, 5000);
    }
  }

  async function pollCommands() {
    if (!roomCode) return;
    try {
      const data = await apiFetch("/api/cast/room/" + roomCode);
      if (data.command_seq && data.command_seq > lastSeq) {
        lastSeq = data.command_seq;
        await applyCommand(data.command, data.media);
      }
    } catch {}
  }

  async function reportStatus() {
    if (!roomCode) return;
    try {
      await apiFetch("/api/cast/room/" + roomCode + "/status", {
        method: "POST",
        body: JSON.stringify({
          playing: !video.paused && !video.ended && Boolean(video.currentSrc),
          currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
          duration: Number.isFinite(video.duration) ? video.duration : 0,
          volume: video.volume,
          muted: video.muted,
          title: currentTitle,
        }),
      });
    } catch {}
  }

  $("manualPlayBtn").addEventListener("click", async () => {
    try {
      await video.play();
      $("playOverlay").classList.add("hidden");
      showHud("Oynatılıyor");
    } catch {}
  });

  // TV remote D-pad / keyboard support
  document.addEventListener("keydown", (e) => {
    if ($("playerStage").classList.contains("hidden")) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!$("playOverlay").classList.contains("hidden")) {
        $("manualPlayBtn").click();
      } else if (video.paused) {
        video.play().catch(() => {});
        showHud("Oynatılıyor");
      } else {
        video.pause();
        showHud("Duraklatıldı");
      }
    } else if (e.key === "ArrowLeft") {
      video.currentTime = Math.max(0, video.currentTime - 10);
      showHud("-10 sn");
    } else if (e.key === "ArrowRight") {
      video.currentTime = video.currentTime + 10;
      showHud("+10 sn");
    } else if (e.key === "ArrowUp") {
      video.volume = Math.min(1, video.volume + 0.1);
      showHud("Ses %" + Math.round(video.volume * 100));
    } else if (e.key === "ArrowDown") {
      video.volume = Math.max(0, video.volume - 0.1);
      showHud("Ses %" + Math.round(video.volume * 100));
    } else if (e.key === "Escape" || e.key === "Backspace") {
      stopMedia();
    }
  });

  initRoom();
})();
