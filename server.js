// Media Downloader — standalone.
// Server Node.js + Express. Resolve link media via scrapr.
// Riwayat TIDAK disimpan di server: tiap perangkat menyimpan
// riwayatnya sendiri di localStorage browser (lihat public/app.js).
// Server ini stateless soal riwayat — hanya resolve + health check.

const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFile } = require("child_process");
const axios = require("axios");

// ffmpeg/ffprobe buat render slideshow carousel (/api/render). Di Render
// (env node, bukan Docker) binary sistem tidak ada — pakai paket statis;
// fallback ke binary sistem kalau paket tidak terpasang.
let FFMPEG_BIN = "ffmpeg";
let FFPROBE_BIN = "ffprobe";
try {
  FFMPEG_BIN = require("ffmpeg-static") || FFMPEG_BIN;
} catch {}
try {
  FFPROBE_BIN = require("ffprobe-static").path || FFPROBE_BIN;
} catch {}

// sharp (resize gambar ke 480p/720p/1080p) — opsional: kalau gagal
// di-load (mis. platform tanpa binary prebuilt), server tetap jalan
// dan permintaan resize jatuh ke file asli.
let sharp = null;
try {
  sharp = require("sharp");
} catch {
  sharp = null;
}

// Proxy opsional: kalau environment menyediakan HTTPS_PROXY/HTTP_PROXY
// (mis. saat dev di VM ber-proxy), teruskan ke axios agar scrapr bisa
// keluar. Di hosting normal (Render/Docker) variabel ini tidak ada,
// jadi koneksi langsung. Ini mengikuti pola konfigurasi di README scrapr.
(function setupProxyFromEnv() {
  const raw = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "";
  if (!raw) return;
  try {
    const u = new URL(raw);
    axios.defaults.proxy = {
      protocol: u.protocol.replace(":", ""),
      host: u.hostname,
      port: Number(u.port) || 8080,
      ...(u.username
        ? {
            auth: {
              username: decodeURIComponent(u.username),
              password: decodeURIComponent(u.password),
            },
          }
        : {}),
    };
  } catch {
    // URL proxy tidak valid — abaikan, lanjut koneksi langsung.
  }
})();
axios.defaults.timeout = 25000;

const express = require("express");
const { resolveUrl } = require("./lib/resolve");

const app = express();
const PORT = process.env.PORT || 3000;
const MAX_URLS_PER_REQUEST = 20;

app.use(express.json({ limit: "100kb" }));
app.use(express.static(path.join(__dirname, "public")));

// POST /api/resolve — { urls: ["...", ...] }
// Resolve paralel semua URL. Tidak menyimpan apa pun ke server.
app.post("/api/resolve", async (req, res) => {
  const raw = req.body && req.body.urls;
  if (!Array.isArray(raw)) {
    return res.status(400).json({ error: "Body harus { urls: [...] }" });
  }
  const urls = [...new Set(raw.map((u) => String(u || "").trim()).filter(Boolean))];
  if (!urls.length) {
    return res.status(400).json({ error: "Tidak ada link yang dikirim" });
  }
  if (urls.length > MAX_URLS_PER_REQUEST) {
    return res
      .status(400)
      .json({ error: `Maksimal ${MAX_URLS_PER_REQUEST} link per request` });
  }

  const results = await Promise.all(
    urls.map(async (url) => {
      try {
        const r = await resolveUrl(url);
        // Carousel TikTok: mp4 dari gateway (render snapxcdn) sering gagal
        // 500 karena CDN TikTok menolak fetch mereka. Arahkan tombol mp4
        // ke render slideshow server sendiri (/api/render).
        if (r && r.ok && r.type === "carousel" && Array.isArray(r.downloads)) {
          for (const d of r.downloads) {
            if (/^mp4/i.test(d.label || "")) {
              d.url = "/api/render?u=" + encodeURIComponent(url);
            }
          }
        }
        return r;
      } catch (e) {
        return { url, ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    })
  );

  res.json({ results });
});

app.get("/api/health", (req, res) => res.json({ ok: true }));

// GET /api/render?u=<link post carousel>&dl=1 — render slideshow mp4
// dari gambar carousel + audio postingan memakai ffmpeg server sendiri.
// Dipakai karena render mp4 gateway (snapxcdn) gagal: CDN TikTok
// menolak (403) fetch gambar mereka. Gambar diambil lewat jalur
// fetchUpstreamBuffer yang sama dengan /api/dl (host allowlist tetap).
function runFfmpeg(args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    execFile(FFMPEG_BIN, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) reject(new Error("ffmpeg gagal: " + String(stderr || err.message).slice(-400)));
      else resolve(stdout);
    });
  });
}

function probeDuration(file) {
  return new Promise((resolve) => {
    execFile(
      FFPROBE_BIN,
      ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
      { timeout: 30000 },
      (err, stdout) => resolve(err ? 0 : parseFloat(stdout) || 0)
    );
  });
}

function probeImageSize(file) {
  return new Promise((resolve) => {
    execFile(
      FFPROBE_BIN,
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file],
      { timeout: 30000 },
      (err, stdout) => {
        if (err) return resolve(null);
        const m = String(stdout).match(/(\d+),(\d+)/);
        resolve(m ? { width: Number(m[1]), height: Number(m[2]) } : null);
      }
    );
  });
}

app.get("/api/render", async (req, res) => {
  const raw = req.query.u;
  if (typeof raw !== "string" || !raw) {
    return res.status(400).json({ error: "Parameter u (link post) wajib diisi" });
  }
  let dir = null;
  try {
    const r = await resolveUrl(raw);
    if (!r || !r.ok || !Array.isArray(r.downloads)) {
      return res.status(502).json({ error: "Gagal mengambil data postingan" });
    }
    const images = r.downloads.filter((d) => /^gambar/i.test(d.label || ""));
    const audio = r.downloads.find((d) => /mp3|audio/i.test(d.label || ""));
    if (!images.length) {
      return res.status(502).json({ error: "Postingan ini tidak punya gambar carousel" });
    }
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-render-"));
    const imgFiles = [];
    for (let i = 0; i < images.length; i++) {
      const buf = await fetchUpstreamBuffer(images[i].url, new URL(images[i].url));
      const f = path.join(dir, `img-${String(i).padStart(3, "0")}.jpg`);
      fs.writeFileSync(f, buf.data);
      imgFiles.push(f);
    }
    let audioFile = null;
    let audioDur = 0;
    if (audio) {
      const buf = await fetchUpstreamBuffer(audio.url, new URL(audio.url));
      audioFile = path.join(dir, "audio.mp3");
      fs.writeFileSync(audioFile, buf.data);
      audioDur = await probeDuration(audioFile);
    }
    const per = audioDur > 0 ? Math.max(0.8, audioDur / imgFiles.length) : 3;
    const listFile = path.join(dir, "list.txt");
    const lines = [];
    for (const f of imgFiles) {
      lines.push(`file '${f}'`);
      lines.push(`duration ${per.toFixed(3)}`);
    }
    lines.push(`file '${imgFiles[imgFiles.length - 1]}'`);
    fs.writeFileSync(listFile, lines.join("\n"));
    const outFile = path.join(dir, "out.mp4");
    // Kanvas mengikuti resolusi asli gambar (jangan diturunkan ke 720p —
    // hasil mp4 jadi buram). Sisi terpanjang dibatasi 1920 supaya render
    // muat di memori instance kecil, dimensi genap.
    let W = 1280;
    let H = 720;
    const size = await probeImageSize(imgFiles[0]);
    if (size && size.width > 0 && size.height > 0) {
      const scale = Math.min(1, 1920 / Math.max(size.width, size.height));
      W = Math.max(2, Math.round((size.width * scale) / 2) * 2);
      H = Math.max(2, Math.round((size.height * scale) / 2) * 2);
    }
    const args = [
      "-y",
      "-f", "concat", "-safe", "0", "-i", listFile,
      ...(audioFile ? ["-i", audioFile] : []),
      "-vf", `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
      "-r", "30",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "17", "-threads", "1", "-x264-params", "rc-lookahead=0",
      ...(audioFile ? ["-c:a", "aac", "-b:a", "192k", "-shortest"] : []),
      "-movflags", "+faststart",
      outFile,
    ];
    await runFfmpeg(args);
    const data = fs.readFileSync(outFile);
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Length", data.length);
    if (req.query.dl === "1") {
      res.setHeader("Content-Disposition", 'attachment; filename="media-downloader-slideshow.mp4"');
    }
    return res.status(200).send(data);
  } catch (e) {
    return res.status(502).json({ error: "Render mp4 gagal — coba lagi" });
  } finally {
    if (dir) fs.rm(dir, { recursive: true, force: true }, () => {});
  }
});

// GET /api/dl?u=<url file>&dl=1 — proxy download.
// Kenapa perlu: link unduhan dari gateway (snaptik dkk.) memakai token yang
// terikat ke IP/referer server yang me-resolve; dibuka langsung dari HP
// pengguna sering ditolak (snaptik: {"error":true,"message":"Forbidden"}).
// Lewat proxy ini file diambil server (IP yang sama dengan saat resolve)
// lalu diteruskan ke pengguna. dl=1 -> Content-Disposition: attachment
// (unduh file); tanpa dl -> inline (untuk <video> preview), dengan
// dukungan Range. Keamanan: hanya host di DL_HOSTS (gateway/CDN yang
// dipakai scrapr) yang boleh diproxy; host akhir setelah redirect dicek juga.
const DL_HOSTS = [
  "snaptik.app",
  "tiktokio.com",
  "ssstik.io",
  "tikcdn.io",
  "tikdownloader.io",
  "rapidcdn.app",
  "savetik.co",
  "indown.net",
  "snapcdn.app", // indown resolver mengembalikan file di dl.snapcdn.app / i.snapcdn.app
  "snapxcdn.com", // mp4 hasil render carousel TikTok (convert.snapxcdn.com)
  "snapsave.app",
  "snapinsta.to",
  "fdown.net",
  "ytmp3.gg",
  "rapidsave.com",
  "pindown.io",
  "spotidown.app",
  "spotimate.app",
  "spotisaver.net",
  "pixeldrain.com",
  "krakenfiles.com",
  "drive.usercontent.google.com",
  "docs.google.com",
  "drive.google.com",
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  "akamaized.net",
  "bandcampdownloader.app",
  "threadster.app",
  "savetwt.com",
  "tweeload.com",
  "twittervideodownloader.com",
  "sechno.com",
  "megaplay.buzz",
  "hub.convert1s.com",
  "api.fxtwitter.com",
  "i.ytimg.com",
  "ttwid.bytedance.com",
  "aweme.snssdk.com",
  "a.ymcdn.org",
];

function dlHostAllowed(host) {
  const h = String(host || "").toLowerCase();
  return DL_HOSTS.some((d) => h === d || h.endsWith("." + d));
}

function extFromContentType(ct) {
  const c = String(ct || "").toLowerCase();
  if (c.includes("video/mp4") || c.includes("mp4")) return "mp4";
  if (c.includes("audio/mpeg") || c.includes("mp3")) return "mp3";
  if (c.includes("video/webm")) return "webm";
  if (c.includes("audio/webm")) return "webm";
  if (c.includes("image/jpeg")) return "jpg";
  if (c.includes("image/png")) return "png";
  return "bin";
}

// Ambil seluruh isi file upstream sebagai buffer (untuk resize gambar).
// Mengembalikan { data: Buffer, headers } atau melempar Error.
async function fetchUpstreamBuffer(raw, target) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await axios({
        method: "get",
        url: raw,
        responseType: "arraybuffer",
        maxRedirects: 5,
        timeout: 60000,
        validateStatus: null,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Referer: `${target.protocol}//${target.host}/`,
        },
      });
      let finalHost = target.hostname;
      try {
        const finalUrl = r.request && r.request.res && r.request.res.responseUrl;
        if (finalUrl) finalHost = new URL(finalUrl).hostname;
      } catch {
        // abaikan
      }
      if (!dlHostAllowed(finalHost)) throw new Error("Redirect ke host yang tidak diizinkan");
      if (r.status < 200 || r.status >= 300)
        throw new Error(`Server sumber menolak (${r.status})`);
      return { data: Buffer.from(r.data), headers: r.headers || {} };
    } catch (e) {
      lastErr = e;
      const retryable =
        !e.response &&
        (["ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "EPIPE"].includes(e.code) ||
          /socket hang up/i.test(e.message || ""));
      if (!retryable || attempt === 1) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastErr || new Error("Gagal mengambil file");
}

app.get("/api/dl", async (req, res) => {
  const raw = req.query.u;
  if (typeof raw !== "string" || !raw) {
    return res.status(400).json({ error: "Parameter u (URL file) wajib diisi" });
  }
  let target;
  try {
    target = new URL(raw);
  } catch {
    return res.status(400).json({ error: "URL tidak valid" });
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return res.status(400).json({ error: "URL harus http(s)" });
  }
  if (!dlHostAllowed(target.hostname)) {
    return res.status(400).json({ error: "Host file tidak diizinkan" });
  }

  // Resize gambar (?h=480|720|1080, tinggi target dalam piksel — konvensi
  // "480p/720p/1080p"): ambil file asli, perkecil dengan sharp, kirim
  // sebagai JPEG/PNG. Tanpa upscale. Kalau apa pun gagal (bukan gambar,
  // sharp tidak tersedia, upstream error), lanjut ke jalur streaming
  // biasa di bawah — pengguna tetap dapat file aslinya.
  const resizeH = ["480", "720", "1080"].includes(String(req.query.h || ""))
    ? Number(req.query.h)
    : null;
  if (resizeH && sharp) {
    try {
      const buf = await fetchUpstreamBuffer(raw, target);
      const ct = String((buf.headers && buf.headers["content-type"]) || "");
      if (/^image\/(jpeg|png|webp)/i.test(ct)) {
        const img = sharp(buf.data);
        const meta = await img.metadata();
        if (meta.height && meta.height > resizeH) {
          const out = await img
            .resize({ height: resizeH, withoutEnlargement: true })
            .toFormat(ct.includes("png") ? "png" : "jpeg", { quality: 85 })
            .toBuffer();
          res.setHeader("Content-Type", ct.includes("png") ? "image/png" : "image/jpeg");
          res.setHeader("Content-Length", out.length);
          if (req.query.dl === "1") {
            res.setHeader(
              "Content-Disposition",
              `attachment; filename="media-downloader-${resizeH}p.${ct.includes("png") ? "png" : "jpg"}"`
            );
          }
          return res.status(200).send(out);
        }
      }
    } catch {
      // jatuh ke file asli di bawah
    }
  }

  try {
    // Ambil file dari upstream; coba sekali lagi kalau koneksi putus
    // (gateway sering menutup koneksi keep-alive — retry pakai koneksi baru).
    let upstream = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        upstream = await axios({
          method: "get",
          url: raw,
          responseType: "stream",
          maxRedirects: 5,
          timeout: 120000,
          validateStatus: null,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            Referer: `${target.protocol}//${target.host}/`,
            ...(req.headers.range ? { Range: req.headers.range } : {}),
          },
        });
        break;
      } catch (e) {
        const retryable =
          !e.response &&
          (["ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "EPIPE"].includes(e.code) ||
            /socket hang up/i.test(e.message || ""));
        if (!retryable || attempt === 1) throw e;
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    // Host akhir setelah redirect harus tetap diizinkan.
    let finalHost = target.hostname;
    try {
      const finalUrl =
        upstream.request && upstream.request.res && upstream.request.res.responseUrl;
      if (finalUrl) finalHost = new URL(finalUrl).hostname;
    } catch {
      // abaikan — pakai host awal
    }
    if (!dlHostAllowed(finalHost)) {
      upstream.data.destroy();
      return res.status(400).json({ error: "Redirect ke host yang tidak diizinkan" });
    }

    const status = upstream.status;
    if (status < 200 || status >= 300) {
      upstream.data.destroy();
      return res
        .status(status)
        .json({ error: `Server sumber menolak (${status}) — coba link lain` });
    }

    const h = upstream.headers || {};
    if (h["content-type"]) res.setHeader("Content-Type", h["content-type"]);
    if (h["content-length"]) res.setHeader("Content-Length", h["content-length"]);
    if (h["accept-ranges"]) res.setHeader("Accept-Ranges", h["accept-ranges"]);
    if (h["content-range"]) res.setHeader("Content-Range", h["content-range"]);
    if (req.query.dl === "1") {
      let filename = null;
      const disp = h["content-disposition"];
      if (disp) {
        const m = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disp);
        if (m) {
          try {
            filename = decodeURIComponent(m[1].replace(/"/g, ""));
          } catch {
            filename = m[1].replace(/"/g, "");
          }
        }
      }
      if (!filename) filename = `media-downloader.${extFromContentType(h["content-type"])}`;
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename.replace(/["\r\n]/g, "")}"`
      );
    }
    res.status(status);
    upstream.data.pipe(res);
    upstream.data.on("error", () => {
      try {
        res.end();
      } catch {
        // abaikan
      }
    });
  } catch (e) {
    console.error("[dl] upstream error:", e && e.message ? e.message : String(e));
    return res.status(502).json({ error: "Tidak bisa mengambil file dari server sumber" });
  }
});

app.listen(PORT, () => {
  console.log(`Media Downloader jalan di http://localhost:${PORT}`);
});
