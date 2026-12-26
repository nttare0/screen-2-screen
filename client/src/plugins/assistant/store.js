import { createStore } from 'zustand/vanilla'
import { scoped } from '@/state/app'
import { parseSuggestion, performSuggestion } from './control'

export const assistantStore = scoped(() =>
  createStore(() => ({ messages: [], draft: '', busy: false, error: '', controller: null, pending: null, notice: '' })),
)

export async function askAssistant(neko, screen = null) {
  const store = assistantStore(neko)
  const { draft, messages, busy } = store.getState()
  if (busy || !draft.trim()) return
  const controller = new AbortController()
  const prompt = { role: 'user', content: draft.trim() }
  const context = [
    ...messages.slice(-10).map((message) => ({ ...message, content: message.content.slice(0, 3000) })),
    prompt,
  ]
  store.setState({ busy: true, error: '', controller, pending: null, notice: '' })
  try {
    if (
      screen &&
      (Date.now() - screen.capturedAt > 60000 ||
        Date.now() < screen.capturedAt ||
        neko.client.state.session_id !== screen.session ||
        neko.client.state.connection.status !== 'connected' ||
        !neko.client.state.video.playing ||
        neko.client.state.screen.size.width !== screen.remoteWidth ||
        neko.client.state.screen.size.height !== screen.remoteHeight)
    )
      throw new Error('The screenshot is no longer current. Capture a new one.')
    const headers = { ...neko.client.api.headers(true), 'x-assistant-request': '1' }
    const response = await fetch('/assistant/chat', {
      method: 'POST',
      headers,
      credentials: 'include',
      signal: controller.signal,
      body: JSON.stringify({
        messages: context,
        ...(screen ? { screen: { data: screen.data, width: screen.width, height: screen.height } } : {}),
      }),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(body.error || 'Assistant unavailable. Check the server setup.')
    if (typeof body.content !== 'string' || !body.content.trim()) throw new Error('Invalid assistant response.')
    if (store.getState().controller !== controller) return
    const suggestion = screen ? parseSuggestion(body.content, screen) : null
    store.setState({
      messages: [...context, { role: 'assistant', content: suggestion?.explanation ?? body.content }],
      draft: '',
      error: '',
      pending: suggestion ? { ...suggestion, screen } : null,
    })
  } catch (error) {
    if (store.getState().controller === controller) store.setState({ error: error.message || 'Assistant unavailable.' })
  } finally {
    if (store.getState().controller === controller) store.setState({ busy: false, controller: null })
  }
}

export function clearAssistant(neko) {
  const store = assistantStore(neko)
  store.getState().controller?.abort()
  store.setState({ messages: [], draft: '', busy: false, error: '', controller: null, pending: null, notice: '' })
}

export function approveAssistantAction(neko) {
  const store = assistantStore(neko)
  const pending = store.getState().pending
  if (!pending) return
  // Consume before executing: one approval can never replay an action.
  store.setState({ pending: null, error: '' })
  try {
    performSuggestion(neko.client, pending)
    store.setState({ notice: 'Action sent. Check the shared screen to verify the result.' })
  } catch (error) {
    store.setState({ error: error.message || 'Could not perform the action.' })
  }
}
