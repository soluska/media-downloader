# Media Downloader — arah desain

Identitas: **Villain Kalem Arang**, struktur Stiker. Satu kolom sempit (maks 640px),
gelap, tenang, tanpa gradien warna, tanpa kaca/glow, tanpa emoji hiasan.

## Yang dijual

Alat tempel link lalu ambil file media (TikTok, Instagram, YouTube, Spotify, X,
Facebook, dan lainnya). Tanpa login, tanpa akun. Riwayat hanya di browser
pengunjung sendiri (localStorage), tidak disimpan server.

## Token

- Latar `#0E0E10`, kartu `#1A1A1E`, garis `#2E2E33`, aksen `#C9C9D1`, teks `#E8E8EC`, redup `#9A9AA5`
- Radius 14px, bayangan keras 3px hitam, stiker miring kecil (kartu selang-seling -1/+1 derajat, badge -2 derajat)
- Font sistem saja (tanpa font unduhan, supaya cepat)
- Hijau ok `#7EC98F`, merah gagal `#E07878`

## Dials (anti-slop)

ENERGY 2 / RHYTHM 2 / MOTION 1. Alat kerja, bukan landing page: hierarki dan
keterbacaan dulu, satu titik fokus per layar (kotak link + tombol utama),
gerakan cuma hover dan tekan tombol.

## Aturan copy (Indonesia, santai)

- Tanpa em dash di teks antarmuka.
- Tanpa angka/statistik tanpa sumber, tanpa testimoni, tanpa klaim keamanan.
- Tanpa jargon internal (mis. nama library) di teks yang dibaca pengunjung.
- Status jujur per link: memproses, selesai, gagal beserta alasannya.
- Setiap tombol dan link harus benar-benar jalan; tidak ada kontrol mati.

## Yang sengaja dipertahankan

- Kartu miring berselang-seling dan stiker miring: itu motif identitasnya,
  bukan slop. Alasan tertulis di sini supaya tidak "diperbaiki" jadi polos.
- Modal menempel bawah di HP, tengah di layar lebar.
- Galeri gambar: geser kanan-kiri, tiap slide punya tombol unduh sendiri
  beserta label resolusinya, tanpa upscale (hanya versi lebih kecil dari asli).
