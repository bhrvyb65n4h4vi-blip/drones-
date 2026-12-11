// Мультиплеєр через PeerJS (WebRTC DataConnection). Топологія «зірка»: хост ретранслює повідомлення.
// Кожен клієнт має власний ігровий цикл; мережеві події приходять асинхронно і ніколи не блокують гру.
import { PROTOCOL, randomCode } from './config.js';
import { sanitizeName, sanitizeText } from './util.js';

export const MAX_PLAYERS = 8;
const ID_PREFIX = 'udw1-';
const STATE_HZ = 15;
const HEARTBEAT_TIMEOUT = 9000;
const JOIN_TIMEOUT = 18000;

class Emitter {
  constructor() { this._h = {}; }
  on(e, f) { (this._h[e] || (this._h[e] = [])).push(f); return () => this.off(e, f); }
  off(e, f) { const a = this._h[e]; if (a) { const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); } }
  emit(e, ...a) { const h = this._h[e]; if (h) for (const f of h.slice()) { try { f(...a); } catch (err) { console.error('net handler', e, err); } } }
}

export class Net extends Emitter {
  constructor(settings) {
    super();
    this.s = settings;
    this.peer = null;
    this.role = 'offline';        // offline | host | guest
    this.status = 'offline';      // offline | signaling | connecting | connected | reconnecting | error
    this.room = '';
    this.selfId = '';
    this.me = null;               // {name,drone,skin,team}
    this.players = new Map();     // id → {id,name,drone,skin,team,score,rtt,joinedAt}
    this.conns = new Map();       // peerId → {main, state, lastSeen, rtt}
    this.hostConn = null; this.hostState = null;
    this.rtt = 0;
    this.seq = 0;
    this.stateTimer = null; this.pingTimer = null; this.watchTimer = null;
    this.reconnectTimer = null; this.retry = 0;
    this.closing = false;
    this.lastChat = 0;
    this.stats = { tx: 0, rx: 0, lost: 0 };
    this.pendingRejoin = new Map();   // peerId → {player, until}
    this.mode = null; this.env = null; this.hostInfo = null;
    this.stateProvider = null;       // () => state array
  }

  get isHost() { return this.role === 'host'; }
  get online() { return this.role !== 'offline'; }
  get connected() { return this.status === 'connected'; }

  _ice() {
    const servers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ];
    try {
      if (this.s.ice) {
        const extra = JSON.parse(this.s.ice);
        if (Array.isArray(extra)) servers.push(...extra.filter((x) => x && x.urls));
        else if (extra && extra.urls) servers.push(extra);
      }
    } catch (e) { console.warn('Невірний JSON ICE-серверів', e); }
    return { iceServers: servers, iceCandidatePoolSize: 2 };
  }

  _setStatus(st, info) {
    if (this.status === st && !info) return;
    this.status = st;
    this.emit('status', st, info || '');
  }

  _ensurePeerLib() {
    if (typeof window.Peer !== 'function') throw new Error('Бібліотека PeerJS не завантажена. Перевірте з\'єднання з інтернетом та перезавантажте сторінку.');
  }

  // ═════════ ХОСТ ═════════
  async createRoom(me, opts = {}) {
    this._ensurePeerLib();
    if (this.online) this.leave(true);
    this.closing = false;
    this.me = me; this.role = 'host'; this.mode = opts.mode || null; this.env = opts.env || null;
    this._setStatus('signaling');
    let lastErr = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = attempt === 0 && opts.code ? opts.code : randomCode(5);
      try {
        await this._openPeer(ID_PREFIX + code);
        this.room = code;
        this.selfId = this.peer.id;
        this.hostInfo = { id: this.selfId, name: me.name };
        this.players.clear();
        this.players.set(this.selfId, { id: this.selfId, name: me.name, drone: me.drone, skin: me.skin, team: me.team || 0, score: 0, rtt: 0, host: true });
        this._hostBind();
        this._startTimers();
        this._setStatus('connected');
        this.emit('roster', this.rosterList());
        return code;
      } catch (e) {
        lastErr = e;
        if (e && e.type === 'unavailable-id') { try { this.peer && this.peer.destroy(); } catch (x) { /* ignore */ } continue; }
        break;
      }
    }
    this.role = 'offline';
    this._setStatus('error', this._explain(lastErr));
    throw new Error(this._explain(lastErr));
  }

  _openPeer(id) {
    return new Promise((resolve, reject) => {
      let done = false;
      let p;
      const opts = Object.assign({ debug: 0, config: this._ice() }, this._serverOpts());
      try { p = id ? new window.Peer(id, opts) : new window.Peer(opts); }
      catch (e) { reject(e); return; }
      this.peer = p;
      const to = setTimeout(() => { if (!done) { done = true; try { p.destroy(); } catch (e) { /* ignore */ } reject(Object.assign(new Error('timeout'), { type: 'signaling-timeout' })); } }, 14000);
      p.on('open', () => { if (done) return; done = true; clearTimeout(to); resolve(p.id); });
      p.on('error', (err) => {
        if (!done) { done = true; clearTimeout(to); reject(err); return; }
        this._onPeerError(err);
      });
      p.on('disconnected', () => this._onSignalingLost());
      p.on('close', () => { if (!this.closing && this.role !== 'offline') this._fatal('З\'єднання з мережею закрито.'); });
    });
  }

  // Власний PeerServer: ?peerHost=example.com&peerPort=443&peerPath=/myapp&peerSecure=1
  _serverOpts() {
    try {
      const q = new URLSearchParams(location.search);
      const host = q.get('peerHost');
      if (!host) return {};
      const o = { host, port: +(q.get('peerPort') || 443), path: q.get('peerPath') || '/', secure: q.get('peerSecure') !== '0' && q.get('peerSecure') !== 'false' };
      if (q.get('peerKey')) o.key = q.get('peerKey');
      return o;
    } catch (e) { return {}; }
  }

  _explain(e) {
    const t = e && (e.type || e.message) || '';
    if (t === 'signaling-timeout' || t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') return 'Немає доступу до сигнального сервера PeerJS. Перевірте інтернет, VPN або блокувальник.';
    if (t === 'peer-unavailable') return 'Кімнату не знайдено. Перевірте код і переконайтеся, що хост лишається онлайн.';
    if (t === 'unavailable-id') return 'Код кімнати зайнятий. Спробуйте ще раз.';
    if (t === 'browser-incompatible') return 'Цей браузер не підтримує WebRTC.';
    if (t === 'join-timeout') return 'Не вдалося встановити пряме з\'єднання (час очікування). Імовірно, NAT/файрвол блокує WebRTC. Спробуйте іншу мережу або додайте TURN-сервер у Налаштуваннях → Мережа.';
    if (t === 'full') return 'Кімната заповнена (максимум ' + MAX_PLAYERS + ' гравців).';
    if (t === 'version') return 'Версії гри в кімнаті та у вас не збігаються. Оновіть сторінку (Ctrl+F5).';
    return 'Помилка мережі: ' + (e && (e.message || e.type) || 'невідома');
  }

  _hostBind() {
    this.peer.on('connection', (conn) => this._hostOnConn(conn));
  }

  _hostOnConn(conn) {
    const label = conn.label || 'main';
    const pid = conn.peer;
    let rec = this.conns.get(pid);
    if (!rec) { rec = { main: null, state: null, lastSeen: performance.now(), rtt: 0, joined: false }; this.conns.set(pid, rec); }
    if (label === 'state') {
      rec.state = conn;
      conn.on('data', (d) => this._hostOnData(pid, d, true));
      conn.on('close', () => { if (rec.state === conn) rec.state = null; });
      conn.on('error', () => {});
      return;
    }
    rec.main = conn;
    conn.on('open', () => { rec.lastSeen = performance.now(); });
    conn.on('data', (d) => this._hostOnData(pid, d, false));
    conn.on('close', () => { if (rec.main === conn) this._hostDrop(pid, 'close'); });
    conn.on('error', () => { if (rec.main === conn) this._hostDrop(pid, 'error'); });
  }

  _hostOnData(pid, d, viaState) {
    const rec = this.conns.get(pid);
    if (!rec || !d || typeof d !== 'object') return;
    rec.lastSeen = performance.now();
    this.stats.rx++;
    switch (d.t) {
      case 'hello': return this._hostHello(pid, rec, d);
      case 's': {
        if (!rec.joined) return;
        // ретрансляція стану решті (ненадійний канал)
        const msg = { t: 's', f: pid, d: d.d };
        this._sendAllExcept(pid, msg, true);
        this.emit('state', pid, d.d);
        return;
      }
      case 'ping': this._sendTo(pid, { t: 'pong', ts: d.ts }); return;
      case 'pong': {
        const rtt = performance.now() - d.ts;
        rec.rtt = rec.rtt ? rec.rtt * 0.7 + rtt * 0.3 : rtt;
        const pl = this.players.get(pid); if (pl) pl.rtt = Math.round(rec.rtt);
        return;
      }
      case 'chat': {
        if (!rec.joined) return;
        const pl = this.players.get(pid); if (!pl) return;
        const text = sanitizeText(d.text, 160); if (!text) return;
        const msg = { t: 'chat', f: pid, name: pl.name, text, team: pl.team };
        this._sendAll(msg);
        this.emit('chat', msg);
        return;
      }
      case 'ev': {
        if (!rec.joined) return;
        d.f = pid;
        if (d.to && d.to !== this.selfId) { this._sendTo(d.to, d); this.emit('evSpy', d); return; }
        if (!d.to) this._sendAllExcept(pid, d);
        this.emit('ev', d);
        return;
      }
      case 'prof': { // оновлення профілю (дрон, колір, команда)
        const pl = this.players.get(pid); if (!pl || !rec.joined) return;
        if (d.drone) pl.drone = String(d.drone).slice(0, 24);
        if (d.skin && typeof d.skin === 'object') pl.skin = this._cleanSkin(d.skin);
        this.broadcastRoster();
        return;
      }
      case 'bye': this._hostDrop(pid, 'bye'); return;
      default:
    }
  }

  _cleanSkin(s) {
    const hex = (v, def) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : def);
    return { primary: hex(s.primary, '#1f6feb'), accent: hex(s.accent, '#ffd500'), camo: !!s.camo };
  }

  _hostHello(pid, rec, d) {
    if (rec.joined) return;
    if (d.v !== PROTOCOL) { this._sendTo(pid, { t: 'reject', reason: 'version' }); setTimeout(() => this._closeConn(pid), 300); return; }
    const rejoin = this.pendingRejoin.get(pid);
    if (!rejoin && this.players.size >= MAX_PLAYERS) { this._sendTo(pid, { t: 'reject', reason: 'full' }); setTimeout(() => this._closeConn(pid), 300); return; }
    let name = sanitizeName(d.name);
    const taken = new Set([...this.players.values()].map((p) => p.name));
    if (!rejoin) { let n = name, i = 2; while (taken.has(n)) n = name.slice(0, 13) + '#' + i++; name = n; }
    // авто-баланс команд
    const counts = [0, 0];
    for (const p of this.players.values()) counts[p.team ? 1 : 0]++;
    const pl = rejoin ? rejoin.player : { id: pid, name, drone: String(d.drone || 'zhaivoronok').slice(0, 24), skin: this._cleanSkin(d.skin || {}), team: counts[0] <= counts[1] ? 0 : 1, score: 0, rtt: 0, joinedAt: Date.now() };
    if (rejoin) { pl.drone = String(d.drone || pl.drone).slice(0, 24); pl.skin = this._cleanSkin(d.skin || pl.skin); this.pendingRejoin.delete(pid); }
    this.players.set(pid, pl);
    rec.joined = true;
    this._sendTo(pid, { t: 'welcome', id: pid, you: pl, room: this.room, hostId: this.selfId, players: this.rosterList(), mode: this.mode, env: this.env, rejoin: !!rejoin, v: PROTOCOL });
    this.broadcastRoster(pid);
    this.emit('join', pl, !!rejoin);
    this.emit('roster', this.rosterList());
  }

  _hostDrop(pid, why) {
    const rec = this.conns.get(pid);
    if (!rec) return;
    const pl = this.players.get(pid);
    this._closeConn(pid);
    this.conns.delete(pid);
    if (pl && rec.joined) {
      this.players.delete(pid);
      if (why === 'timeout' || why === 'error' || why === 'close') this.pendingRejoin.set(pid, { player: pl, until: performance.now() + 25000 });
      this._sendAll({ t: 'left', id: pid, name: pl.name, why });
      this.broadcastRoster();
      this.emit('leave', pl, why);
      this.emit('roster', this.rosterList());
    }
  }

  _closeConn(pid) {
    const rec = this.conns.get(pid);
    if (!rec) return;
    try { rec.main && rec.main.close(); } catch (e) { /* ignore */ }
    try { rec.state && rec.state.close(); } catch (e) { /* ignore */ }
  }

  rosterList() { return [...this.players.values()].map((p) => ({ id: p.id, name: p.name, drone: p.drone, skin: p.skin, team: p.team, score: p.score || 0, rtt: p.rtt || 0, host: !!p.host })); }

  broadcastRoster(skip) {
    if (!this.isHost) return;
    this._sendAllExcept(skip, { t: 'roster', players: this.rosterList() });
  }

  setTeam(id, team) {
    if (!this.isHost) return;
    const p = this.players.get(id); if (!p) return;
    p.team = team ? 1 : 0;
    this.broadcastRoster(); this.emit('roster', this.rosterList());
  }
  setScore(id, score) {
    const p = this.players.get(id); if (p) p.score = score;
  }

  // ═════════ ГІСТЬ ═════════
  async joinRoom(code, me) {
    this._ensurePeerLib();
    code = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4) throw new Error('Введіть код кімнати (5 символів).');
    if (this.online) this.leave(true);
    this.closing = false;
    this.me = me; this.role = 'guest'; this.room = code;
    this._setStatus('signaling');
    try { await this._openPeer(null); }
    catch (e) { this.role = 'offline'; this._setStatus('error', this._explain(e)); throw new Error(this._explain(e)); }
    this.selfId = this.peer.id;
    this._setStatus('connecting');
    try { await this._guestConnect(false); }
    catch (e) { const msg = this._explain(e); this._teardown(); this._setStatus('error', msg); throw new Error(msg); }
    this._startTimers();
    return this.room;
  }

  _guestConnect(rejoin) {
    return new Promise((resolve, reject) => {
      const hostId = ID_PREFIX + this.room;
      let settled = false;
      const fail = (type, msg) => { if (settled) return; settled = true; clearTimeout(to); try { main.close(); } catch (e) { /* ignore */ } reject(Object.assign(new Error(msg || type), { type })); };
      const main = this.peer.connect(hostId, { label: 'main', reliable: true, serialization: 'json' });
      const to = setTimeout(() => fail('join-timeout'), JOIN_TIMEOUT);
      this.hostConn = main;
      main.on('open', () => {
        main.send({ t: 'hello', v: PROTOCOL, name: this.me.name, drone: this.me.drone, skin: this.me.skin, rejoin });
      });
      main.on('data', (d) => {
        if (!d || typeof d !== 'object') return;
        this.lastHostMsg = performance.now();
        if (d.t === 'welcome' && !settled) {
          settled = true; clearTimeout(to);
          this.selfId = d.id;
          this.hostInfo = { id: d.hostId };
          this.players.clear();
          for (const p of d.players) this.players.set(p.id, p);
          this.mode = d.mode; this.env = d.env;
          this.me.team = d.you.team;
          this._openStateChannel(hostId);
          this._setStatus('connected');
          this.retry = 0;
          this.emit('welcome', d);
          this.emit('roster', this.rosterList());
          resolve(d);
          return;
        }
        if (d.t === 'reject' && !settled) { fail(d.reason || 'rejected', d.reason); return; }
        this._guestOnData(d);
      });
      main.on('close', () => { if (!settled) fail('peer-unavailable'); else if (this.hostConn === main) this._guestLost('close'); });
      main.on('error', (e) => { if (!settled) fail((e && e.type) || 'peer-unavailable'); else if (this.hostConn === main) this._guestLost('error'); });
      this.peer.once('error', (e) => { if (!settled && e && e.type === 'peer-unavailable') fail('peer-unavailable'); });
    });
  }

  _openStateChannel(hostId) {
    try {
      const sc = this.peer.connect(hostId, { label: 'state', reliable: false, serialization: 'json' });
      this.hostState = sc;
      sc.on('data', (d) => this._guestOnData(d));
      sc.on('close', () => { if (this.hostState === sc) this.hostState = null; });
      sc.on('error', () => { if (this.hostState === sc) this.hostState = null; });
    } catch (e) { this.hostState = null; }
  }

  _guestOnData(d) {
    if (!d || typeof d !== 'object') return;
    this.stats.rx++;
    this.lastHostMsg = performance.now();
    switch (d.t) {
      case 's': this.emit('state', d.f, d.d); return;
      case 'roster': {
        const old = new Set(this.players.keys());
        this.players.clear();
        for (const p of d.players) { this.players.set(p.id, p); old.delete(p.id); }
        const me = this.players.get(this.selfId); if (me) this.me.team = me.team;
        this.emit('roster', this.rosterList());
        return;
      }
      case 'left': this.emit('leaveNotice', d); return;
      case 'chat': this.emit('chat', d); return;
      case 'ev': this.emit('ev', d); return;
      case 'ping': this._sendHost({ t: 'pong', ts: d.ts }); return;
      case 'pong': { const rtt = performance.now() - d.ts; this.rtt = this.rtt ? this.rtt * 0.7 + rtt * 0.3 : rtt; return; }
      case 'bye': this._fatal(d.host ? 'Хост закрив кімнату.' : 'Вас відключено від кімнати.'); return;
      case 'kick': this._fatal('Вас виключили з кімнати.'); return;
      default:
    }
  }

  _guestLost(why) {
    if (this.closing || this.role !== 'guest') return;
    if (this.status === 'reconnecting') return;
    this._setStatus('reconnecting', 'Втрачено зв\'язок із хостом (' + why + ')');
    this.emit('lost', why);
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    clearTimeout(this.reconnectTimer);
    if (this.retry >= 7) { this._fatal('Не вдалося відновити з\'єднання з хостом. Створіть або приєднайтеся до кімнати знову.'); return; }
    const delay = Math.min(8000, 800 * Math.pow(1.7, this.retry));
    this.retry++;
    this.emit('retry', this.retry, delay);
    this.reconnectTimer = setTimeout(async () => {
      if (this.closing || this.role !== 'guest') return;
      try {
        if (this.peer.disconnected && !this.peer.destroyed) { try { this.peer.reconnect(); } catch (e) { /* ignore */ } await new Promise((r) => setTimeout(r, 800)); }
        if (this.peer.destroyed) { await this._openPeer(this.selfId); }
        try { this.hostConn && this.hostConn.close(); this.hostState && this.hostState.close(); } catch (e) { /* ignore */ }
        await this._guestConnect(true);
        this.emit('reconnected');
      } catch (e) {
        if (e && (e.type === 'full' || e.type === 'version')) { this._fatal(this._explain(e)); return; }
        this._scheduleReconnect();
      }
    }, delay);
  }

  // ═════════ ЗАГАЛЬНЕ ═════════
  _onPeerError(err) {
    const t = err && err.type;
    if (t === 'peer-unavailable') { this.emit('peerError', err); return; }
    if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') { this._onSignalingLost(); return; }
    console.warn('Peer error', err);
    this.emit('peerError', err);
  }

  _onSignalingLost() {
    if (this.closing || !this.peer || this.peer.destroyed) return;
    // З'єднання з сигнальним сервером втрачено, але активні DataConnection працюють далі
    clearTimeout(this._sigTimer);
    const attempt = (n) => {
      if (this.closing || !this.peer || this.peer.destroyed) return;
      if (!this.peer.disconnected) return;
      try { this.peer.reconnect(); } catch (e) { /* ignore */ }
      this._sigTimer = setTimeout(() => attempt(n + 1), Math.min(10000, 1500 * (n + 1)));
    };
    this._sigTimer = setTimeout(() => attempt(0), 800);
  }

  _fatal(msg) {
    const wasOnline = this.online;
    this._teardown();
    this._setStatus('offline', msg);
    if (wasOnline) this.emit('closed', msg);
  }

  _teardown() {
    this.closing = true;
    clearInterval(this.stateTimer); clearInterval(this.pingTimer); clearInterval(this.watchTimer);
    clearTimeout(this.reconnectTimer); clearTimeout(this._sigTimer);
    for (const pid of [...this.conns.keys()]) this._closeConn(pid);
    try { this.hostConn && this.hostConn.close(); this.hostState && this.hostState.close(); } catch (e) { /* ignore */ }
    try { this.peer && this.peer.destroy(); } catch (e) { /* ignore */ }
    this.peer = null; this.conns.clear(); this.hostConn = null; this.hostState = null;
    this.players.clear(); this.pendingRejoin.clear();
    this.role = 'offline'; this.room = ''; this.selfId = ''; this.retry = 0; this.rtt = 0;
  }

  leave(silent = false) {
    if (!this.online) { this._setStatus('offline'); return; }
    try {
      if (this.isHost) this._sendAll({ t: 'bye', host: 1 });
      else this._sendHost({ t: 'bye' });
    } catch (e) { /* ignore */ }
    const peerRef = this.peer;
    // дати повідомленню піти перед знищенням з'єднань
    this._teardownDeferred(peerRef);
    this._setStatus('offline');
    if (!silent) this.emit('closed', '');
  }
  _teardownDeferred() {
    this.closing = true;
    clearInterval(this.stateTimer); clearInterval(this.pingTimer); clearInterval(this.watchTimer);
    clearTimeout(this.reconnectTimer); clearTimeout(this._sigTimer);
    const peer = this.peer, conns = [...this.conns.values()], hc = this.hostConn, hs = this.hostState;
    this.peer = null; this.conns = new Map(); this.hostConn = null; this.hostState = null;
    this.players.clear(); this.pendingRejoin.clear();
    this.role = 'offline'; this.room = ''; this.selfId = ''; this.retry = 0; this.rtt = 0;
    setTimeout(() => {
      try { conns.forEach((r) => { r.main && r.main.close(); r.state && r.state.close(); }); hc && hc.close(); hs && hs.close(); peer && peer.destroy(); } catch (e) { /* ignore */ }
    }, 250);
  }

  // ── Відправка ──
  _safeSend(conn, msg) {
    try {
      if (!conn || !conn.open) return false;
      const dc = conn.dataChannel;
      if (dc && dc.bufferedAmount > 256 * 1024) return false;   // не забиваємо канал
      conn.send(msg); this.stats.tx++;
      return true;
    } catch (e) { return false; }
  }
  _sendTo(pid, msg, preferState) {
    const rec = this.conns.get(pid); if (!rec) return false;
    if (preferState && rec.state && rec.state.open) return this._safeSend(rec.state, msg);
    return this._safeSend(rec.main, msg);
  }
  _sendAll(msg, preferState) { for (const pid of this.conns.keys()) { const r = this.conns.get(pid); if (r.joined) this._sendTo(pid, msg, preferState); } }
  _sendAllExcept(skip, msg, preferState) { for (const [pid, r] of this.conns) if (pid !== skip && r.joined) this._sendTo(pid, msg, preferState); }
  _sendHost(msg, preferState) {
    if (preferState && this.hostState && this.hostState.open) return this._safeSend(this.hostState, msg);
    return this._safeSend(this.hostConn, msg);
  }

  // Публічне API
  sendChat(text) {
    text = sanitizeText(text, 160);
    if (!text) return false;
    const now = performance.now();
    if (now - this.lastChat < 600) return false;
    this.lastChat = now;
    if (this.isHost) {
      const me = this.players.get(this.selfId);
      const msg = { t: 'chat', f: this.selfId, name: me ? me.name : this.me.name, text, team: me ? me.team : 0 };
      this._sendAll(msg); this.emit('chat', msg);
    } else if (this.role === 'guest') this._sendHost({ t: 'chat', text });
    return true;
  }
  /** Надіслати ігрову подію. to — id адресата (необов'язково). */
  sendEvent(k, data = {}, to = null) {
    if (!this.online || !this.connected) return;
    const msg = Object.assign({ t: 'ev', k }, data);
    if (to) msg.to = to;
    if (this.isHost) {
      msg.f = this.selfId;
      if (to) { if (to !== this.selfId) this._sendTo(to, msg); } else this._sendAll(msg);
    } else this._sendHost(msg);
  }
  sendProfile(drone, skin) {
    const me = this.players.get(this.selfId); if (me) { me.drone = drone; me.skin = skin; }
    this.me.drone = drone; this.me.skin = skin;
    if (this.isHost) this.broadcastRoster(); else this._sendHost({ t: 'prof', drone, skin });
  }

  _startTimers() {
    clearInterval(this.stateTimer); clearInterval(this.pingTimer); clearInterval(this.watchTimer);
    // стан гравця — окремий таймер, не залежить від requestAnimationFrame
    this.stateTimer = setInterval(() => this._tickState(), 1000 / STATE_HZ);
    this.pingTimer = setInterval(() => this._tickPing(), 2000);
    this.watchTimer = setInterval(() => this._tickWatch(), 1500);
  }
  _tickState() {
    if (!this.connected || !this.stateProvider) return;
    const st = this.stateProvider();
    if (!st) return;
    st[0] = ++this.seq;
    if (this.isHost) {
      this._sendAll({ t: 's', f: this.selfId, d: st }, true);
    } else this._sendHost({ t: 's', d: st }, true);
  }
  _tickPing() {
    const ts = performance.now();
    if (this.isHost) {
      this._sendAll({ t: 'ping', ts });
      for (const [pid, rec] of this.conns) { const pl = this.players.get(pid); if (pl && rec.rtt) pl.rtt = Math.round(rec.rtt); }
      this.broadcastRoster();
      this.emit('roster', this.rosterList());
    } else if (this.role === 'guest' && this.status === 'connected') this._sendHost({ t: 'ping', ts });
  }
  _tickWatch() {
    const now = performance.now();
    if (this.isHost) {
      for (const [pid, rec] of [...this.conns]) if (rec.joined && now - rec.lastSeen > HEARTBEAT_TIMEOUT) this._hostDrop(pid, 'timeout');
      for (const [pid, r] of this.pendingRejoin) if (now > r.until) this.pendingRejoin.delete(pid);
      if (this.peer && this.peer.disconnected) this._onSignalingLost();
    } else if (this.role === 'guest' && this.status === 'connected') {
      if (this.lastHostMsg && now - this.lastHostMsg > HEARTBEAT_TIMEOUT) this._guestLost('timeout');
      if (this.peer && this.peer.disconnected) this._onSignalingLost();
    }
  }

  get pingMs() { return this.isHost ? 0 : Math.round(this.rtt); }
  worstPing() { let m = 0; for (const p of this.players.values()) m = Math.max(m, p.rtt || 0); return m; }
}
