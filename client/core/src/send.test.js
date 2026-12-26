import { test, expect } from 'vitest'
import './test/browser.js'
const { NekoClient } = await import('./index.js')

test('send reports whether the websocket accepted a message', () => {
  const client = new NekoClient({ autologin: false, autoconnect: false })
  expect(client.send('chat/message', { text: 'hello' })).toBe(false)
  const sent = []
  client.ws = { readyState: 1, send: (message) => sent.push(JSON.parse(message)) }
  expect(client.send('chat/message', { text: 'hello' })).toBe(true)
  expect(sent).toEqual([{ event: 'chat/message', payload: { text: 'hello' } }])
  client.ws.readyState = 3
  expect(client.send('chat/message', { text: 'again' })).toBe(false)
})
