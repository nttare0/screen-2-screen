// Development-only component fixture for Playwright. It is not imported by the production app.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { NekoProvider } from '@/state/provider'
import { Assistant } from '@/plugins/assistant/Assistant'

export function mountAssistantFixture() {
  if (!import.meta.env.DEV) throw new Error('Test fixture is only available in development')
  const canvas = document.createElement('canvas')
  canvas.width = 800
  canvas.height = 450
  canvas.videoWidth = canvas.width
  canvas.videoHeight = canvas.height
  const events = []
  const neko = {
    client: {
      state: {
        session_id: 'test-session',
        connection: { status: 'connected' },
        control: { host_id: 'test-session', locked: false },
        video: { playing: true },
        screen: { size: { width: 1600, height: 900 } },
      },
      api: { headers: () => ({ 'content-type': 'application/json' }) },
      transport: { element: canvas, input: { dc: { readyState: 'open' } } },
      input: {
        move: (...args) => events.push(['move', ...args]),
        button: (...args) => events.push(['button', ...args]),
        key: (...args) => events.push(['key', ...args]),
      },
    },
  }
  const box = document.createElement('div')
  box.style.cssText = 'position:fixed;inset:0;z-index:9999;background:white;display:flex'
  document.body.append(box)
  createRoot(box).render(
    <NekoProvider neko={neko}>
      <Assistant />
    </NekoProvider>,
  )
  window.assistantFixtureEvents = events
}
