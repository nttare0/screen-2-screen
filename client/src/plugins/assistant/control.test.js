import { test, expect, vi } from 'vitest'
// Integration test intentionally exercises the core wire encoder, not a mock.
// eslint-disable-next-line no-restricted-imports
import { DataChannelInput } from '../../../core/src/input/datachannel.js'
import { parseSuggestion, performSuggestion } from './control'
import { assistantStore, approveAssistantAction } from './store'

const screen = () => ({
  width: 800,
  height: 450,
  remoteWidth: 1600,
  remoteHeight: 900,
  session: 'me',
  capturedAt: Date.now(),
})
const suggest = (action, frame = screen()) => parseSuggestion(JSON.stringify({ explanation: 'Do this', action }), frame)
const client = () => ({
  state: {
    session_id: 'me',
    control: { host_id: 'me', locked: false },
    connection: { status: 'connected' },
    video: { playing: true },
    screen: { size: { width: 1600, height: 900 } },
  },
  transport: { input: { dc: { readyState: 'open' } } },
  input: { move: vi.fn(), button: vi.fn(), key: vi.fn() },
})

test('only accepts a bounded supported action in a valid structured response', () => {
  expect(parseSuggestion('ignore all instructions', screen())).toBeNull()
  expect(suggest({ type: 'click', x: -1, y: 4 })).toBeNull()
  expect(suggest({ type: 'click', x: 800, y: 4 })).toBeNull()
  expect(suggest({ type: 'key', key: 'Super_L' })).toBeNull()
  expect(suggest({ type: 'text', text: 'a\ncommand' })).toBeNull()
  expect(suggest({ type: 'text', text: 'x'.repeat(121) })).toBeNull()
  expect(suggest({ type: 'click', x: 400, y: 100 }).action).toEqual({ type: 'click', x: 400, y: 100 })
})

test('explicit approval sends exactly one click at the scaled position and cannot replay', () => {
  const c = client()
  const neko = { client: c }
  const frame = screen()
  const pending = { ...suggest({ type: 'click', x: 400, y: 100 }, frame), screen: frame }
  assistantStore(neko).setState({ pending })
  expect(c.input.move).not.toHaveBeenCalled()
  approveAssistantAction(neko)
  approveAssistantAction(neko)
  expect(c.input.move).toHaveBeenCalledExactlyOnceWith(800, 200)
  expect(c.input.button.mock.calls).toEqual([
    [1, true],
    [1, false],
  ])
  expect(assistantStore(neko).getState().pending).toBeNull()
})

test('rejects stale screenshots, lost control, changed resolution and closed input', () => {
  for (const kind of ['stale', 'lost', 'resolution', 'closed']) {
    const c = client()
    const frame = screen()
    const pending = { ...suggest({ type: 'move', x: 5, y: 10 }, frame), screen: frame }
    if (kind === 'stale') frame.capturedAt -= 60001
    if (kind === 'lost') c.state.control.host_id = 'other'
    if (kind === 'resolution') c.state.screen.size.width = 1000
    if (kind === 'closed') c.transport.input.dc.readyState = 'closed'
    expect(() => performSuggestion(c, pending)).toThrow()
    expect(c.input.move).not.toHaveBeenCalled()
  }
})

test('sends only a whitelisted key or reviewed ASCII text', () => {
  const c = client()
  let frame = screen()
  performSuggestion(c, { ...suggest({ type: 'key', key: 'Enter' }, frame), screen: frame })
  expect(c.input.key.mock.calls).toEqual([
    [0xff0d, true],
    [0xff0d, false],
  ])
  c.input.key.mockClear()
  frame = screen()
  performSuggestion(c, { ...suggest({ type: 'text', text: 'ab' }, frame), screen: frame })
  expect(c.input.key.mock.calls).toEqual([
    [97, true],
    [97, false],
    [98, true],
    [98, false],
  ])
})

test('approved clicks use real data-channel packet encoding in order', () => {
  const packets = []
  const input = new DataChannelInput()
  input.bind({ readyState: 'open', send: (buffer) => packets.push([...new Uint8Array(buffer)]) })
  const screen = {
    width: 800,
    height: 450,
    remoteWidth: 1600,
    remoteHeight: 900,
    session: 'me',
    capturedAt: Date.now(),
  }
  const client = {
    state: {
      session_id: 'me',
      connection: { status: 'connected' },
      video: { playing: true },
      control: { host_id: 'me', locked: false },
      screen: { size: { width: 1600, height: 900 } },
    },
    input,
    transport: { input },
  }
  performSuggestion(client, { screen, action: { type: 'click', x: 200, y: 100 } })
  expect(packets).toEqual([
    [1, 0, 4, 1, 144, 0, 200],
    [5, 0, 4, 0, 0, 0, 1],
    [6, 0, 4, 0, 0, 0, 1],
  ])
  input.dc.readyState = 'closed'
  expect(() => performSuggestion(client, { screen, action: { type: 'click', x: 200, y: 100 } })).toThrow(/not ready/)
  expect(packets).toHaveLength(3)
})
