import { test, expect, vi } from 'vitest'
import { assistantStore, askAssistant, clearAssistant } from './store'
import { captureScreen } from './control'
const make = () => ({ client: { api: { headers: () => ({ 'Content-Type': 'application/json' }) } } })

test('sends only the assistant conversation and retains drafts on errors', async () => {
  const neko = make()
  const store = assistantStore(neko)
  store.setState({ draft: 'Hello' })
  const mock = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Not configured' }), { status: 503 }))
    .mockResolvedValueOnce(Response.json({ content: 'Hi back' }))
  vi.stubGlobal('fetch', mock)
  await askAssistant(neko)
  expect(store.getState().draft).toBe('Hello')
  expect(store.getState().error).toBe('Not configured')
  await askAssistant(neko)
  expect(store.getState().messages).toEqual([
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Hi back' },
  ])
  expect(store.getState().draft).toBe('')
  expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual({ messages: [{ role: 'user', content: 'Hello' }] })
  clearAssistant(neko)
  expect(store.getState().messages).toEqual([])
  vi.unstubAllGlobals()
})

test('shares a frame only by request and stages a suggestion without executing it', async () => {
  const neko = make()
  neko.client.state = {
    connection: { status: 'connected' },
    video: { playing: true },
    session_id: 'me',
    screen: { size: { width: 1600, height: 900 } },
  }
  neko.client.transport = { element: { videoWidth: 1600, videoHeight: 900 } }
  const drawImage = vi.fn()
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => ({ drawImage }), toDataURL: () => 'data:image/jpeg;base64,YWJj' }),
  })
  const fetchMock = vi.fn().mockResolvedValue(
    Response.json({
      content: JSON.stringify({ explanation: 'Click this', action: { type: 'click', x: 200, y: 100 } }),
    }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const store = assistantStore(neko)
  store.setState({ draft: 'Click the button' })
  const frame = captureScreen(neko.client)
  await askAssistant(neko, frame)
  const request = JSON.parse(fetchMock.mock.calls[0][1].body)
  expect(request.screen).toEqual({ data: 'data:image/jpeg;base64,YWJj', width: 1280, height: 720 })
  expect(drawImage).toHaveBeenCalledOnce()
  expect(store.getState().pending.action).toEqual({ type: 'click', x: 200, y: 100 })
  expect(store.getState().messages.at(-1).content).toBe('Click this')
  clearAssistant(neko)
  expect(store.getState().pending).toBeNull()
  vi.unstubAllGlobals()
})

test('does not send an expired or changed screenshot', async () => {
  const neko = make()
  neko.client.state = {
    connection: { status: 'connected' },
    video: { playing: true },
    session_id: 'me',
    screen: { size: { width: 1600, height: 900 } },
  }
  const store = assistantStore(neko)
  store.setState({ draft: 'Review' })
  const mock = vi.fn()
  vi.stubGlobal('fetch', mock)
  const screen = { capturedAt: Date.now() - 61000, session: 'me', remoteWidth: 1600, remoteHeight: 900 }
  await askAssistant(neko, screen)
  expect(mock).not.toHaveBeenCalled()
  expect(store.getState().error).toMatch(/no longer current/)
  screen.capturedAt = Date.now()
  neko.client.state.session_id = 'different-session'
  await askAssistant(neko, screen)
  expect(mock).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})
