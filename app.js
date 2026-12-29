/* ============================================================================
   SIMAD — Frontend SPA Engine (GAS Scale Turbo 2 + Instant UX + All Modules)
   ============================================================================ */

var APP_CFG = window.SIMAD_CONFIG || { GAS_API_URL: '', USE_MOCK: false };
var IS_GAS = (typeof google !== 'undefined' && google.script && google.script.run);

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function rp(n) { return 'Rp ' + Number(n || 0).toLocaleString('id-ID'); }
function debounce(fn, ms) { var t; return function () { var a = arguments, s = this; clearTimeout(t); t = setTimeout(function () { fn.apply(s, a); }, ms); }; }
function hashData(d) { var s = JSON.stringify(d || ''), h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return h; }

// ============================================================================
// 1. TEMA GELAP / TERANG & TOAST & LOADER (90ms Delayed Skeleton/Loader)
// ============================================================================

(function initTheme() {
  var saved = localStorage.getItem('simad_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
})();

function toggleTheme() {
  var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', cur);
  localStorage.setItem('simad_theme', cur);
}

function showToast(msg, type) {
  var c = document.getElementById('toast-container');
  var el = document.createElement('div');
  el.className = 'toast ' + (type || '');
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(function () { el.remove(); }, 3500);
}

var Muat = {
  n: 0, timer: null,
  mulai: function () {
    this.n++;
    if (this.n === 1) {
      this.timer = setTimeout(function () {
        document.getElementById('top-loader').classList.remove('hidden');
      }, 90);
    }
  },
  selesai: function () {
    this.n = Math.max(0, this.n - 1);
    if (this.n === 0) {
      clearTimeout(this.timer);
      document.getElementById('top-loader').classList.add('hidden');
    }
  }
};

// ============================================================================
// 2. API TRANSPORT & DATA LAYER (SWR + Dedupe + Batcher + Prefetch)
// ============================================================================

var BACA = {
  'portal.home':1, 'berita.list':1, 'ppdb.cekStatus':1, 'kwitansi.verify':1,
  'auth.boot':1, 'dash.data':1, 'siswa.list':1, 'ujian.list':1,
  'billing.list':1, 'billing.pending':1, 'billing.receipt':1, 'discount.list':1,
  'kas.list':1, 'guru.list':1, 'jadwal.list':1, 'presensi.rekap':1, 'honor.rekap':1,
  'ppdb.list':1, 'users.list':1, 'settings.list':1, 'notif.config':1, 'notif.queue':1,
  'wa.device':1, 'wa.audience':1, 'wa.blastList':1, 'crm.stats':1, 'crm.list':1, 'crm.detail':1, 'migrasi.scan':1
};

var API = {
  token: '',
  panggil: function (action, payload, o) {
    o = o || {};
    var self = this;
    var req = { action: action, token: this.token, payload: payload || {} };
    if (o.sesudah) req.payload._sesudah = o.sesudah;
    if (!o.diam) Muat.mulai();

    return this._kirim(req, o, 0).then(function (res) {
      if (!o.diam) Muat.selesai();
      if (res.tokenBaru) { self.token = res.tokenBaru; Sesi.simpanToken(res.tokenBaru); }
      if (res.nq > 0) kurasNotif();
      if (!res.ok) {
        var er = res.error || {};
        if (er.code === 'AUTH_REQUIRED' && action !== 'auth.login') Sesi.berakhir(er.message);
        throw new Error(er.message || 'Terjadi kesalahan.');
      }
      if (!BACA[action] && action !== 'batch') Data.setelahTulis(o.sesudah, res.sesudah);
      return o.lengkap ? res : res.data;
    }, function (err) {
      if (!o.diam) Muat.selesai();
      throw err;
    });
  },
  _kirim: function (req, o, coba) {
    var self = this;
    if (IS_GAS) {
      return new Promise(function (resolve, reject) {
        google.script.run
          .withSuccessHandler(resolve)
          .withFailureHandler(function (err) { reject(new Error(err && err.message ? err.message : 'Koneksi GAS gagal')); })
          .apiCall(req);
      });
    }
    if (APP_CFG.USE_MOCK || !APP_CFG.GAS_API_URL) {
      return MockBackend.handle(req);
    }
    return fetch(APP_CFG.GAS_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(req),
      redirect: 'follow'
    }).then(function (r) { return r.json(); }).then(function (res) {
      if (!res.ok && res.error && res.error.code === 'SERVER_BUSY' && coba < 2) {
        return new Promise(function (ok) { setTimeout(ok, 700 * (coba + 1)); }).then(function () { return self._kirim(req, o, coba + 1); });
      }
      return res;
    });
  },
  hangatkan: function () {
    if (!IS_GAS && APP_CFG.GAS_API_URL) {
      try { fetch(APP_CFG.GAS_API_URL + '?w=init', { mode: 'no-cors' }).catch(function () {}); } catch (e) {}
    }
  }
};

var kurasNotif = debounce(function () { API.panggil('notif.kuras', {}, { diam: true }).catch(function () {}); }, 600);

var Data = {
  c: {}, inflight: {}, epoch: 0, dipakai: {}, antre: null, SEGAR: 30000,
  kunci: function (a, p) { return a + '|' + JSON.stringify(p || {}); },
  ambil: function (a, p, o) {
    o = o || {};
    var k = this.kunci(a, p), e = this.c[k], segar = o.ttl == null ? this.SEGAR : o.ttl;
    this.dipakai[k] = 1;
    if (e && !o.paksa && !e.tulis) {
      if (e.basi || Date.now() - e.t > segar) this._jaringan(a, p, k, true);
      return Promise.resolve(e.d);
    }
    return this._jaringan(a, p, k, false);
  },
  _jaringan: function (a, p, k, latar) {
    var self = this, ep = this.epoch;
    if (this.inflight[k]) return this.inflight[k];
    var pr = this._antre(a, p, latar).then(function (d) {
      delete self.inflight[k];
      if (ep !== self.epoch && latar) return d;
      var lama = self.c[k], h = hashData(d);
      self.c[k] = { d: d, t: Date.now(), h: h };
      self.simpanSesi();
      if (latar && lama && lama.h !== h && self.dipakai[k]) Router.segarkanDiam();
      return d;
    }, function (er) { delete self.inflight[k]; if (latar) return null; throw er; });
    this.inflight[k] = pr;
    return pr;
  },
  _antre: function (a, p, diam) {
    var self = this;
    return new Promise(function (ok, gagal) {
      if (!self.antre) { self.antre = []; setTimeout(function () { self._kirimAntre(); }, 0); }
      self.antre.push({ a: a, p: p, ok: ok, gagal: gagal, diam: diam });
    });
  },
  _kirimAntre: function () {
    var q = this.antre; this.antre = null;
    while (q && q.length) {
      var paket = q.splice(0, 10);
      if (paket.length === 1) {
        var j = paket[0];
        API.panggil(j.a, j.p, { diam: j.diam }).then(j.ok, j.gagal);
        continue;
      }
      (function (paket) {
        API.panggil('batch', { calls: paket.map(function (j) { return { action: j.a, payload: j.p }; }) }, { diam: paket.every(function (j) { return j.diam; }) })
          .then(function (hasil) {
            paket.forEach(function (j, i) {
              var r = hasil[i] || {};
              if (r.ok) j.ok(r.data);
              else j.gagal(new Error((r.error && r.error.message) || 'Batch error'));
            });
          }, function (er) { paket.forEach(function (j) { j.gagal(er); }); });
      })(paket);
    }
  },
  setelahTulis: function (minta, hasil) {
    this.epoch++;
    var c = this.c, self = this;
    Object.keys(c).forEach(function (k) { c[k].basi = true; c[k].tulis = true; });
    (hasil || []).forEach(function (r, i) {
      var q = minta && minta[i];
      if (r && r.ok && q) self.c[self.kunci(q[0], q[1])] = { d: r.data, t: Date.now(), h: hashData(r.data) };
    });
  },
  hapusSemua: function () {
    this.c = {}; this.inflight = {}; this.epoch++;
    try { sessionStorage.removeItem('simad_swr_' + Sesi.uid); } catch (e) {}
  },
  prefetch: function (daftar, segera) {
    var self = this;
    var f = function () {
      daftar.forEach(function (x) {
        var k = self.kunci(x[0], x[1]);
        if (!self.c[k] && !self.inflight[k]) self._jaringan(x[0], x[1] || {}, k, true);
      });
    };
    if (segera) f();
    else if (window.requestIdleCallback) requestIdleCallback(f, { timeout: 2200 });
    else setTimeout(f, 800);
  },
  simpanSesi: debounce(function () {
    try {
      var o = {};
      Object.keys(Data.c).sort(function (a, b) { return Data.c[b].t - Data.c[a].t; }).slice(0, 30)
        .forEach(function (k) { o[k] = Data.c[k]; });
      sessionStorage.setItem('simad_swr_' + Sesi.uid, JSON.stringify(o));
    } catch (e) {}
  }, 1000),
  pulihkanSesi: function () {
    try {
      var o = JSON.parse(sessionStorage.getItem('simad_swr_' + Sesi.uid) || '{}');
      Object.keys(o).forEach(function (k) { o[k].basi = true; Data.c[k] = o[k]; });
    } catch (e) {}
  }
};

function Q(a, p, o) { return Data.ambil(a, p, o); }
function T(a, p, o) { return API.panggil(a, p, o); }

// ============================================================================
// 3. SESI & AUTH (1-Call Login + F5 Instant Restore)
// ============================================================================

var Sesi = {
  uid: 'guest', boot: null,
  simpan: function (token, me) {
    API.token = token;
    this.uid = me.id;
    try {
      sessionStorage.setItem('simad_token', token);
      sessionStorage.setItem('simad_uid', me.id);
    } catch (e) {}
  },
  simpanToken: function (token) {
    try { sessionStorage.setItem('simad_token', token); } catch (e) {}
  },
  terapkanBoot: function (b) {
    this.boot = b;
    try { sessionStorage.setItem('simad_boot_' + this.uid, JSON.stringify(b)); } catch (e) {}
    document.getElementById('sb-brand').textContent = b.branding.singkatan || 'SIMAD';
    document.getElementById('sb-ta').textContent = 'TA ' + (b.branding.tahunAjaran || '2026/2027');
    document.getElementById('topbar-ta').textContent = 'TA ' + (b.branding.tahunAjaran || '2026/2027');
    document.getElementById('user-name').textContent = b.me.nama;
    document.getElementById('user-role').textContent = b.me.peran;
    var ini = b.me.nama.split(' ').slice(0, 2).map(function (w) { return w[0]; }).join('').toUpperCase();
    document.getElementById('user-avatar').textContent = ini || 'AD';
    buildSidebarMenu(b);
  },
  hapus: function () {
    Data.hapusSemua();
    try {
      sessionStorage.removeItem('simad_token');
      sessionStorage.removeItem('simad_boot_' + this.uid);
      sessionStorage.removeItem('simad_uid');
    } catch (e) {}
    API.token = '';
    this.uid = 'guest';
    this.boot = null;
  },
  berakhir: function (msg) {
    this.hapus();
    showToast(msg || 'Sesi berakhir. Silakan login kembali.', 'warning');
    showView('login');
  }
};

function selectLoginRole(role, email, sandi) {
  document.querySelectorAll('.role-pill').forEach(function (el) {
    el.classList.toggle('active', el.getAttribute('data-role') === role);
  });
  document.getElementById('login-email').value = email;
  document.getElementById('login-sandi').value = sandi;
}

function handleLogin(e) {
  e.preventDefault();
  var btn = document.getElementById('btn-login-submit');
  var email = document.getElementById('login-email').value;
  var sandi = document.getElementById('login-sandi').value;
  btn.disabled = true; btn.textContent = 'Memproses...';
  Data.hapusSemua();

  T('auth.login', { email: email, sandi: sandi }, {
    lengkap: true,
    sesudah: [['auth.boot', {}], ['dash.data', {}]]
  }).then(function (res) {
    Sesi.simpan(res.data.token, res.data.me);
    var boot = res.sesudah && res.sesudah[0];
    if (boot && boot.ok) {
      Sesi.terapkanBoot(boot.data);
      showView('internal');
      Router.go('dashboard');
      prefetchPeran(boot.data.menu);
    } else {
      Q('auth.boot').then(function (b) {
        Sesi.terapkanBoot(b);
        showView('internal');
        Router.go('dashboard');
        prefetchPeran(b.menu);
      });
    }
    showToast('Selamat datang, ' + res.data.me.nama + '!', 'success');
  }).catch(function (err) {
    showToast(err.message, 'danger');
  }).finally(function () {
    btn.disabled = false; btn.textContent = 'Masuk';
  });
}

function logout() {
  Sesi.hapus();
  showView('public');
  showToast('Anda telah keluar.', '');
}

// ============================================================================
// 4. SHELL & PORTAL PUBLIK
// ============================================================================

function showView(name) {
  ['public', 'login', 'internal'].forEach(function (v) {
    var el = document.getElementById('view-' + v);
    el.classList.toggle('hidden', v !== name);
    el.classList.toggle('active', v === name);
  });
  window.scrollTo(0, 0);
}

function pubNav(page) {
  showView('public');
  ['home', 'ppdb', 'cek-kwitansi'].forEach(function (p) {
    var el = document.getElementById('pub-' + p);
    el.classList.toggle('hidden', p !== page);
    el.classList.toggle('active', p === page);
  });
  document.querySelectorAll('[data-pub]').forEach(function (a) {
    a.classList.toggle('active', a.getAttribute('data-pub') === page);
  });
  window.scrollTo(0, 0);
}

function pubScroll(id) {
  pubNav('home');
  setTimeout(function () {
    var el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  }, 50);
}

function toggleMobilePubMenu() {
  document.getElementById('pub-mobile-menu').classList.toggle('hidden');
}

function toggleSidebar() {
  document.getElementById('app-sidebar').classList.toggle('open');
  document.getElementById('sidebar-backdrop').classList.toggle('hidden');
}

function loadPublicHome() {
  Q('portal.home').then(function (d) {
    if (!d) return;
    document.getElementById('pub-brand-short').textContent = d.branding.singkatan || 'SIMAD';
    document.getElementById('hero-ta').textContent = d.branding.tahunAjaran || '2026/2027';
    document.getElementById('footer-institusi').textContent = d.branding.nama || 'SIMAD';
    document.getElementById('footer-alamat').textContent = d.branding.alamat || '';
    document.getElementById('footer-telp').textContent = d.branding.telp || '';
    document.getElementById('footer-email').textContent = d.branding.email || '';
    document.getElementById('pub-stat-siswa').textContent = (d.stats.siswa || 0) + '+';
    document.getElementById('pub-stat-guru').textContent = (d.stats.guru || 0) + '+';

    var grid = document.getElementById('pub-berita-grid');
    window._pubBerita = d.berita || [];
    grid.innerHTML = (d.berita || []).map(function (b, idx) {
      return '<article class="prog-card">' +
        '<div class="prog-banner bg-navy" style="height:130px;font-size:2rem">' +
        (b.Kategori === 'Prestasi' ? '🏆' : b.Kategori === 'Pengumuman' ? '📢' : '📰') + '</div>' +
        '<div class="prog-body">' +
        '<span class="badge badge-navy">' + esc(b.Kategori) + ' · ' + esc(b.Tanggal) + '</span>' +
        '<h3 class="mt-2">' + esc(b.Judul) + '</h3>' +
        '<p class="mt-2">' + esc(b.Ringkasan) + '</p>' +
        '<button type="button" class="btn btn-outline btn-sm mt-4" onclick="openBeritaModal(' + idx + ')">Baca Selengkapnya →</button>' +
        '</div></article>';
    }).join('') || '<p class="text-muted">Belum ada berita terbaru.</p>';
  }).catch(function () {});
}

function openBeritaModal(idx) {
  var b = (window._pubBerita || [])[idx];
  if (!b) return;
  openModal(b.Judul,
    '<p class="badge badge-navy mb-3">' + esc(b.Kategori) + ' · ' + esc(b.Tanggal) + ' · ' + esc(b.Penulis) + '</p>' +
    '<div style="white-space:pre-line;line-height:1.7">' + esc(b.Isi) + '</div>',
    '<button type="button" class="btn btn-primary" onclick="closeModal()">Tutup</button>');
}

function handlePpdbSubmit(e) {
  e.preventDefault();
  var btn = document.getElementById('btn-ppdb-submit');
  btn.disabled = true; btn.textContent = 'Mengirim...';
  var p = {
    Nama: document.getElementById('ppdb-nama').value,
    NISN: document.getElementById('ppdb-nisn').value,
    JK: document.getElementById('ppdb-jk').value,
    TTL: document.getElementById('ppdb-ttl').value,
    AsalSekolah: document.getElementById('ppdb-asal').value,
    Jalur: document.getElementById('ppdb-jalur').value,
    NamaWali: document.getElementById('ppdb-wali').value,
    NoWAWali: document.getElementById('ppdb-wa').value,
    Email: document.getElementById('ppdb-email').value
  };
  T('ppdb.submit', p).then(function (res) {
    var box = document.getElementById('ppdb-success-box');
    box.innerHTML = '<strong>✅ Pendaftaran Berhasil!</strong><br>' + esc(res.message);
    box.classList.remove('hidden');
    e.target.reset();
    showToast('Pendaftaran PPDB terkirim!', 'success');
  }).catch(function (err) {
    showToast(err.message, 'danger');
  }).finally(function () {
    btn.disabled = false; btn.textContent = 'Kirim Pendaftaran PPDB';
  });
}

function handlePpdbCek(e) {
  e.preventDefault();
  var q = document.getElementById('ppdb-cek-q').value;
  var box = document.getElementById('ppdb-cek-result');
  T('ppdb.cekStatus', { query: q }).then(function (d) {
    var cls = d.Status === 'Diterima' ? 'badge-success' : (d.Status === 'Ditolak' ? 'badge-danger' : 'badge-warning');
    box.innerHTML = '<div class="card" style="background:var(--surface-muted)">' +
      '<div class="flex-gap" style="justify-content:space-between"><strong>' + esc(d.NoPendaftaran) + '</strong><span class="badge ' + cls + '">' + esc(d.Status) + '</span></div>' +
      '<p class="mt-2"><strong>' + esc(d.Nama) + '</strong><br><small class="text-muted">Asal: ' + esc(d.AsalSekolah) + ' · Jalur: ' + esc(d.Jalur) + '</small></p></div>';
  }).catch(function (err) {
    box.innerHTML = '<div class="badge badge-danger">' + esc(err.message) + '</div>';
  });
}

function handleVerifyKwitansi(e) {
  e.preventDefault();
  var kode = document.getElementById('kwitansi-kode-input').value;
  var box = document.getElementById('kwitansi-verify-result');
  T('kwitansi.verify', { kode: kode }).then(function (d) {
    if (d.valid) {
      box.innerHTML = '<div class="alert-box success"><strong>✅ KWITANSI ASLI &amp; TERVERIFIKASI</strong><br>No: ' + esc(d.noKwitansi) + '<br>Siswa: ' + esc(d.nama) + '<br>Tanggal: ' + esc(d.tanggal) + '</div>';
    } else {
      box.innerHTML = '<div class="badge badge-danger">❌ ' + esc(d.message) + '</div>';
    }
  }).catch(function (err) { showToast(err.message, 'danger'); });
}

// ============================================================================
// 5. MENU RBAC & ROUTER INTERNAL (0ms SPA Navigation)
// ============================================================================

var MENU_META = {
  'dashboard':   { label: 'Dashboard',          ico: '📊', muat: function () { return [['dash.data', {}]]; } },
  'siswa':       { label: 'Buku Induk',         ico: '🎓', muat: function () { return [['siswa.list', {}]]; } },
  'kartu-siswa': { label: 'Kartu Siswa',        ico: '🪪', muat: function () { return [['siswa.list', {}]]; } },
  'kartu-ujian': { label: 'Kartu Ujian',        ico: '📝', muat: function () { return [['ujian.list', {}], ['siswa.list', {}]]; } },
  'tagihan':     { label: 'Tagihan & Bayar',    ico: '💳', muat: function () { return [['billing.list', {}], ['billing.pending', {}], ['siswa.list', {}]]; } },
  'kas':         { label: 'Kas Umum',           ico: '💰', muat: function () { return [['kas.list', {}]]; } },
  'presensi':    { label: 'Presensi Guru',      ico: '✅', muat: function () { return [['jadwal.list', {}], ['presensi.rekap', {}]]; } },
  'honor':       { label: 'Jadwal & Honor',     ico: '🗓️', muat: function () { return [['honor.rekap', {}], ['jadwal.list', {}], ['guru.list', {}]]; } },
  'ppdb':        { label: 'PPDB Online',        ico: '📥', muat: function () { return [['ppdb.list', {}]]; } },
  'berita':      { label: 'Berita & Agenda',    ico: '📰', muat: function () { return [['berita.list', {}]]; } },
  'wa-notif':    { label: 'WA & Notifikasi',    ico: '💬', muat: function () { return [['notif.config', {}], ['wa.blastList', {}], ['notif.queue', {}]]; } },
  'crm':         { label: 'CRM Kontak',         ico: '📇', muat: function () { return [['crm.stats', {}], ['crm.list', {}]]; } },
  'migrasi':     { label: 'Migrasi Database',   ico: '🔄', muat: function () { return []; } },
  'pengguna':    { label: 'Pengguna & Peran',   ico: '🔐', muat: function () { return [['users.list', {}]]; } },
  'pengaturan':  { label: 'Pengaturan',         ico: '⚙️', muat: function () { return [['settings.list', {}]]; } }
};

function buildSidebarMenu(boot) {
  var nav = document.getElementById('sidebar-nav');
  var bnav = document.getElementById('mobile-bottom-nav');
  var menu = boot.menu || ['dashboard'];
  var badges = boot.badge || {};

  nav.innerHTML = menu.map(function (id) {
    var m = MENU_META[id]; if (!m) return '';
    var bVal = badges[id] ? '<span class="nav-badge">' + badges[id] + '</span>' : '';
    return '<button type="button" class="nav-item" data-page="' + id + '" onclick="Router.go(\'' + id + '\')">' +
      '<span class="nav-ico">' + m.ico + '</span><span>' + m.label + '</span>' + bVal + '</button>';
  }).join('');

  bnav.innerHTML = menu.slice(0, 4).map(function (id) {
    var m = MENU_META[id]; if (!m) return '';
    return '<button type="button" class="bnav-btn" data-page="' + id + '" onclick="Router.go(\'' + id + '\')">' +
      '<span>' + m.ico + '</span><span>' + m.label.split(' ')[0] + '</span></button>';
  }).join('');
}

function prefetchPeran(menu) {
  var list = (menu || []).slice(0, 5).reduce(function (acc, id) {
    var m = MENU_META[id];
    return m && m.muat ? acc.concat(m.muat()) : acc;
  }, []);
  Data.prefetch(list, false);
}

// Intent prefetch saat hover/touch di menu sidebar
var _niatLast = {};
['mouseover', 'touchstart'].forEach(function (ev) {
  document.addEventListener(ev, function (e) {
    var btn = e.target.closest && e.target.closest('.nav-item[data-page]');
    if (!btn) return;
    var id = btn.getAttribute('data-page'), m = MENU_META[id];
    if (!m || !m.muat || Date.now() - (_niatLast[id] || 0) < 30000) return;
    _niatLast[id] = Date.now();
    Data.prefetch(m.muat(), true);
  }, { passive: true });
});

var Router = {
  current: null, seq: 0,
  go: function (pageId, paksa) {
    this.current = pageId;
    var seq = ++this.seq;
    var m = MENU_META[pageId];
    if (!m) return;
    document.getElementById('page-title').textContent = m.label;
    document.querySelectorAll('[data-page]').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-page') === pageId);
    });
    document.getElementById('app-sidebar').classList.remove('open');
    document.getElementById('sidebar-backdrop').classList.add('hidden');

    var calls = m.muat();
    var container = document.getElementById('internal-content');
    if (paksa) container.classList.add('dimmed');

    Promise.all(calls.map(function (c) { return Q(c[0], c[1], { paksa: !!paksa }); }))
      .then(function (results) {
        if (seq !== Router.seq) return;
        container.classList.remove('dimmed');
        renderInternalPage(pageId, results);
      })
      .catch(function (err) {
        container.classList.remove('dimmed');
        showToast(err.message, 'danger');
      });
  },
  segarkanDiam: debounce(function () {
    if (Router.current && !document.getElementById('view-internal').classList.contains('hidden')) {
      Router.go(Router.current, false);
    }
  }, 150)
};

function refreshCurrentPage() {
  if (Router.current) Router.go(Router.current, true);
}

// ============================================================================
// 6. RENDERER HALAMAN INTERNAL
// ============================================================================

function renderInternalPage(pageId, res) {
  var el = document.getElementById('internal-content');
  switch (pageId) {
    case 'dashboard':   el.innerHTML = renderDashboard(res[0]); break;
    case 'siswa':       el.innerHTML = renderSiswa(res[0]); break;
    case 'kartu-siswa': el.innerHTML = renderKartuSiswa(res[0]); break;
    case 'kartu-ujian': el.innerHTML = renderKartuUjian(res[0], res[1]); break;
    case 'tagihan':     el.innerHTML = renderTagihan(res[0], res[1], res[2]); break;
    case 'kas':         el.innerHTML = renderKas(res[0]); break;
    case 'presensi':    el.innerHTML = renderPresensi(res[0], res[1]); break;
    case 'honor':       el.innerHTML = renderHonor(res[0], res[1], res[2]); break;
    case 'ppdb':        el.innerHTML = renderPpdbAdmin(res[0]); break;
    case 'berita':      el.innerHTML = renderBeritaAdmin(res[0]); break;
    case 'wa-notif':    el.innerHTML = renderWaNotif(res[0], res[1], res[2]); break;
    case 'crm':         el.innerHTML = renderCrm(res[0], res[1]); break;
    case 'migrasi':     el.innerHTML = renderMigrasi(); break;
    case 'pengguna':    el.innerHTML = renderPengguna(res[0]); break;
    case 'pengaturan':  el.innerHTML = renderPengaturan(res[0]); break;
  }
}

// --- 6.1 DASHBOARD + SVG CHARTS + AI INSIGHTS ---
function renderDashboard(d) {
  var k = d.kpi || {};
  var kd = d.kelasDist || { 'Kelas X': 0, 'Kelas XI': 0, 'Kelas XII': 0 };
  var totalK = (kd['Kelas X'] + kd['Kelas XI'] + kd['Kelas XII']) || 1;
  var pX = Math.round(kd['Kelas X'] / totalK * 100);
  var pXI = Math.round(kd['Kelas XI'] / totalK * 100);

  return '<div class="kpi-grid">' +
    '<div class="kpi-card"><div class="kpi-label">Total Siswa Aktif</div><div class="kpi-val">' + k.totalSiswa + '</div><div class="kpi-sub">Buku Induk Terverifikasi</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Total Guru</div><div class="kpi-val">' + k.totalGuru + '</div><div class="kpi-sub">' + (d.presensiHariIni || 0) + ' hadir hari ini</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Total Tagihan</div><div class="kpi-val">' + rp(k.totalTagihan) + '</div><div class="kpi-sub">Akumulasi aktif</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Pembayaran Masuk</div><div class="kpi-val text-success">' + rp(k.pembayaranMasuk) + '</div><div class="kpi-sub">Terkumpul lunas</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Tunggakan</div><div class="kpi-val text-danger">' + rp(k.tunggakan) + '</div><div class="kpi-sub">' + (k.belumLunasCount || 0) + ' tagihan belum lunas</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Pendaftar PPDB</div><div class="kpi-val">' + k.pendaftarPpdb + '</div><div class="kpi-sub">' + (k.ppdbMenunggu || 0) + ' menunggu verifikasi</div></div>' +
  '</div>' +

  '<div class="insight-box"><h3>🤖 Analisis Cerdas SIMAD</h3><ul>' +
    (d.insights || []).map(function (i) { return '<li>' + esc(i) + '</li>'; }).join('') +
  '</ul></div>' +

  '<div class="charts-grid">' +
    '<div class="card"><h3 class="card-title">Tren Pembayaran (6 Bulan)</h3>' +
      '<svg viewBox="0 0 300 120" class="w-full"><polyline fill="none" stroke="#102A52" stroke-width="3" points="15,95 70,80 125,85 180,55 235,40 285,22"/><circle cx="15" cy="95" r="4" fill="#F5A623"/><circle cx="70" cy="80" r="4" fill="#F5A623"/><circle cx="125" cy="85" r="4" fill="#F5A623"/><circle cx="180" cy="55" r="4" fill="#F5A623"/><circle cx="235" cy="40" r="4" fill="#F5A623"/><circle cx="285" cy="22" r="4" fill="#10B981"/></svg>' +
    '</div>' +
    '<div class="card"><h3 class="card-title">Kehadiran Guru Mingguan</h3>' +
      '<svg viewBox="0 0 300 120" class="w-full">' +
        '<rect x="20" y="25" width="28" height="80" rx="6" fill="#102A52"/><rect x="65" y="18" width="28" height="87" rx="6" fill="#102A52"/><rect x="110" y="30" width="28" height="75" rx="6" fill="#102A52"/><rect x="155" y="42" width="28" height="63" rx="6" fill="#1E40AF"/><rect x="200" y="20" width="28" height="85" rx="6" fill="#F5A623"/><rect x="245" y="35" width="28" height="70" rx="6" fill="#102A52"/>' +
      '</svg>' +
    '</div>' +
    '<div class="card"><h3 class="card-title">Distribusi Siswa per Kelas</h3>' +
      '<div class="flex-gap" style="justify-content:space-around">' +
        '<svg width="110" height="110" viewBox="0 0 36 36"><circle cx="18" cy="18" r="15.9" fill="none" stroke="#E5E7EB" stroke-width="4"/><circle cx="18" cy="18" r="15.9" fill="none" stroke="#102A52" stroke-width="4" stroke-dasharray="' + pX + ' ' + (100 - pX) + '" stroke-dashoffset="25"/><circle cx="18" cy="18" r="15.9" fill="none" stroke="#F5A623" stroke-width="4" stroke-dasharray="' + pXI + ' ' + (100 - pXI) + '" stroke-dashoffset="' + (25 - pX) + '"/></svg>' +
        '<div><div>● Kelas X: <strong>' + kd['Kelas X'] + '</strong></div><div>● Kelas XI: <strong>' + kd['Kelas XI'] + '</strong></div><div>● Kelas XII: <strong>' + kd['Kelas XII'] + '</strong></div></div>' +
      '</div>' +
    '</div>' +
  '</div>' +

  '<div class="charts-grid">' +
    '<div class="card"><h3 class="card-title">Pembayaran Terbaru</h3><div class="table-wrap"><table><thead><tr><th>Siswa</th><th>Nominal</th><th>Status</th></tr></thead><tbody>' +
      ((d.pembayaranTerbaru || []).map(function (p) {
        return '<tr><td>' + esc(p.NamaSiswa) + '</td><td>' + rp(p.Jumlah) + '</td><td><span class="badge badge-success">' + esc(p.Status) + '</span></td></tr>';
      }).join('') || '<tr><td colspan="3" class="text-muted">Belum ada transaksi.</td></tr>') +
    '</tbody></table></div></div>' +
    '<div class="card"><h3 class="card-title">Pendaftar PPDB Terbaru</h3><div class="table-wrap"><table><thead><tr><th>Calon Siswa</th><th>Jalur</th><th>Status</th></tr></thead><tbody>' +
      ((d.ppdbTerbaru || []).map(function (p) {
        var c = p.Status === 'Diterima' ? 'badge-success' : 'badge-warning';
        return '<tr><td>' + esc(p.Nama) + '</td><td>' + esc(p.Jalur) + '</td><td><span class="badge ' + c + '">' + esc(p.Status) + '</span></td></tr>';
      }).join('') || '<tr><td colspan="3" class="text-muted">Belum ada pendaftar.</td></tr>') +
    '</tbody></table></div></div>' +
  '</div>';
}

// --- 6.2 BUKU INDUK SISWA & IMPOR RDM ---
function renderSiswa(rows) {
  window._siswaRows = rows || [];
  return '<div class="toolbar">' +
    '<div class="toolbar-filters">' +
      '<input type="text" id="filter-siswa-q" placeholder="Cari nama / NISN..." oninput="filterSiswaTable()">' +
      '<select id="filter-siswa-kelas" onchange="filterSiswaTable()"><option value="">Semua Kelas</option><option>X A</option><option>XI IPA 1</option><option>XI IPS 1</option><option>XII IPA 1</option></select>' +
    '</div>' +
    '<div class="flex-gap">' +
      '<button type="button" class="btn btn-outline btn-sm" onclick="openImporRdmModal()">⬆ Impor CSV/RDM</button>' +
      '<button type="button" class="btn btn-outline btn-sm" onclick="exportSiswaCsv()">⬇ Ekspor CSV</button>' +
      '<button type="button" class="btn btn-primary btn-sm" onclick="openSiswaForm()">+ Tambah Siswa</button>' +
    '</div>' +
  '</div>' +
  '<div class="table-wrap"><table><thead><tr><th>NISN</th><th>Nama Lengkap</th><th>L/P</th><th>Kelas</th><th>Wali &amp; WA</th><th>Status</th><th>Aksi</th></tr></thead><tbody id="tbody-siswa">' +
    buildSiswaRowsHtml(rows) +
  '</tbody></table></div>';
}

function buildSiswaRowsHtml(rows) {
  return (rows || []).map(function (s) {
    return '<tr><td><code>' + esc(s.NISN) + '</code></td><td><strong>' + esc(s.Nama) + '</strong><br><small class="text-muted">NIS: ' + esc(s.NIS) + '</small></td>' +
      '<td>' + esc(s.JK) + '</td><td>' + esc(s.Kelas) + '</td>' +
      '<td>' + esc(s.NamaWali) + '<br><small class="text-muted">' + esc(s.NoWAWali) + '</small></td>' +
      '<td><span class="badge badge-success">' + esc(s.Status) + '</span></td>' +
      '<td><div class="flex-gap"><button type="button" class="btn btn-outline btn-sm" onclick="openSiswaForm(\'' + esc(s.ID) + '\')">Edit</button>' +
      '<button type="button" class="btn btn-danger btn-sm" onclick="hapusSiswa(\'' + esc(s.ID) + '\')">Hapus</button></div></td></tr>';
  }).join('') || '<tr><td colspan="7" class="text-muted">Tidak ada data siswa.</td></tr>';
}

function filterSiswaTable() {
  var q = (document.getElementById('filter-siswa-q').value || '').toLowerCase();
  var kls = document.getElementById('filter-siswa-kelas').value;
  var filtered = (window._siswaRows || []).filter(function (s) {
    if (kls && s.Kelas !== kls) return false;
    if (q && s.Nama.toLowerCase().indexOf(q) === -1 && String(s.NISN).indexOf(q) === -1) return false;
    return true;
  });
  document.getElementById('tbody-siswa').innerHTML = buildSiswaRowsHtml(filtered);
}

function openSiswaForm(id) {
  var s = id ? (window._siswaRows || []).find(function (x) { return x.ID === id; }) : {};
  s = s || {};
  openModal(id ? 'Edit Data Siswa' : 'Tambah Siswa Baru',
    '<form id="form-siswa" onsubmit="saveSiswa(event)" class="form-grid">' +
      '<input type="hidden" id="sw-id" value="' + esc(s.ID || '') + '">' +
      '<div><label>NISN *</label><input id="sw-nisn" required value="' + esc(s.NISN || '') + '"></div>' +
      '<div><label>NIS</label><input id="sw-nis" value="' + esc(s.NIS || '') + '"></div>' +
      '<div><label>Nama Lengkap *</label><input id="sw-nama" required value="' + esc(s.Nama || '') + '"></div>' +
      '<div><label>Jenis Kelamin</label><select id="sw-jk"><option value="L"' + (s.JK === 'L' ? ' selected' : '') + '>Laki-laki</option><option value="P"' + (s.JK === 'P' ? ' selected' : '') + '>Perempuan</option></select></div>' +
      '<div><label>Kelas</label><input id="sw-kelas" value="' + esc(s.Kelas || 'X A') + '"></div>' +
      '<div><label>Nama Wali</label><input id="sw-wali" value="' + esc(s.NamaWali || '') + '"></div>' +
      '<div><label>No. WA Wali</label><input id="sw-wa" value="' + esc(s.NoWAWali || '') + '"></div>' +
      '<div><label>Status</label><select id="sw-status"><option value="Aktif">Aktif</option><option value="Lulus">Lulus</option><option value="Pindah">Pindah</option></select></div>' +
    '</form>',
    '<button type="button" class="btn btn-outline" onclick="closeModal()">Batal</button>' +
    '<button type="submit" form="form-siswa" class="btn btn-primary">Simpan</button>');
}

function saveSiswa(e) {
  e.preventDefault();
  T('siswa.save', {
    ID: document.getElementById('sw-id').value,
    NISN: document.getElementById('sw-nisn').value,
    NIS: document.getElementById('sw-nis').value,
    Nama: document.getElementById('sw-nama').value,
    JK: document.getElementById('sw-jk').value,
    Kelas: document.getElementById('sw-kelas').value,
    NamaWali: document.getElementById('sw-wali').value,
    NoWAWali: document.getElementById('sw-wa').value,
    Status: document.getElementById('sw-status').value
  }, { sesudah: [['siswa.list', {}]] }).then(function (r) {
    closeModal(); showToast(r.message, 'success'); Router.go('siswa');
  }).catch(function (err) { showToast(err.message, 'danger'); });
}

function hapusSiswa(id) {
  if (!confirm('Hapus siswa ini dari Buku Induk?')) return;
  T('siswa.delete', { ID: id }, { sesudah: [['siswa.list', {}]] })
    .then(function (r) { showToast(r.message, 'success'); Router.go('siswa'); })
    .catch(function (err) { showToast(err.message, 'danger'); });
}

function openImporRdmModal() {
  openModal('Impor Data Siswa RDM (CSV)',
    '<p class="text-muted mb-3">Unggah file CSV ekspor RDM dengan kolom: <code>NISN,NIS,Nama,JK,Kelas,NamaWali,NoWAWali</code>. Sistem mencocokkan otomatis lewat NISN.</p>' +
    '<input type="file" id="rdm-file" accept=".csv,.txt" onchange="previewRdmCsv(this)">' +
    '<div id="rdm-preview" class="mt-4"></div>',
    '<button type="button" class="btn btn-outline" onclick="closeModal()">Tutup</button>' +
    '<button type="button" class="btn btn-primary" id="btn-run-rdm" disabled onclick="executeRdmImport()">Impor Sekarang</button>');
}

function previewRdmCsv(input) {
  var file = input.files && input.files[0]; if (!file) return;
  var reader = new FileReader();
  reader.onload = function (ev) {
    var lines = ev.target.result.split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return showToast('File CSV kosong.', 'warning');
    var hdr = lines[0].split(',').map(function (h) { return h.trim(); });
    window._rdmParsed = lines.slice(1).map(function (l) {
      var cols = l.split(','), obj = {};
      hdr.forEach(function (h, i) { obj[h] = (cols[i] || '').trim(); });
      return obj;
    });
    document.getElementById('rdm-preview').innerHTML = '<div class="badge badge-navy">' + window._rdmParsed.length + ' baris siap diimpor</div>';
    document.getElementById('btn-run-rdm').disabled = false;
  };
  reader.readAsText(file);
}

function executeRdmImport() {
  T('siswa.importRdm', { rows: window._rdmParsed || [] }, { sesudah: [['siswa.list', {}]] })
    .then(function (r) { closeModal(); showToast(r.message, 'success'); Router.go('siswa'); })
    .catch(function (err) { showToast(err.message, 'danger'); });
}

function exportSiswaCsv() {
  var rows = window._siswaRows || [];
  var csv = 'NISN,NIS,Nama,JK,Kelas,NamaWali,NoWAWali,Status\n' +
    rows.map(function (s) { return [s.NISN, s.NIS, '"' + s.Nama + '"', s.JK, s.Kelas, '"' + s.NamaWali + '"', s.NoWAWali, s.Status].join(','); }).join('\n');
  downloadText('buku-induk-simad.csv', csv);
}

function downloadText(filename, content) {
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8;' }));
  a.download = filename; a.click();
}

// --- 6.3 KARTU SISWA & KARTU UJIAN ---
function renderKartuSiswa(siswaList) {
  window._kartuSiswa = siswaList || [];
  return '<div class="toolbar"><div class="flex-gap">' +
    '<label class="btn btn-outline btn-sm" style="margin:0;cursor:pointer">🎨 Unggah Desain Latar (PNG)<input type="file" accept="image/*" hidden onchange="setKartuBg(this)"></label>' +
    '<button type="button" class="btn btn-primary btn-sm" onclick="window.print()">🖨️ Cetak Massal PDF</button>' +
  '</div></div>' +
  '<div class="grid-3">' +
    (siswaList || []).slice(0, 12).map(function (s) {
      return '<div class="id-card-preview">' +
        '<div style="display:flex;justify-content:space-between;align-items:center">' +
          '<div><strong style="color:#F5A623">KARTU PELAJAR SIMAD</strong><br><small style="opacity:0.8">Madrasah Aliyah Negeri Unggulan</small></div>' +
          '<div style="background:#fff;color:#001536;padding:4px 6px;border-radius:6px;font-size:10px;font-weight:700">QR:' + esc(s.NISN) + '</div>' +
        '</div>' +
        '<div style="margin-top:1rem">' +
          '<div style="font-size:1.05rem;font-weight:700">' + esc(s.Nama) + '</div>' +
          '<div style="font-size:0.8rem;opacity:0.9">NISN: ' + esc(s.NISN) + ' · Kelas: ' + esc(s.Kelas) + '</div>' +
        '</div>' +
      '</div>';
    }).join('') +
  '</div>';
}

function setKartuBg(input) {
  var f = input.files && input.files[0]; if (!f) return;
  var r = new FileReader();
  r.onload = function (ev) {
    document.querySelectorAll('.id-card-preview').forEach(function (el) {
      el.style.backgroundImage = 'url(' + ev.target.result + ')';
    });
    showToast('Desain latar kartu diterapkan!', 'success');
  };
  r.readAsDataURL(f);
}

function renderKartuUjian(ujianData, siswaList) {
  var jadwal = (ujianData && ujianData.jadwal) || [];
  return '<div class="toolbar">' +
    '<button type="button" class="btn btn-primary btn-sm" onclick="openUjianForm()">+ Tambah Jadwal Ujian</button>' +
    '<button type="button" class="btn btn-outline btn-sm" onclick="window.print()">🖨️ Cetak Kartu Ujian</button>' +
  '</div>' +
  '<div class="card mb-3"><h3 class="card-title">Jadwal Ujian Madrasah</h3><div class="table-wrap"><table><thead><tr><th>Mapel</th><th>Kelas</th><th>Tanggal &amp; Jam</th><th>Ruang</th></tr></thead><tbody>' +
    (jadwal.map(function (j) { return '<tr><td><strong>' + esc(j.Mapel) + '</strong></td><td>' + esc(j.Kelas) + '</td><td>' + esc(j.Tanggal) + ' · ' + esc(j.Jam) + '</td><td>' + esc(j.Ruang) + '</td></tr>'; }).join('') || '<tr><td colspan="4" class="text-muted">Belum ada jadwal ujian.</td></tr>') +
  '</tbody></table></div></div>' +
  '<div class="grid-3">' +
    (siswaList || []).slice(0, 6).map(function (s, i) {
      return '<div class="card" style="border:2px solid #102A52">' +
        '<div style="display:flex;justify-content:space-between"><strong>KARTU PESERTA UJIAN</strong><span class="badge badge-navy">No. ' + (i + 1) + '</span></div>' +
        '<hr style="margin:0.5rem 0;border:none;border-top:1px solid var(--border)">' +
        '<div><strong>' + esc(s.Nama) + '</strong></div>' +
        '<small class="text-muted">NISN: ' + esc(s.NISN) + ' · Kelas: ' + esc(s.Kelas) + ' · Ruang 01</small>' +
      '</div>';
    }).join('') +
  '</div>';
}

function openUjianForm() {
  openModal('Tambah Jadwal Ujian',
    '<form id="form-ujian" onsubmit="saveUjian(event)" class="form-grid">' +
      '<div><label>Mata Pelajaran *</label><input id="uj-mapel" required></div>' +
      '<div><label>Kelas *</label><input id="uj-kelas" required value="XI IPA 1"></div>' +
      '<div><label>Tanggal *</label><input type="date" id="uj-tgl" required></div>' +
      '<div><label>Jam *</label><input id="uj-jam" required value="07:30 - 09:30"></div>' +
      '<div><label>Ruang</label><input id="uj-ruang" value="Ruang 01"></div>' +
    '</form>',
    '<button type="button" class="btn btn-outline" onclick="closeModal()">Batal</button><button type="submit" form="form-ujian" class="btn btn-primary">Simpan</button>');
}
function saveUjian(e) {
  e.preventDefault();
  T('ujian.save', {
    Mapel: document.getElementById('uj-mapel').value, Kelas: document.getElementById('uj-kelas').value,
    Tanggal: document.getElementById('uj-tgl').value, Jam: document.getElementById('uj-jam').value,
    Ruang: document.getElementById('uj-ruang').value
  }, { sesudah: [['ujian.list', {}]] }).then(function (r) { closeModal(); showToast(r.message, 'success'); Router.go('kartu-ujian'); });
}

// --- 6.4 TAGIHAN & PEMBAYARAN (gas-tagihan-pembayaran) ---
function renderTagihan(tgData, pendingList, siswaList) {
  var rows = (tgData && tgData.tagihan) || [];
  window._tgRows = rows;
  window._tgPending = pendingList || [];
  var total = 0, lunas = 0, belum = 0;
  rows.forEach(function (t) {
    total += Number(t.Jumlah || 0);
    if (t.Status === 'Lunas') lunas += Number(t.Jumlah || 0);
    else if (t.Status === 'Belum Bayar') belum += Number(t.Jumlah || 0);
  });

  return '<div class="kpi-grid">' +
    '<div class="kpi-card"><div class="kpi-label">Total Tagihan</div><div class="kpi-val">' + rp(total) + '</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Sudah Lunas</div><div class="kpi-val text-success">' + rp(lunas) + '</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Tunggakan</div><div class="kpi-val text-danger">' + rp(belum) + '</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Antrean Verifikasi</div><div class="kpi-val text-gold">' + (pendingList || []).length + ' Bukti</div></div>' +
  '</div>' +
  '<div class="toolbar">' +
    '<div class="toolbar-filters"><input id="tg-cari" placeholder="Cari siswa / bulan..." oninput="filterTagihan()"></div>' +
    '<div class="flex-gap">' +
      '<button type="button" class="btn btn-outline btn-sm" onclick="runReminderWa()">💬 Kirim Pengingat WA</button>' +
      '<button type="button" class="btn btn-outline btn-sm" onclick="openPendingModal()">🧾 Verifikasi Bukti (' + (pendingList || []).length + ')</button>' +
      '<button type="button" class="btn btn-primary btn-sm" onclick="openTerbitTagihanModal()">+ Terbitkan Tagihan</button>' +
    '</div>' +
  '</div>' +
  '<div class="table-wrap"><table><thead><tr><th>Siswa</th><th>Tagihan</th><th>Nominal</th><th>Jatuh Tempo</th><th>Status</th><th>Aksi</th></tr></thead><tbody id="tbody-tagihan">' +
    buildTagihanRowsHtml(rows) +
  '</tbody></table></div>';
}

function buildTagihanRowsHtml(rows) {
  return (rows || []).map(function (t) {
    var badge = t.Status === 'Lunas' ? 'badge-success' : (t.Status === 'Menunggu Verifikasi' ? 'badge-navy' : 'badge-warning');
    var aksi = t.Status === 'Lunas'
      ? '<button type="button" class="btn btn-outline btn-sm" onclick="openKwitansi(\'' + esc(t.TagihanID) + '\')">🧾 Kwitansi</button>'
      : '<div class="flex-gap"><button type="button" class="btn btn-primary btn-sm" onclick="bayarTunai(\'' + esc(t.TagihanID) + '\')">Bayar</button>' +
        '<button type="button" class="btn btn-danger btn-sm" onclick="batalTagihan(\'' + esc(t.TagihanID) + '\')">Batal</button></div>';
    return '<tr><td><strong>' + esc(t.NamaSiswa) + '</strong><br><small class="text-muted">' + esc(t.Kelas) + '</small></td>' +
      '<td>' + esc(t.NamaTagihan) + '</td><td>' + rp(t.Jumlah) + '</td><td>' + esc(t.JatuhTempo) + '</td>' +
      '<td><span class="badge ' + badge + '">' + esc(t.Status) + '</span></td><td>' + aksi + '</td></tr>';
  }).join('') || '<tr><td colspan="6" class="text-muted">Belum ada tagihan.</td></tr>';
}

function filterTagihan() {
  var q = (document.getElementById('tg-cari').value || '').toLowerCase();
  var f = (window._tgRows || []).filter(function (t) {
    return t.NamaSiswa.toLowerCase().indexOf(q) > -1 || t.NamaTagihan.toLowerCase().indexOf(q) > -1;
  });
  document.getElementById('tbody-tagihan').innerHTML = buildTagihanRowsHtml(f);
}

function openTerbitTagihanModal() {
  var ym = new Date().toISOString().slice(0, 7);
  openModal('Terbitkan Tagihan Massal',
    '<form id="form-terbit" onsubmit="submitTerbit(event)" class="form-grid">' +
      '<div><label>Nama Tagihan *</label><input id="tb-nama" required value="Infak Bulanan"></div>' +
      '<div><label>Nominal (Rp) *</label><input type="number" id="tb-nom" required value="350000"></div>' +
      '<div><label>Periode (pisahkan koma untuk multi-bulan)</label><input id="tb-bulan" required value="' + ym + '"></div>' +
      '<div><label>Filter Kelas (kosongkan = semua)</label><input id="tb-kelas" placeholder="Contoh: XI IPA 1"></div>' +
      '<div><label>Jatuh Tempo</label><input type="date" id="tb-jt" value="' + ym + '-20"></div>' +
    '</form>',
    '<button type="button" class="btn btn-outline" onclick="closeModal()">Batal</button><button type="submit" form="form-terbit" class="btn btn-primary">Terbitkan</button>');
}

function submitTerbit(e) {
  e.preventDefault();
  var bulanList = document.getElementById('tb-bulan').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  T('billing.genBatch', {
    NamaTagihan: document.getElementById('tb-nama').value,
    Nominal: Number(document.getElementById('tb-nom').value),
    BulanList: bulanList,
    Kelas: document.getElementById('tb-kelas').value,
    JatuhTempo: document.getElementById('tb-jt').value
  }, { sesudah: [['billing.list', {}]] }).then(function (r) {
    closeModal(); showToast(r.message, 'success'); Router.go('tagihan');
  }).catch(function (err) { showToast(err.message, 'danger'); });
}

function bayarTunai(tid) {
  if (!confirm('Catat pembayaran lunas tunai untuk tagihan ini?')) return;
  T('billing.submitProof', { TagihanID: tid, Metode: 'Tunai' }, { sesudah: [['billing.list', {}]] })
    .then(function (r) { showToast(r.message, 'success'); Router.go('tagihan'); })
    .catch(function (err) { showToast(err.message, 'danger'); });
}

function batalTagihan(tid) {
  if (!confirm('Batalkan tagihan ini?')) return;
  T('billing.cancel', { TagihanID: tid }, { sesudah: [['billing.list', {}]] })
    .then(function (r) { showToast(r.message, 'success'); Router.go('tagihan'); })
    .catch(function (err) { showToast(err.message, 'danger'); });
}

function openPendingModal() {
  var list = window._tgPending || [];
  openModal('Antrean Verifikasi Pembayaran',
    list.length ? list.map(function (g) {
      return '<div class="card mb-3"><div class="flex-gap" style="justify-content:space-between"><strong>' + esc(g.NamaSiswa) + '</strong><strong>' + rp(g.Total) + '</strong></div>' +
        '<small class="text-muted">' + esc(g.Metode) + ' · ' + esc(g.TanggalBayar) + ' · ' + g.Items.length + ' tagihan</small>' +
        '<div class="flex-gap mt-2"><button type="button" class="btn btn-success btn-sm" onclick="verifyPay(\'' + esc(g.GrupBayar) + '\',\'terima\')">✓ Terima Semua</button>' +
        '<button type="button" class="btn btn-danger btn-sm" onclick="verifyPay(\'' + esc(g.GrupBayar) + '\',\'tolak\')">✕ Tolak</button></div></div>';
    }).join('') : '<p class="text-muted">Tidak ada bukti pembayaran yang menunggu verifikasi.</p>',
    '<button type="button" class="btn btn-outline" onclick="closeModal()">Tutup</button>');
}

function verifyPay(grup, aksi) {
  T('billing.verifyPayment', { GrupBayar: grup, aksi: aksi }, { sesudah: [['billing.list', {}], ['billing.pending', {}]] })
    .then(function (r) { closeModal(); showToast(r.message, 'success'); Router.go('tagihan'); })
    .catch(function (err) { showToast(err.message, 'danger'); });
}

function openKwitansi(tid) {
  T('billing.receipt', { TagihanID: tid }).then(function (d) {
    var total = d.items.reduce(function (a, b) { return a + b.jumlah; }, 0);
    openModal('Kwitansi Resmi — ' + d.noKwitansi,
      '<div id="print-kwitansi" style="border:2px solid #102A52;border-radius:12px;padding:1.25rem">' +
        '<div style="display:flex;justify-content:space-between;align-items:center"><div><strong style="font-size:1.1rem;color:#102A52">' + esc(d.institusi) + '</strong><br><small>Kwitansi Pembayaran Digital</small></div>' +
        '<div class="badge badge-navy">' + esc(d.noKwitansi) + '</div></div><hr style="margin:0.75rem 0">' +
        '<p>Diterima dari: <strong>' + esc(d.namaSiswa) + '</strong><br>Tanggal: ' + esc(d.tanggalBayar) + ' · Metode: ' + esc(d.metode) + '</p>' +
        '<table class="mt-2"><thead><tr><th>Keterangan</th><th>Nominal</th></tr></thead><tbody>' +
          d.items.map(function (i) { return '<tr><td>' + esc(i.nama) + '</td><td>' + rp(i.jumlah) + '</td></tr>'; }).join('') +
        '<tr><th>Total</th><th>' + rp(total) + '</th></tr></tbody></table>' +
        '<p class="mt-4 text-muted" style="font-size:0.75rem">Kode Verifikasi QR HMAC: <code>' + esc(d.qrKode) + '</code></p>' +
      '</div>',
      '<button type="button" class="btn btn-outline" onclick="closeModal()">Tutup</button>' +
      '<button type="button" class="btn btn-primary" onclick="window.print()">🖨️ Cetak / Simpan PDF</button>');
  }).catch(function (err) { showToast(err.message, 'danger'); });
}

function runReminderWa() {
  T('reminder.run', {}).then(function (r) { showToast(r.message, 'success'); }).catch(function (err) { showToast(err.message, 'danger'); });
}

// --- 6.5 KAS UMUM ---
function renderKas(rows) {
  var masuk = 0, keluar = 0;
  (rows || []).forEach(function (r) { masuk += Number(r.Pemasukan || 0); keluar += Number(r.Pengeluaran || 0); });
  return '<div class="kpi-grid">' +
    '<div class="kpi-card"><div class="kpi-label">Total Pemasukan</div><div class="kpi-val text-success">' + rp(masuk) + '</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Total Pengeluaran</div><div class="kpi-val text-danger">' + rp(keluar) + '</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Saldo Kas</div><div class="kpi-val">' + rp(masuk - keluar) + '</div></div>' +
  '</div>' +
  '<div class="toolbar"><span></span><button type="button" class="btn btn-primary btn-sm" onclick="openKasForm()">+ Catat Transaksi Kas</button></div>' +
  '<div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Kategori</th><th>Keterangan</th><th>Masuk</th><th>Keluar</th></tr></thead><tbody>' +
    ((rows || []).map(function (r) {
      return '<tr><td>' + esc(r.Tanggal) + '</td><td>' + esc(r.Kategori) + '</td><td>' + esc(r.Keterangan) + '</td>' +
        '<td class="text-success">' + (r.Pemasukan ? rp(r.Pemasukan) : '-') + '</td><td class="text-danger">' + (r.Pengeluaran ? rp(r.Pengeluaran) : '-') + '</td></tr>';
    }).join('') || '<tr><td colspan="5" class="text-muted">Belum ada catatan kas.</td></tr>') +
  '</tbody></table></div>';
}

function openKasForm() {
  openModal('Catat Transaksi Kas Umum',
    '<form id="form-kas" onsubmit="saveKas(event)" class="form-grid">' +
      '<div><label>Jenis</label><select id="ks-jenis"><option value="Pemasukan">Pemasukan</option><option value="Pengeluaran">Pengeluaran</option></select></div>' +
      '<div><label>Kategori</label><input id="ks-kat" value="Operasional" required></div>' +
      '<div><label>Nominal (Rp) *</label><input type="number" id="ks-nom" required></div>' +
      '<div><label>Keterangan *</label><input id="ks-ket" required></div>' +
    '</form>',
    '<button type="button" class="btn btn-outline" onclick="closeModal()">Batal</button><button type="submit" form="form-kas" class="btn btn-primary">Simpan</button>');
}
function saveKas(e) {
  e.preventDefault();
  T('kas.save', { Jenis: document.getElementById('ks-jenis').value, Kategori: document.getElementById('ks-kat').value, Nominal: Number(document.getElementById('ks-nom').value), Keterangan: document.getElementById('ks-ket').value }, { sesudah: [['kas.list', {}]] })
    .then(function (r) { closeModal(); showToast(r.message, 'success'); Router.go('kas'); });
}

// --- 6.6 PRESENSI GURU & HONOR ---
function renderPresensi(jadwal, rekap) {
  var hariList = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  var hariIni = hariList[new Date().getDay()];
  var jHariIni = (jadwal || []).filter(function (j) { return j.Hari === hariIni; });

  return '<div class="card mb-3"><h3 class="card-title">Jadwal Mengajar Hari Ini (' + hariIni + ')</h3>' +
    (jHariIni.length ? '<div class="grid-3">' + jHariIni.map(function (j) {
      return '<div class="card" style="background:var(--surface-muted)"><strong>' + esc(j.Mapel) + '</strong><br><small class="text-muted">' + esc(j.NamaGuru) + ' · ' + esc(j.Kelas) + ' · ' + esc(j.JamMulai) + '-' + esc(j.JamSelesai) + '</small>' +
        '<div class="flex-gap mt-2"><button type="button" class="btn btn-success btn-sm" onclick="catatPresensi(\'' + esc(j.ID) + '\',\'Hadir\')">✓ Hadir</button>' +
        '<button type="button" class="btn btn-outline btn-sm" onclick="catatPresensi(\'' + esc(j.ID) + '\',\'Izin\')">Izin</button></div></div>';
    }).join('') + '</div>' : '<p class="text-muted">Tidak ada jadwal mengajar pada hari ' + hariIni + '.</p>') +
  '</div>' +
  '<div class="card"><h3 class="card-title">Riwayat Presensi Terbaru</h3><div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Guru</th><th>Mapel &amp; Kelas</th><th>Jam</th><th>Status</th></tr></thead><tbody>' +
    ((rekap || []).slice(0, 20).map(function (r) {
      return '<tr><td>' + esc(r.Tanggal) + '</td><td>' + esc(r.NamaGuru) + '</td><td>' + esc(r.Mapel) + ' (' + esc(r.Kelas) + ')</td><td>' + esc(r.JamMasuk) + '</td><td><span class="badge badge-success">' + esc(r.Status) + '</span></td></tr>';
    }).join('') || '<tr><td colspan="5" class="text-muted">Belum ada presensi tercatat.</td></tr>') +
  '</tbody></table></div></div>';
}

function catatPresensi(jid, status) {
  T('presensi.catat', { JadwalID: jid, Status: status }, { sesudah: [['presensi.rekap', {}]] })
    .then(function (r) { showToast(r.message, 'success'); Router.go('presensi'); })
    .catch(function (err) { showToast(err.message, 'danger'); });
}

function renderHonor(honorList, jadwalList, guruList) {
  return '<div class="card mb-3"><h3 class="card-title">Rekap Honor Mengajar Otomatis</h3><div class="table-wrap"><table><thead><tr><th>Guru</th><th>Periode</th><th>Total Sesi</th><th>Tarif/Sesi</th><th>Total Honor</th><th>Status</th></tr></thead><tbody>' +
    ((honorList || []).map(function (h) {
      return '<tr><td><strong>' + esc(h.NamaGuru) + '</strong></td><td>' + esc(h.Periode) + '</td><td>' + h.TotalSesi + '</td><td>' + rp(h.Tarif) + '</td><td><strong>' + rp(h.TotalHonor) + '</strong></td>' +
        '<td><span class="badge ' + (h.StatusBayar === 'Dibayar' ? 'badge-success' : 'badge-warning') + '">' + esc(h.StatusBayar) + '</span></td></tr>';
    }).join('') || '<tr><td colspan="6" class="text-muted">Belum ada data honor.</td></tr>') +
  '</tbody></table></div></div>' +
  '<div class="card"><h3 class="card-title">Daftar Jadwal Mengajar</h3><div class="table-wrap"><table><thead><tr><th>Hari</th><th>Jam</th><th>Mapel</th><th>Kelas</th><th>Guru</th></tr></thead><tbody>' +
    ((jadwalList || []).map(function (j) {
      return '<tr><td>' + esc(j.Hari) + '</td><td>' + esc(j.JamMulai) + ' - ' + esc(j.JamSelesai) + '</td><td>' + esc(j.Mapel) + '</td><td>' + esc(j.Kelas) + '</td><td>' + esc(j.NamaGuru) + '</td></tr>';
    }).join('')) +
  '</tbody></table></div></div>';
}

// --- 6.7 PPDB & BERITA ADMIN ---
function renderPpdbAdmin(rows) {
  return '<div class="table-wrap"><table><thead><tr><th>No. Daftar</th><th>Calon Siswa</th><th>Asal Sekolah</th><th>Jalur</th><th>WA Wali</th><th>Status</th><th>Aksi</th></tr></thead><tbody>' +
    ((rows || []).map(function (p) {
      var b = p.Status === 'Diterima' ? 'badge-success' : (p.Status === 'Ditolak' ? 'badge-danger' : 'badge-warning');
      return '<tr><td><code>' + esc(p.NoPendaftaran) + '</code></td><td><strong>' + esc(p.Nama) + '</strong><br><small>NISN: ' + esc(p.NISN) + '</small></td>' +
        '<td>' + esc(p.AsalSekolah) + '</td><td>' + esc(p.Jalur) + '</td><td>' + esc(p.NoWAWali) + '</td>' +
        '<td><span class="badge ' + b + '">' + esc(p.Status) + '</span></td>' +
        '<td><div class="flex-gap"><button type="button" class="btn btn-success btn-sm" onclick="verifPpdb(\'' + esc(p.ID) + '\',\'Diterima\')">Terima</button>' +
        '<button type="button" class="btn btn-danger btn-sm" onclick="verifPpdb(\'' + esc(p.ID) + '\',\'Ditolak\')">Tolak</button></div></td></tr>';
    }).join('') || '<tr><td colspan="7" class="text-muted">Belum ada pendaftar.</td></tr>') +
  '</tbody></table></div>';
}

function verifPpdb(id, status) {
  T('ppdb.verify', { ID: id, Status: status, masukkanSiswa: status === 'Diterima' }, { sesudah: [['ppdb.list', {}]] })
    .then(function (r) { showToast(r.message, 'success'); Router.go('ppdb'); })
    .catch(function (err) { showToast(err.message, 'danger'); });
}

function renderBeritaAdmin(rows) {
  return '<div class="toolbar"><span></span><button type="button" class="btn btn-primary btn-sm" onclick="openBeritaForm()">+ Tulis Berita</button></div>' +
  '<div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Judul</th><th>Kategori</th><th>Status</th><th>Aksi</th></tr></thead><tbody>' +
    ((rows || []).map(function (b) {
      return '<tr><td>' + esc(b.Tanggal) + '</td><td><strong>' + esc(b.Judul) + '</strong></td><td>' + esc(b.Kategori) + '</td><td><span class="badge badge-success">' + esc(b.StatusTerbit) + '</span></td>' +
        '<td><button type="button" class="btn btn-danger btn-sm" onclick="hapusBerita(\'' + esc(b.ID) + '\')">Hapus</button></td></tr>';
    }).join('')) +
  '</tbody></table></div>';
}

function openBeritaForm() {
  openModal('Tulis Berita / Pengumuman',
    '<form id="form-berita" onsubmit="saveBerita(event)" class="form-grid">' +
      '<div class="col-span-2"><label>Judul *</label><input id="br-judul" required></div>' +
      '<div><label>Kategori</label><select id="br-kat"><option>Pengumuman</option><option>Prestasi</option><option>Kegiatan</option></select></div>' +
      '<div><label>Status</label><select id="br-status"><option>Terbit</option><option>Draft</option></select></div>' +
      '<div class="col-span-2"><label>Isi Berita *</label><textarea id="br-isi" required></textarea></div>' +
    '</form>',
    '<button type="button" class="btn btn-outline" onclick="closeModal()">Batal</button><button type="submit" form="form-berita" class="btn btn-primary">Terbitkan</button>');
}
function saveBerita(e) {
  e.preventDefault();
  T('berita.save', { Judul: document.getElementById('br-judul').value, Kategori: document.getElementById('br-kat').value, StatusTerbit: document.getElementById('br-status').value, Isi: document.getElementById('br-isi').value }, { sesudah: [['berita.list', {}]] })
    .then(function (r) { closeModal(); showToast(r.message, 'success'); Router.go('berita'); });
}
function hapusBerita(id) {
  T('berita.delete', { ID: id }, { sesudah: [['berita.list', {}]] }).then(function (r) { showToast(r.message, 'success'); Router.go('berita'); });
}

// --- 6.8 WHATSAPP & NOTIFIKASI (3 Tab) ---
function renderWaNotif(cfg, blasts, queue) {
  window._waCfg = cfg || {};
  var qRingkas = (queue && queue.ringkas) || {};
  return '<div class="tabs">' +
    '<button type="button" class="tab-btn active" onclick="switchWaTab(\'blast\', this)">📣 Blast WhatsApp</button>' +
    '<button type="button" class="tab-btn" onclick="switchWaTab(\'queue\', this)">📬 Antrean &amp; Riwayat (' + (qRingkas.antri || 0) + ')</button>' +
    '<button type="button" class="tab-btn" onclick="switchWaTab(\'config\', this)">⚙️ Konfigurasi Fonnte &amp; Matriks</button>' +
  '</div>' +
  '<div id="wa-tab-blast" class="wa-tab">' +
    '<div class="ppdb-layout">' +
      '<div class="card"><h3 class="card-title">1. Sasaran &amp; Pesan Blast</h3>' +
        '<div class="form-group"><label>Segmen Penerima (CRM)</label><div class="flex-gap"><select id="blast-segmen"><option value="">Semua Segmen CRM</option><option>Wali Siswa</option><option>Guru</option><option>Pendaftar PPDB</option></select><button type="button" class="btn btn-outline btn-sm" onclick="muatAudienceBlast()">👥 Muat Penerima</button></div></div>' +
        '<div id="blast-audience-info" class="text-muted mb-3">Klik "Muat Penerima" untuk mengambil kontak valid dari CRM.</div>' +
        '<div class="form-group"><label>Judul Blast</label><input id="blast-judul" value="Pengumuman Madrasah"></div>' +
        '<div class="form-group"><label>Pesan (gunakan <code>{nama}</code>)</label><textarea id="blast-pesan" oninput="updateWaPreview()">Assalamu\'alaikum {nama},\nKami menginformasikan...</textarea></div>' +
        '<div class="form-grid"><div><label>Ukuran Batch</label><select id="blast-batch"><option value="10">10 pesan/putaran</option><option value="20" selected>20 pesan/putaran</option><option value="50">50 pesan/putaran</option></select></div>' +
        '<div><label>Jeda (detik)</label><input id="blast-jeda" value="5"></div></div>' +
        '<button type="button" class="btn btn-primary w-full mt-4" onclick="mulaiBlastWa()">🚀 Mulai Blast ke Antrean</button>' +
      '</div>' +
      '<div class="card"><h3 class="card-title">Pratinjau Gelembung WA</h3><div class="wa-bubble-bg"><div id="wa-preview-bubble" class="wa-bubble">Assalamu\'alaikum Bapak/Ibu,\nKami menginformasikan...</div></div>' +
        '<h4 class="mt-4 mb-3">Riwayat Blast</h4>' +
        ((blasts || []).slice(0, 5).map(function (b) {
          return '<div style="padding:0.5rem 0;border-bottom:1px solid var(--border)"><strong>' + esc(b.Judul) + '</strong> (' + b.Terkirim + '/' + b.Total + ') <span class="badge badge-navy">' + esc(b.Status) + '</span></div>';
        }).join('') || '<p class="text-muted">Belum ada riwayat blast.</p>') +
      '</div>' +
    '</div>' +
  '</div>' +
  '<div id="wa-tab-queue" class="wa-tab hidden">' +
    '<div class="toolbar"><div class="flex-gap"><span class="badge badge-warning">Menunggu: ' + (qRingkas.antri || 0) + '</span><span class="badge badge-success">Terkirim: ' + (qRingkas.terkirim || 0) + '</span><span class="badge badge-danger">Gagal: ' + (qRingkas.gagal || 0) + '</span></div>' +
    '<button type="button" class="btn btn-primary btn-sm" onclick="prosesAntreanSekarang()">▶ Proses Antrean Sekarang</button></div>' +
    '<div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Kanal</th><th>Tujuan</th><th>Event</th><th>Status</th></tr></thead><tbody>' +
      (((queue && queue.rows) || []).slice(0, 30).map(function (r) {
        return '<tr><td>' + esc(r.DibuatPada) + '</td><td>' + esc(r.Kanal) + '</td><td>' + esc(r.Tujuan) + '</td><td>' + esc(r.Event) + '</td><td><span class="badge badge-navy">' + esc(r.Status) + '</span></td></tr>';
      }).join('') || '<tr><td colspan="5" class="text-muted">Antrean kosong.</td></tr>') +
    '</tbody></table></div>' +
  '</div>' +
  '<div id="wa-tab-config" class="wa-tab hidden">' +
    '<div class="card"><h3 class="card-title">Konfigurasi Gateway Fonnte &amp; Email</h3>' +
      '<form onsubmit="simpanConfigNotif(event)" class="form-grid">' +
        '<div><label>Saklar WhatsApp</label><select id="cfg-wa-on"><option value="YA"' + (cfg.waAktif ? ' selected' : '') + '>AKTIF</option><option value="TIDAK"' + (!cfg.waAktif ? ' selected' : '') + '>NONAKTIF</option></select></div>' +
        '<div><label>Saklar Email (Sisa Kuota: ' + (cfg.emailQuota || 0) + ')</label><select id="cfg-em-on"><option value="YA"' + (cfg.emailAktif ? ' selected' : '') + '>AKTIF</option><option value="TIDAK"' + (!cfg.emailAktif ? ' selected' : '') + '>NONAKTIF</option></select></div>' +
        '<div class="col-span-2"><label>Token API Fonnte (disimpan aman di Script Properties)</label><input type="password" id="cfg-fonnte-token" placeholder="' + esc(cfg.tokenMasked || 'Masukkan token Fonnte...') + '"></div>' +
        '<div class="col-span-2"><button type="submit" class="btn btn-primary">💾 Simpan Konfigurasi Notifikasi</button></div>' +
      '</form>' +
    '</div>' +
  '</div>';
}

function switchWaTab(tab, btn) {
  document.querySelectorAll('.wa-tab').forEach(function (t) { t.classList.add('hidden'); });
  document.getElementById('wa-tab-' + tab).classList.remove('hidden');
  document.querySelectorAll('.tab-btn').forEach(function (b) { b.classList.remove('active'); });
  btn.classList.add('active');
}
function updateWaPreview() {
  var txt = document.getElementById('blast-pesan').value.replace(/\{nama\}/g, 'Bpk. Sulaiman');
  document.getElementById('wa-preview-bubble').textContent = txt;
}
function muatAudienceBlast() {
  var seg = document.getElementById('blast-segmen').value;
  T('wa.audience', { segmen: seg }).then(function (d) {
    window._blastAudience = d.rows || [];
    document.getElementById('blast-audience-info').innerHTML = '<span class="badge badge-success">' + d.total + ' penerima valid siap dikirim</span>';
  });
}
function mulaiBlastWa() {
  var list = window._blastAudience || [];
  if (!list.length) return showToast('Muat penerima terlebih dahulu.', 'warning');
  T('wa.blastCreate', {
    judul: document.getElementById('blast-judul').value,
    pesan: document.getElementById('blast-pesan').value,
    ukuranBatch: Number(document.getElementById('blast-batch').value),
    jeda: document.getElementById('blast-jeda').value,
    penerima: list.map(function (x) { return { id: x.KontakID, nama: x.Nama, hp: x.NoWA }; })
  }, { sesudah: [['wa.blastList', {}], ['notif.queue', {}]] }).then(function (r) {
    showToast(r.message, 'success'); Router.go('wa-notif');
  }).catch(function (err) { showToast(err.message, 'danger'); });
}
function prosesAntreanSekarang() {
  T('notif.processNow', {}).then(function (r) { showToast('Diproses: ' + (r.diproses || 0) + ' pesan', 'success'); Router.go('wa-notif'); });
}
function simpanConfigNotif(e) {
  e.preventDefault();
  T('notif.configSave', {
    waAktif: document.getElementById('cfg-wa-on').value === 'YA',
    emailAktif: document.getElementById('cfg-em-on').value === 'YA',
    token: document.getElementById('cfg-fonnte-token').value
  }).then(function () { showToast('Konfigurasi notifikasi disimpan!', 'success'); }).catch(function (err) { showToast(err.message, 'danger'); });
}

// --- 6.9 CRM KONTAK ---
function renderCrm(stats, listData) {
  var s = stats || {};
  var rows = (listData && listData.rows) || [];
  return '<div class="kpi-grid">' +
    '<div class="kpi-card"><div class="kpi-label">Total Kontak</div><div class="kpi-val">' + (s.total || 0) + '</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">WA Terdaftar</div><div class="kpi-val text-success">' + (s.waTerdaftar || 0) + '</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Email Valid</div><div class="kpi-val">' + (s.emailValid || 0) + '</div></div>' +
    '<div class="kpi-card"><div class="kpi-label">Belum Cek WA</div><div class="kpi-val text-warning">' + (s.belumCekWA || 0) + '</div></div>' +
  '</div>' +
  '<div class="toolbar">' +
    '<div class="text-muted">Sinkron terakhir: ' + esc(s.lastSync || '-') + '</div>' +
    '<button type="button" class="btn btn-primary btn-sm" onclick="sinkronCrm()">↻ Sinkronisasi CRM Sekarang</button>' +
  '</div>' +
  '<div class="table-wrap"><table><thead><tr><th>Nama</th><th>Segmen</th><th>No. WhatsApp</th><th>Email</th><th>Status WA</th><th>Opt-Out</th></tr></thead><tbody>' +
    (rows.map(function (k) {
      return '<tr><td><strong>' + esc(k.Nama) + '</strong></td><td><span class="badge badge-navy">' + esc(k.Segmen) + '</span></td>' +
        '<td><code>' + esc(k.NoWA) + '</code></td><td>' + esc(k.Email || '-') + '</td>' +
        '<td>' + esc(k.StatusWA || 'Belum Dicek') + '</td><td>' + esc(k.OptOut) + '</td></tr>';
    }).join('') || '<tr><td colspan="6" class="text-muted">Klik "Sinkronisasi CRM Sekarang" untuk menarik kontak dari Siswa, Guru &amp; PPDB.</td></tr>') +
  '</tbody></table></div>';
}
function sinkronCrm() {
  T('crm.sync', {}, { sesudah: [['crm.stats', {}], ['crm.list', {}]] })
    .then(function (r) { showToast(r.message, 'success'); Router.go('crm'); })
    .catch(function (err) { showToast(err.message, 'danger'); });
}

// --- 6.10 MIGRASI DATABASE ---
function renderMigrasi() {
  return '<div class="card"><h3 class="card-title">Migrasi &amp; Delta-Sync dari Spreadsheet Lama</h3>' +
    '<p class="text-muted mb-3">Spreadsheet lama hanya dibaca (tidak diubah). Gunakan mode Pindai (Dry-Run) terlebih dahulu sebelum menjalankan migrasi.</p>' +
    '<div class="form-group"><label>URL atau ID Spreadsheet Lama</label><input id="mig-source-id" placeholder="https://docs.google.com/spreadsheets/d/.../edit"></div>' +
    '<div class="flex-gap">' +
      '<button type="button" class="btn btn-outline" onclick="runMigrasi(true)">🔍 Pindai (Dry-Run)</button>' +
      '<button type="button" class="btn btn-primary" onclick="runMigrasi(false)">⚡ Jalankan Migrasi &amp; Delta-Sync</button>' +
    '</div>' +
    '<div id="mig-report" class="mt-4"></div>' +
  '</div>';
}
function runMigrasi(dryRun) {
  var id = document.getElementById('mig-source-id').value;
  if (!dryRun && !confirm('Jalankan migrasi data ke database baru sekarang?')) return;
  T(dryRun ? 'migrasi.scan' : 'migrasi.run', { sourceId: id }).then(function (res) {
    showToast(res.message, 'success');
    document.getElementById('mig-report').innerHTML = '<div class="table-wrap"><table><thead><tr><th>Sheet</th><th>Status</th><th>Ditambah</th><th>Diperbarui</th><th>Dilewati</th></tr></thead><tbody>' +
      (res.report || []).map(function (r) {
        return '<tr><td><strong>' + esc(r.sheet) + '</strong></td><td>' + esc(r.status) + '</td><td class="text-success">+' + r.inserted + '</td><td>' + r.updated + '</td><td>' + r.skipped + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }).catch(function (err) { showToast(err.message, 'danger'); });
}

// --- 6.11 PENGGUNA & PENGATURAN ---
function renderPengguna(rows) {
  return '<div class="toolbar"><span></span><button type="button" class="btn btn-primary btn-sm" onclick="openUserForm()">+ Tambah Pengguna</button></div>' +
  '<div class="table-wrap"><table><thead><tr><th>Nama</th><th>Email</th><th>Peran</th><th>Status</th></tr></thead><tbody>' +
    ((rows || []).map(function (u) {
      return '<tr><td><strong>' + esc(u.Nama) + '</strong></td><td>' + esc(u.Email) + '</td><td><span class="badge badge-navy">' + esc(u.Peran) + '</span></td><td><span class="badge badge-success">' + esc(u.StatusAktif) + '</span></td></tr>';
    }).join('')) +
  '</tbody></table></div>';
}
function openUserForm() {
  openModal('Tambah Pengguna Baru',
    '<form id="form-user" onsubmit="saveUser(event)" class="form-grid">' +
      '<div><label>Nama *</label><input id="us-nama" required></div>' +
      '<div><label>Email *</label><input type="email" id="us-email" required></div>' +
      '<div><label>Peran</label><select id="us-peran"><option>Admin</option><option>Bendahara</option><option>Guru</option><option>Kepala</option></select></div>' +
      '<div><label>Kata Sandi Awal</label><input id="us-sandi" value="simad123" required></div>' +
    '</form>',
    '<button type="button" class="btn btn-outline" onclick="closeModal()">Batal</button><button type="submit" form="form-user" class="btn btn-primary">Simpan</button>');
}
function saveUser(e) {
  e.preventDefault();
  T('users.save', { Nama: document.getElementById('us-nama').value, Email: document.getElementById('us-email').value, Peran: document.getElementById('us-peran').value, Sandi: document.getElementById('us-sandi').value }, { sesudah: [['users.list', {}]] })
    .then(function (r) { closeModal(); showToast(r.message, 'success'); Router.go('pengguna'); });
}

function renderPengaturan(cfg) {
  return '<div class="card"><h3 class="card-title">Identitas Madrasah &amp; Sistem</h3>' +
    '<form onsubmit="saveSettings(event)" class="form-grid">' +
      '<div><label>Nama Institusi</label><input id="st-nama" value="' + esc(cfg.NAMA_INSTITUSI || '') + '"></div>' +
      '<div><label>Singkatan Aplikasi</label><input id="st-singkat" value="' + esc(cfg.SINGKATAN_APP || 'SIMAD') + '"></div>' +
      '<div><label>Tahun Ajaran Aktif</label><input id="st-ta" value="' + esc(cfg.TAHUN_AJARAN || '') + '"></div>' +
      '<div><label>Email Resmi</label><input id="st-email" value="' + esc(cfg.EMAIL_INSTITUSI || '') + '"></div>' +
      '<div class="col-span-2"><label>Alamat Lengkap</label><input id="st-alamat" value="' + esc(cfg.ALAMAT_INSTITUSI || '') + '"></div>' +
      '<div class="col-span-2 flex-gap">' +
        '<button type="submit" class="btn btn-primary">💾 Simpan Pengaturan</button>' +
        '<button type="button" class="btn btn-outline" onclick="clearServerCache()">🧹 Bersihkan Cache Server</button>' +
      '</div>' +
    '</form>' +
    '<p class="text-muted mt-4">Spreadsheet ID: <code>' + esc(cfg._SPREADSHEET_ID || '-') + '</code> · Drive Root ID: <code>' + esc(cfg._DRIVE_ROOT_ID || '-') + '</code></p>' +
  '</div>';
}
function saveSettings(e) {
  e.preventDefault();
  T('settings.save', {
    NAMA_INSTITUSI: document.getElementById('st-nama').value,
    SINGKATAN_APP: document.getElementById('st-singkat').value,
    TAHUN_AJARAN: document.getElementById('st-ta').value,
    EMAIL_INSTITUSI: document.getElementById('st-email').value,
    ALAMAT_INSTITUSI: document.getElementById('st-alamat').value
  }).then(function (r) { showToast(r.message, 'success'); }).catch(function (err) { showToast(err.message, 'danger'); });
}
function clearServerCache() {
  T('cache.clear', {}).then(function (r) { Data.hapusSemua(); showToast(r.message, 'success'); });
}

// ============================================================================
// 7. MODAL HELPER
// ============================================================================

function openModal(title, bodyHtml, footHtml) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  document.getElementById('modal-foot').innerHTML = footHtml || '';
  document.getElementById('global-modal').classList.remove('hidden');
}
function closeModal() {
  document.getElementById('global-modal').classList.add('hidden');
}

// ============================================================================
// 8. DEMO / OFFLINE FALLBACK ENGINE (Aktif jika belum dihubungkan ke GAS URL)
// ============================================================================

var MockBackend = {
  handle: function (req) {
    var self = this;
    return new Promise(function (resolve) {
      setTimeout(function () { resolve(self._exec(req)); }, 60);
    });
  },
  _exec: function (req) {
    var a = req.action, p = req.payload || {};
    if (a === 'batch') {
      return { ok: true, data: (p.calls || []).map(function (c) { return MockBackend._exec({ action: c.action, payload: c.payload, token: req.token }); }) };
    }
    if (a === 'portal.home') {
      return { ok: true, data: { branding: { nama: 'Madrasah Aliyah Negeri Unggulan', singkatan: 'SIMAD', tahunAjaran: '2026/2027', alamat: 'Jl. Pendidikan No. 123, Jakarta', telp: '(021) 1234-5678', email: 'info@madrasah.sch.id' }, stats: { siswa: 480, guru: 32 }, berita: [{ ID: 'BRT-1', Judul: 'Siswa Madrasah Raih Juara 1 OSN 2026', Kategori: 'Prestasi', Tanggal: '2026-05-12', Penulis: 'Admin', Ringkasan: 'Tim sains berhasil membawa pulang medali emas.', Isi: 'Prestasi membanggakan diraih pada OSN 2026.' }] } };
    }
    if (a === 'auth.login') {
      var role = /bendahara/i.test(p.email) ? 'Bendahara' : (/guru/i.test(p.email) ? 'Guru' : (/kepala/i.test(p.email) ? 'Kepala' : 'Admin'));
      var res = { ok: true, data: { token: 'demo-' + role, me: { id: 'USR-1', email: p.email, nama: role + ' Demo', peran: role } } };
      if (p._sesudah) res.sesudah = p._sesudah.map(function (c) { return MockBackend._exec({ action: c[0], payload: c[1], token: res.data.token }); });
      return res;
    }
    if (a === 'auth.boot') {
      var role = (req.token || '').replace('demo-', '') || 'Admin';
      return { ok: true, data: { me: { id: 'USR-1', email: role.toLowerCase() + '@madrasah.sch.id', nama: role + ' Demo', peran: role }, menu: ['dashboard','siswa','kartu-siswa','kartu-ujian','tagihan','kas','presensi','honor','ppdb','berita','wa-notif','crm','migrasi','pengguna','pengaturan'], badge: { tagihan: 1, ppdb: 1 }, branding: { singkatan: 'SIMAD', tahunAjaran: '2026/2027' } } };
    }
    if (a === 'dash.data') {
      return { ok: true, data: { kpi: { totalSiswa: 480, totalGuru: 32, totalTagihan: 144000000, pembayaranMasuk: 118500000, tunggakan: 25500000, belumLunasCount: 85, pendaftarPpdb: 124, ppdbMenunggu: 18 }, kelasDist: { 'Kelas X': 168, 'Kelas XI': 158, 'Kelas XII': 154 }, presensiHariIni: 30, insights: ['Mode Demo Offline aktif — hubungkan GAS_API_URL untuk sinkronisasi Google Sheets nyata.'], pembayaranTerbaru: [{ NamaSiswa: 'Ahmad Fauzi', Jumlah: 350000, Status: 'Lunas' }], ppdbTerbaru: [{ Nama: 'Farhan Maulana', Jalur: 'Prestasi', Status: 'Diterima' }] } };
    }
    if (a === 'siswa.list') {
      return { ok: true, data: [{ ID: 'SIS-1', NISN: '0081234501', NIS: '2026001', Nama: 'Ahmad Fauzi', JK: 'L', Kelas: 'XI IPA 1', NamaWali: 'Bpk. Sulaiman', NoWAWali: '081234567801', Status: 'Aktif' }] };
    }
    return { ok: true, data: [], message: 'Mode demo: aksi ' + a + ' disimulasikan.' };
  }
};

// ============================================================================
// 9. BOOTSTRAP APLIKASI SAAT HALAMAN DIBUKA
// ============================================================================

window.addEventListener('DOMContentLoaded', function () {
  API.hangatkan();
  loadPublicHome();

  // Cek hash verifikasi kwitansi publik (#kwitansi=KW-...)
  if (location.hash && location.hash.indexOf('#kwitansi=') === 0) {
    var kode = decodeURIComponent(location.hash.slice(10));
    pubNav('cek-kwitansi');
    document.getElementById('kwitansi-kode-input').value = kode;
  }

  // F5 Instant Restore jika sudah login di sesi tab ini
  try {
    var tok = sessionStorage.getItem('simad_token');
    var uid = sessionStorage.getItem('simad_uid');
    if (tok && uid) {
      API.token = tok;
      Sesi.uid = uid;
      var bootLama = JSON.parse(sessionStorage.getItem('simad_boot_' + uid) || 'null');
      if (bootLama) {
        Sesi.terapkanBoot(bootLama);
        Data.pulihkanSesi();
        showView('internal');
        Router.go('dashboard');
        API.panggil('auth.boot', {}, { diam: true }).then(function (b) {
          if (hashData(b) !== hashData(bootLama)) Sesi.terapkanBoot(b);
        }).catch(function () {});
      }
    }
  } catch (e) {}
});

// Registrasi Service Worker PWA
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('./sw.js').catch(function () {});
  });
}
