import { SparkleIcon } from '@phosphor-icons/react'
import { Assistant } from './Assistant'
import { clearAssistant } from './store'
export const assistant = {
  id: 'assistant',
  ns: 'chat',
  tab: { id: 'assistant', label: 'side.assistant', icon: SparkleIcon, component: Assistant },
  init: (neko) => neko.bus.on('logout', () => clearAssistant(neko)),
}
