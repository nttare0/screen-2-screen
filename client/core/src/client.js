// Modified for Screen 2 Screen: redesign and connection-adapter integration.
// Framework-free neko client for the v3 API: REST (server/openapi.yaml), the /api/ws event
// protocol, and the stream through a StreamTransport (WebRTC by default, see transport.ts).
// Written against master's server/pkg/types. The state lives in a zustand store (`client.store`,
// immutable updates, subscribe with a selector) and is read as `client.state`; one-off happenings
// arrive on `client.events`. Input devices (the keyboard/mouse Overlay, or anything else) are
// attached by the consumer and send through `client.input`.
import { createStore } from 'zustand/vanilla'
import { subscribeWithSelector } from 'zustand/middleware'
import { Emitter } from './emitter.js'
import { NekoApi, ApiError } from './api.js'
import { WebRTCTransport } from './transport/webrtc.js'
import { WebSocketInput } from './input/websocket.js'
const RECONNECT_MAX = 10
const RECONNECT_BACKOFF_MS = 1500
// a socket that stays silent this long is dead (the server heartbeats every ~10s)
const STALE_MS = 25_000
const defaultSettings = () => ({
  private_mode: false,
  locked_logins: false,
  locked_controls: false,
  control_protection: false,
  implicit_hosting: false,
  inactive_cursors: false,
  merciful_reconnect: false,
})
const initialState = () => ({
  authenticated: false,
  connection: { url: location.href, status: 'disconnected' },
  video: { playable: false, playing: false, volume: 1, muted: false, mutedByAutoplay: false },
  control: {
    host_id: null,
    locked: false,
    clipboard: null,
    scroll: { inverse: true, sensitivity: 0 },
    keyboard: { layout: 'us', variant: '' },
    touch: false,
  },
  screen: { size: { width: 1280, height: 720, rate: 30 }, configurations: [] },
  session_id: null,
  sessions: {},
  settings: defaultSettings(),
  mobile_keyboard_open: false,
})
// selectors over the state: what the client's getters compute, usable with store.subscribe and
// a UI's selector hook (`useStore(client.store, selectControlling)`)
export const selectSession = (s) => (s.session_id ? (s.sessions[s.session_id] ?? null) : null)
export const selectControlling = (s) => s.control.host_id !== null && s.control.host_id === s.session_id
export const selectIsAdmin = (s) => !!selectSession(s)?.profile.is_admin
export class NekoClient {
  store = createStore()(subscribeWithSelector(initialState))
  api
  events = new Emitter()
  transport
  // where input devices send: the transport's own channel, or the websocket
  input
  ws = null
  introduced = false // system/init arrived on the current socket: the transport's reports count
  // every websocket message, for the transport's signalling
  messages = new Emitter()
  wanted = false // user asked to be connected
  attempts = 0
  reconnectTimer = 0
  reconnectGen = 0 // a close()+connect() while a reconnect was deciding must win
  staleTimer = 0
  lastMessage = 0
  resume = false // playback was running when the socket was lost: pick it up on the new stream
  clipboardAt = 0 // when the remote clipboard last changed
  localSeen = { text: '', at: 0 } // the local clipboard text last handed over, and when
  opts
  constructor(opts = {}) {
    this.opts = opts
    this.api = opts.api ?? new NekoApi()
    const t = opts.transport
    this.transport = typeof t === 'function' ? t() : (t ?? new WebRTCTransport())
    this.input = this.transport.input ?? new WebSocketInput(this)
    this.transport.on('state', (s) => this.onTransportState(s))
    this.transport.on('error', (err) => this.close(err))
    const { store } = this
    store.subscribe(selectControlling, () => this.sendKeyboardMap())
    store.subscribe(
      (s) => s.control.keyboard.layout + '/' + s.control.keyboard.variant,
      () => this.sendKeyboardMap(),
    )
    store.subscribe(
      (s) => s.connection.status,
      (s) => this.events.emit('connection.status', s),
    )
  }
  /////////////////////////////
  // state
  /////////////////////////////
  // the current state; a new object after every change, never mutated
  get state() {
    return this.store.getState()
  }
  // an immutable update of one slice: patch('control', { locked: true })
  patch(key, part) {
    this.store.setState((s) => ({ ...s, [key]: { ...s[key], ...part } }))
  }
  get connected() {
    return this.state.connection.status === 'connected'
  }
  get controlling() {
    return selectControlling(this.state)
  }
  get session() {
    return selectSession(this.state)
  }
  get isAdmin() {
    return selectIsAdmin(this.state)
  }
  get privateModeEnabled() {
    return this.state.settings.private_mode && !this.isAdmin
  }
  get implicitControl() {
    return this.state.settings.implicit_hosting && !!this.session?.profile.can_host
  }
  get isTouchDevice() {
    if (this.opts.inputMode) return this.opts.inputMode === 'touch'
    return (
      ('ontouchstart' in window || navigator.maxTouchPoints > 0) &&
      !matchMedia('(pointer:fine)').matches &&
      !matchMedia('(hover:hover)').matches
    )
  }
  /////////////////////////////
  // auth
  /////////////////////////////
  // point at a server (defaults to this page); `?token=` in the url logs in with that token
  setUrl(url = location.href) {
    const u = new URL(url)
    const token = u.searchParams.get('token') || undefined
    const http = (u.origin + u.pathname).replace(/^ws/, 'http').replace(/\/(api\/ws\/?)?$/, '')
    this.close()
    this.api.url = http
    this.store.setState({ connection: { ...this.state.connection, url: http, token }, authenticated: false })
    if (this.opts.autoconnect) {
      this.authenticate()
        .then(() => this.connect())
        .catch(() => {})
    }
  }
  async authenticate(token = this.state.connection.token) {
    if (!token && this.opts.autologin) token = localStorage.getItem('neko_session') ?? undefined
    if (token) this.setToken(token)
    await this.api.req('GET', '/whoami')
    this.store.setState({ authenticated: true })
  }
  async login(username, password) {
    const res = await this.api.req('POST', '/login', { username, password })
    // a session resumed meanwhile (autologin racing an invite link) must not keep its websocket
    this.close()
    // token is only returned when the server does not use cookies
    if (res.token) this.setToken(res.token)
    this.store.setState({ authenticated: true })
  }
  async logout() {
    this.close()
    try {
      await this.api.req('POST', '/logout')
    } finally {
      this.setToken('')
      this.store.setState({ authenticated: false })
    }
  }
  setToken(token) {
    this.api.token = token
    this.patch('connection', { token: token || undefined })
    if (!this.opts.autologin) return
    try {
      token ? localStorage.setItem('neko_session', token) : localStorage.removeItem('neko_session')
    } catch {}
  }
  /////////////////////////////
  // connection: websocket + transport
  /////////////////////////////
  connect() {
    if (!this.state.authenticated) throw new Error('client not authenticated')
    if (this.wanted) return
    this.wanted = true
    this.attempts = 0
    this.patch('connection', { status: 'connecting' })
    this.openSocket()
  }
  disconnect() {
    this.close()
  }
  // stop everything, the stream included; emits connection.closed if we were connected or connecting
  close(error) {
    const was = this.wanted
    this.wanted = false
    this.introduced = false
    this.resume = false
    clearTimeout(this.reconnectTimer)
    clearInterval(this.staleTimer)
    this.reconnectGen++
    const ws = this.ws
    this.ws = null
    // a normal closure: without a status code the server assumes a reconnect is coming and
    // keeps the session connected (and host) for another 5 s
    ws?.close(1000)
    this.transport.close()
    this.clear()
    if (was) this.events.emit('connection.closed', error)
  }
  openSocket() {
    const { url, token } = this.state.connection
    const socketUrl = url.replace(/^http/, 'ws') + '/api/ws' + (token ? '?token=' + encodeURIComponent(token) : '')
    const ws = (this.ws = this.opts.socket ? this.opts.socket(socketUrl) : new WebSocket(socketUrl))
    this.lastMessage = Date.now()
    ws.onmessage = (e) => {
      this.lastMessage = Date.now()
      const { event, payload } = JSON.parse(e.data)
      this.onMessage(event, payload)
    }
    ws.onclose = () => this.ws === ws && this.onSocketLost()
    // a dropped network often never closes the socket; give up on it and reconnect
    clearInterval(this.staleTimer)
    this.staleTimer = window.setInterval(() => {
      if (this.ws === ws && Date.now() - this.lastMessage > STALE_MS) {
        this.ws = null
        ws.close()
        this.onSocketLost()
      }
    }, 5000)
  }
  // the transport is left alone: its stream may well outlive the socket (the last picture stays
  // while the socket reconnects, and a peer that fails meanwhile re-requests itself through
  // session.send, which drops until the socket is back); the reconnect's system/init then
  // starts it over with transport.connect()
  onSocketLost() {
    this.ws = null
    this.introduced = false
    this.resume ||= this.state.video.playing
    if (!this.wanted) return
    this.patch('connection', { status: 'connecting' })
    if (++this.attempts > RECONNECT_MAX) return this.close(new Error('connection lost'))
    // a deleted session never comes back; anything else is worth retrying. The lookup is bounded:
    // on a black-holed network a fetch can otherwise hang for minutes
    const gen = this.reconnectGen
    this.api
      .req('GET', '/whoami', undefined, { signal: AbortSignal.timeout(5000) })
      .then(
        () => true,
        (err) => !(err instanceof ApiError && err.status === 401),
      )
      .then((retry) => {
        if (!this.wanted || gen !== this.reconnectGen) return
        if (!retry) return this.close(new Error('session expired'))
        this.reconnectTimer = window.setTimeout(
          () => this.openSocket(),
          RECONNECT_BACKOFF_MS * Math.min(this.attempts, 4),
        )
      })
  }
  send(event, payload) {
    if (this.ws?.readyState !== 1) return false
    this.ws.send(JSON.stringify({ event, payload }))
    return true
  }
  // the stream: connected only once the transport is; its status counts while the socket is up
  onTransportState(s) {
    const playable = s.video.playable && !this.state.video.playable // a stream arrived (or a new one)
    this.patch('video', s.video)
    if (playable) {
      if (this.opts.autoplay || this.resume) this.transport.setPlaying(true).catch(() => {})
      this.resume = false
    }
    if (!this.wanted || !this.introduced) return
    if (s.status === 'connected') this.attempts = 0
    this.patch('connection', {
      status: s.status === 'connected' || s.status === 'unavailable' ? 'connected' : 'connecting',
    })
  }
  // what the transport gets of this session, once the server has introduced it (system/init)
  sessionInfo(init) {
    return {
      url: this.state.connection.url,
      token: this.state.connection.token,
      init,
      send: (event, payload) => this.send(event, payload),
      on: (event, cb) => this.messages.on(event, cb),
    }
  }
  /////////////////////////////
  // websocket events -> state
  /////////////////////////////
  // every message goes to the transport's subscribers first (signal/*); the rest is the room.
  // What one message changes is one setState, so subscribers never see it half-applied.
  onMessage(event, p) {
    this.messages.emit(event, p)
    const { state, store, events } = this
    switch (event) {
      case 'system/init':
        store.setState({
          session_id: p.session_id,
          control: {
            ...state.control,
            touch: !!p.touch_events,
            host_id: p.control_host?.has_host ? p.control_host.host_id : null,
          },
          screen: { ...state.screen, size: p.screen_size },
          sessions: p.sessions ?? {},
          settings: p.settings,
        })
        this.introduced = true
        this.transport.connect(this.sessionInfo(p)).catch((err) => this.close(err))
        break
      case 'system/admin':
        this.patch('screen', {
          configurations: [...(p.screen_sizes_list ?? [])].sort(
            (a, b) => b.width - a.width || b.height - a.height || b.rate - a.rate,
          ),
        })
        events.emit('room.broadcast.status', p.broadcast_status?.is_active, p.broadcast_status?.url)
        break
      case 'system/settings': {
        const { id, ...settings } = p
        store.setState({ settings })
        events.emit('room.settings.updated', settings, id)
        break
      }
      case 'system/disconnect':
        this.close(new Error(p.message))
        break
      case 'system/heartbeat':
        // lets proxies see client->server traffic; the server ignores the payload
        this.send('client/heartbeat')
        break
      case 'session/created':
        store.setState({ sessions: { ...state.sessions, [p.id]: p } })
        events.emit('session.created', p.id)
        break
      case 'session/deleted': {
        const sessions = { ...state.sessions }
        delete sessions[p.id]
        store.setState({ sessions })
        events.emit('session.deleted', p.id)
        break
      }
      case 'session/profile': {
        const { id, ...profile } = p
        if (!state.sessions[id]) return
        store.setState({ sessions: { ...state.sessions, [id]: { ...state.sessions[id], profile } } })
        events.emit('session.updated', id)
        break
      }
      case 'session/state': {
        const { id, ...st } = p
        if (!state.sessions[id]) return
        store.setState({ sessions: { ...state.sessions, [id]: { ...state.sessions[id], state: st } } })
        events.emit('session.updated', id)
        break
      }
      case 'session/cursors':
        break // inactive cursors: not shown by this client
      case 'control/host':
        this.patch('control', { host_id: p.has_host ? p.host_id : null })
        events.emit('room.control.host', p.has_host, p.host_id, p.id)
        break
      case 'control/request':
        events.emit('room.control.request', p.id)
        break
      case 'screen/updated': {
        const { id, ...size } = p
        this.patch('screen', { size })
        events.emit('room.screen.updated', size.width, size.height, size.rate, id)
        break
      }
      case 'clipboard/updated':
        this.patch('control', { clipboard: { text: p.text } })
        this.clipboardAt = Date.now()
        navigator.clipboard?.writeText(p.text).catch(() => {}) // only over https
        events.emit('room.clipboard.updated', p.text)
        break
      case 'broadcast/status':
        events.emit('room.broadcast.status', p.is_active, p.url)
        break
      case 'send/unicast':
        events.emit('receive.unicast', p.sender, p.subject, p.body)
        break
      case 'send/broadcast':
        events.emit('receive.broadcast', p.sender, p.subject, p.body)
        break
      default:
        events.emit('message', event, p)
    }
  }
  clear() {
    const { state } = this
    this.store.setState({
      connection: { ...state.connection, status: 'disconnected' },
      control: { ...state.control, host_id: null, clipboard: null },
      screen: { ...state.screen, configurations: [] },
      session_id: null,
      sessions: {},
      settings: defaultSettings(),
    })
  }
  /////////////////////////////
  // control
  /////////////////////////////
  request() {
    this.send('control/request')
  }
  release() {
    this.send('control/release')
  }
  // local lock: keep control but stop sending input
  lock() {
    this.patch('control', { locked: true })
  }
  unlock() {
    this.patch('control', { locked: false })
  }
  // types text remotely via the server's clipboard
  paste(text) {
    this.send('control/paste', { text })
  }
  // Before a paste keystroke, with the text the browser's own paste event handed over: the side
  // that copied most recently wins. The remote reports every change of its clipboard; the local
  // clipboard can only be looked at when the browser hands it over, so if the remote changed since
  // the local text was last seen, the remote is taken as fresher and nothing is sent (on https the
  // remote text is also written to the local clipboard, so the two then match). Otherwise the
  // local text becomes the remote clipboard, and this resolves once the server has confirmed it.
  async preparePaste(text) {
    const stale = this.localSeen.at < this.clipboardAt
    const fresh = text !== '' && text !== this.state.control.clipboard?.text && !stale
    this.localSeen = { text, at: Date.now() }
    if (!fresh) return
    this.send('clipboard/set', { text })
    await new Promise((done) => {
      const off = this.events.on('room.clipboard.updated', () => (off(), done()))
      setTimeout(() => (off(), done()), 500)
    })
  }
  setScrollInverse(value = true) {
    this.patch('control', { scroll: { ...this.state.control.scroll, inverse: value } })
  }
  setScrollSensitivity(value) {
    this.patch('control', { scroll: { ...this.state.control.scroll, sensitivity: value } })
  }
  setKeyboard(layout, variant = '') {
    this.patch('control', { keyboard: { layout, variant } })
  }
  sendKeyboardMap() {
    if (this.controlling && this.state.control.keyboard.layout) this.send('keyboard/map', this.state.control.keyboard)
  }
  setScreenSize(width, height, rate) {
    this.send('screen/set', { width, height, rate })
  }
  sendBroadcast(subject, body) {
    this.send('send/broadcast', { subject, body })
  }
  sendUnicast(receiver, subject, body) {
    this.send('send/unicast', { receiver, subject, body })
  }
  async uploadDrop({ x, y, files }) {
    const form = new FormData()
    form.append('x', String(x))
    form.append('y', String(y))
    for (const f of files) form.append('files', f)
    try {
      await this.api.upload('/room/upload/drop', form, (p) => this.events.emit('upload.drop.progress', p))
      this.events.emit('upload.drop.finished')
    } catch (err) {
      this.events.emit('upload.drop.finished', err)
    }
  }
  /////////////////////////////
  // media (through the transport)
  /////////////////////////////
  // when the browser refuses sound, playback starts muted (video.mutedByAutoplay) and unmutes on
  // the first click
  play() {
    return this.transport.setPlaying(true)
  }
  pause() {
    this.transport.setPlaying(false)
  }
  mute() {
    this.transport.setMuted(true)
  }
  unmute() {
    this.transport.setMuted(false)
  }
  setVolume(value) {
    this.transport.setVolume(Math.max(0, Math.min(1, value)))
  }
  // share local media (microphone), on transports that can; returns what stops sharing it
  shareMedia(stream) {
    if (!this.transport.shareMedia) throw new Error('transport cannot send media')
    return this.transport.shareMedia(stream)
  }
}
