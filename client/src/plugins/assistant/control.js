// Screen frames are captured only when the user explicitly asks for an action suggestion.
export function captureScreen(client) {
  const video = client.transport.element
  const size = client.state.screen.size
  if (
    client.state.connection.status !== 'connected' ||
    !client.state.video.playing ||
    !video?.videoWidth ||
    !video?.videoHeight
  )
    throw new Error('Start the live screen before sharing a screenshot.')
  const scale = Math.min(1, 1280 / video.videoWidth, 1280 / video.videoHeight)
  const width = Math.max(1, Math.round(video.videoWidth * scale))
  const height = Math.max(1, Math.round(video.videoHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d').drawImage(video, 0, 0, width, height)
  const data = canvas.toDataURL('image/jpeg', 0.7)
  if (!data.startsWith('data:image/jpeg;base64,') || data.length > 900000)
    throw new Error('Could not capture a small enough screenshot.')
  return {
    data,
    width,
    height,
    remoteWidth: size.width,
    remoteHeight: size.height,
    session: client.state.session_id,
    capturedAt: Date.now(),
  }
}

const keys = {
  Enter: 0xff0d,
  Tab: 0xff09,
  Escape: 0xff1b,
  Backspace: 0xff08,
  ArrowUp: 0xff52,
  ArrowDown: 0xff54,
  ArrowLeft: 0xff51,
  ArrowRight: 0xff53,
}

// Treat all model output as untrusted. Only a single strictly validated action is offered.
export function parseSuggestion(content, screen) {
  try {
    const parsed = JSON.parse(content)
    const action = parsed.action
    if (
      typeof parsed.explanation !== 'string' ||
      !parsed.explanation.trim() ||
      parsed.explanation.length > 1000 ||
      !action ||
      typeof action !== 'object'
    )
      return null
    if (action.type === 'click' || action.type === 'move') {
      if (
        !Number.isInteger(action.x) ||
        !Number.isInteger(action.y) ||
        action.x < 0 ||
        action.y < 0 ||
        action.x >= screen.width ||
        action.y >= screen.height
      )
        return null
      return { explanation: parsed.explanation, action: { type: action.type, x: action.x, y: action.y } }
    }
    if (action.type === 'key' && Object.hasOwn(keys, action.key))
      return { explanation: parsed.explanation, action: { type: 'key', key: action.key } }
    if (action.type === 'text' && typeof action.text === 'string' && /^[\x20-\x7e]{1,120}$/.test(action.text))
      return { explanation: parsed.explanation, action: { type: 'text', text: action.text } }
  } catch {
    /* Ordinary chat, malformed JSON, and unsupported actions cannot execute. */
  }
  return null
}

export function performSuggestion(client, pending) {
  const { action, screen } = pending
  const state = client.state
  if (
    !screen.session ||
    !state.session_id ||
    state.session_id !== screen.session ||
    state.control.host_id !== state.session_id ||
    state.control.locked ||
    state.connection.status !== 'connected' ||
    !state.video.playing
  )
    throw new Error('You must hold the room controls and have a live connection to approve an action.')
  if (
    Date.now() - screen.capturedAt > 60000 ||
    Date.now() < screen.capturedAt ||
    state.screen.size.width !== screen.remoteWidth ||
    state.screen.size.height !== screen.remoteHeight
  )
    throw new Error('The screenshot is out of date. Request a new suggestion.')
  if (client.transport.input ? client.transport.input.dc?.readyState !== 'open' : client.ws?.readyState !== 1)
    throw new Error('The input connection is not ready. Request a new suggestion when connected.')
  const valid = parseSuggestion(JSON.stringify({ explanation: 'approved', action }), screen)
  if (!valid) throw new Error('This action is not supported.')
  const input = client.input
  if (action.type === 'click' || action.type === 'move') {
    const x = Math.min(screen.remoteWidth - 1, Math.floor((action.x / screen.width) * screen.remoteWidth))
    const y = Math.min(screen.remoteHeight - 1, Math.floor((action.y / screen.height) * screen.remoteHeight))
    input.move(x, y)
    if (action.type === 'click') {
      try {
        input.button(1, true)
      } finally {
        input.button(1, false)
      }
    }
  } else {
    const values = action.type === 'key' ? [keys[action.key]] : [...action.text].map((char) => char.charCodeAt(0))
    for (const key of values) {
      try {
        input.key(key, true)
      } finally {
        input.key(key, false)
      }
    }
  }
}
