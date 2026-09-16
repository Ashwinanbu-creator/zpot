import { ChatPanel } from './ChatPanel'
import { PeopleList } from './PeopleList'
import { ReactionLayer } from './ReactionLayer'
import type { ChatMessage, PersonView, Reaction } from '../types'

export type PanelTab = 'chat' | 'people'

type Props = {
  tab: PanelTab
  onTab: (tab: PanelTab) => void
  messages: ChatMessage[]
  localIdentity: string
  people: PersonView[]
  showEmails: boolean
  onSend: (text: string) => void
  onReact: (emoji: string) => void
  reactions: Reaction[]
}

/**
 * The right-hand 25%: chat and the register, as two tabs.
 *
 * The register lives here rather than in a modal over the workspace, and that
 * is a correctness requirement on the host's screen, not a layout preference.
 * Bell publishes the workspace by capturing that rectangle of the window, so
 * *anything* drawn over it is encoded and sent to the class — a floating panel
 * would broadcast every participant's email address to the room the moment the
 * host opened it. Being outside the captured rect is what makes it private; DOM
 * nesting and z-index have nothing to do with it.
 */
export function SidePanel({
  tab,
  onTab,
  messages,
  localIdentity,
  people,
  showEmails,
  onSend,
  onReact,
  reactions,
}: Props) {
  return (
    <aside className="side">
      {/* Outside the chat tab, so reactions keep floating while the register
          is open. */}
      <ReactionLayer reactions={reactions} />
      <div className="panel-tabs" role="tablist">
        <button
          role="tab"
          aria-selected={tab === 'chat'}
          className={tab === 'chat' ? 'on' : ''}
          onClick={() => onTab('chat')}
        >
          Chat
        </button>
        <button
          role="tab"
          aria-selected={tab === 'people'}
          className={tab === 'people' ? 'on' : ''}
          onClick={() => onTab('people')}
        >
          People <span className="count">{people.length}</span>
        </button>
      </div>

      {tab === 'chat' ? (
        <ChatPanel
          messages={messages}
          localIdentity={localIdentity}
          onSend={onSend}
          onReact={onReact}
        />
      ) : (
        <PeopleList people={people} showEmails={showEmails} />
      )}
    </aside>
  )
}
