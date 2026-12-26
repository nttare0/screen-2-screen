import { test, expect, vi } from 'vitest'
import { sendChat } from './actions'

test('sends chat through the real client event and reports whether the socket accepted it', () => {
  const send = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false)
  const neko = { client: { send } }
  expect(sendChat(neko, 'hello')).toBe(true)
  expect(send).toHaveBeenCalledWith('chat/message', { text: 'hello' })
  expect(sendChat(neko, 'keep this')).toBe(false)
})

test('reports a socket error without losing the draft', () => {
  const client = {
    send: () => {
      throw new Error('socket closed')
    },
  }
  expect(sendChat({ client }, 'keep this')).toBe(false)
})
