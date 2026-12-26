import { useState } from 'react'
import { useStore } from 'zustand'
import { useNeko } from '@/state/provider'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { assistantStore, askAssistant, clearAssistant, approveAssistantAction } from './store'
import { captureScreen } from './control'

export function Assistant() {
  const neko = useNeko()
  const store = assistantStore(neko)
  const { messages, draft, busy, error, pending, notice } = useStore(store)
  const [shareScreen, setShareScreen] = useState(false)
  const [preview, setPreview] = useState(null)
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col" data-testid="assistant">
      <div className="border-b px-4 py-3 text-xs leading-5 text-muted-foreground">
        Only messages you enter here are sent to the configured AI provider; the screen and room chat are not sent
        automatically. AI can make mistakes. Avoid sharing sensitive information.
      </div>
      <div
        className="workspace-scroll min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
        aria-live="polite"
        aria-label="Assistant conversation"
      >
        {messages.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Ask a question to get started. Your room administrator must configure an AI provider first.
          </p>
        )}
        {messages.map((message, index) => (
          <div key={index} className="rounded-lg border bg-muted/30 p-3 text-sm">
            <p className="mb-1 text-xs font-semibold">{message.role === 'user' ? 'You' : 'Assistant'}</p>
            <p className="whitespace-pre-wrap break-words">{message.content}</p>
          </div>
        ))}
        {busy && (
          <p className="text-xs text-muted-foreground" role="status">
            Waiting for the assistant…
          </p>
        )}
      </div>
      {pending && (
        <div className="space-y-2 border-t p-3 text-xs" data-testid="assistant-proposal">
          <p className="font-semibold">Review one suggested action</p>
          <p>
            Screen contents may have changed. Check the current screen before approving; suggestions expire after one
            minute.
          </p>
          <div className="relative inline-block max-w-full overflow-hidden rounded border align-top">
            <img
              src={pending.screen.data}
              alt="Screenshot sent to the AI for this suggestion"
              className="max-h-40 max-w-full w-auto"
            />
            {'x' in pending.action && (
              <span
                aria-hidden="true"
                className="absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-red-600 shadow"
                style={{
                  left: `${(pending.action.x / pending.screen.width) * 100}%`,
                  top: `${(pending.action.y / pending.screen.height) * 100}%`,
                }}
              />
            )}
          </div>
          <p>
            Action: <strong>{pending.action.type}</strong>
            {'x' in pending.action
              ? ` at (${pending.action.x}, ${pending.action.y}) in the screenshot`
              : pending.action.key
                ? ` — ${pending.action.key}`
                : ''}
          </p>
          {pending.action.type === 'text' && (
            <pre className="overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2">
              {JSON.stringify(pending.action.text)}
            </pre>
          )}
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => store.setState({ pending: null })}>
              Reject
            </Button>
            <Button type="button" size="sm" onClick={() => approveAssistantAction(neko)}>
              Approve and perform
            </Button>
          </div>
        </div>
      )}
      <form
        className="space-y-2 border-t p-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (!shareScreen) {
            void askAssistant(neko)
            return
          }
          setShareScreen(false)
          try {
            setPreview(captureScreen(neko.client))
          } catch (error) {
            store.setState({ error: error.message || 'Could not capture the screen.' })
          }
        }}
      >
        {preview && (
          <div className="space-y-2 rounded-lg border p-3" role="group" aria-label="Review screenshot before sending">
            <p className="text-xs font-semibold">Review before sending</p>
            <p className="text-xs text-muted-foreground">
              This image and your message will leave the room and be sent to the AI provider. Check for passwords,
              private messages, or other sensitive information.
            </p>
            <img src={preview.data} alt="Screenshot to send to the AI provider" className="max-h-36 max-w-full" />
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setPreview(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  const frame = preview
                  setPreview(null)
                  void askAssistant(neko, frame)
                }}
              >
                Send screenshot
              </Button>
            </div>
          </div>
        )}
        {notice && (
          <p role="status" className="text-xs text-muted-foreground">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <Textarea
          aria-label="Message the assistant"
          placeholder="Ask the assistant…"
          value={draft}
          maxLength={3000}
          disabled={busy || !!preview}
          onChange={(event) => store.setState({ draft: event.target.value })}
        />
        <label className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
          <input
            type="checkbox"
            checked={shareScreen}
            disabled={busy || !!preview}
            onChange={(event) => setShareScreen(event.target.checked)}
            className="mt-1"
          />
          Send one screenshot to the AI provider to suggest an action (may include sensitive information). Each action
          requires approval.
        </label>
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setPreview(null)
              clearAssistant(neko)
            }}
          >
            Clear conversation
          </Button>
          <Button type="submit" size="sm" disabled={busy || !!preview || !draft.trim()}>
            Send
          </Button>
        </div>
      </form>
    </div>
  )
}
