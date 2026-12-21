import type { ReactNode } from 'react'
import type { Track } from 'livekit-client'
import { useState } from 'react'

import { ChatPanel } from './ChatPanel'
import { PopoutWindow } from './PopoutWindow'
import { ExpandIcon } from './Icons'
import { PeopleList } from './PeopleList'
import { ReactionLayer } from './ReactionLayer'
import { MeetingNotesPanel, MeetingTasksPanel } from '../apps/MeetingPanels'
import type { ChatMessage, PersonView, Reaction, Role } from '../types'

export type PanelTab = 'chat' | 'people' | 'notes' | 'tasks'

type Props = {
  tab: PanelTab
  onTab: (tab: PanelTab) => void
  messages: ChatMessage[]
  localIdentity: string
  people: PersonView[]
  showEmails: boolean
  cameraTracks?: Record<string, Track>
  /** Our own camera; see PeopleList for why it cannot come from cameraTracks. */
  localCameraTrack?: Track | null
  /** From the room, not the roster — see ChatPanel for why. */
  localRole: Role
  onSend: (text: string) => void
  onSendAttachment: (file: File, onProgress?: (progress: number) => void) => Promise<void>
  onMsgReact: (message: ChatMessage, emoji: string) => void
  onDelete: (message: ChatMessage) => void
  canModerate?: boolean
  /**
   * Whether this person may take the register out into its own window.
   *
   * The host, in practice. It is their instrument — the faces, the mute, the
   * remove — and the one thing worth having open on a second screen.
   */
  canPopOut?: boolean
  /** The register is out in its own window. Controlled by the screen. */
  peopleDetached?: boolean
  onPeopleDetached?: (out: boolean) => void
  canAppointAdmins?: boolean
  onSetAdmin?: (identity: string, admin: boolean) => void
  onSetMuted?: (identity: string, muted: boolean) => void
  onRemovePerson?: (identity: string, name: string) => void
  onMuteAll?: (muted: boolean) => void
  /**
   * A full-width control between the panel body and the button grid.
   *
   * Raise hand lives here rather than among the icon buttons: it is the one
   * thing a student reaches for in a hurry, and a wide target directly under
   * the message box is easier to hit than a sixth square in a grid of five.
   */
  banner?: ReactNode
  onReact: (emoji: string) => void
  reactions: Reaction[]
  /** The control group, docked at the foot of this column. */
  controls?: ReactNode
  /** Zpot 3: show Notes and Tasks tabs, filed under this meeting. */
  workspace?: { code: string; name: string }
}

/**
 * The right-hand column: chat, the register, and the controls beneath them.
 *
 * The register lives here rather than in a modal over the workspace, and that
 * is a correctness requirement on the host's screen, not a layout preference.
 * Zpot publishes the workspace by capturing that rectangle of the window, so
 * *anything* drawn over it is encoded and sent to the class — a floating panel
 * would broadcast every participant's email address to the room the moment the
 * host opened it. Being outside the captured rect is what makes it private; DOM
 * nesting and z-index have nothing to do with it.
 *
 * The controls are down here for the same reason, and one more: the recording
 * clock and the green-screen sliders are the host's own business, and the foot
 * of this column is the nearest place to the workspace that is still outside it.
 */
export function SidePanel({
  tab,
  onTab,
  messages,
  localIdentity,
  people,
  showEmails,
  cameraTracks,
  localCameraTrack,
  localRole,
  onSend,
  onSendAttachment,
  onMsgReact,
  onDelete,
  canModerate,
  canPopOut,
  peopleDetached,
  onPeopleDetached,
  canAppointAdmins,
  onSetAdmin,
  onSetMuted,
  onRemovePerson,
  onMuteAll,
  banner,
  onReact,
  reactions,
  controls,
  workspace,
}: Props) {
  const poppedOut = Boolean(peopleDetached)
  const setPoppedOut = (out: boolean) => onPeopleDetached?.(out)

  const register = (
    <PeopleList
      people={people}
      showEmails={showEmails}
      cameraTracks={cameraTracks}
      localCameraTrack={localCameraTrack}
      canModerate={canModerate}
      canAppointAdmins={canAppointAdmins}
      onSetAdmin={onSetAdmin}
      onSetMuted={onSetMuted}
      onRemove={onRemovePerson}
      onMuteAll={onMuteAll}
    />
  )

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
        {/*
          Drag this tab out of the window and the register follows.
          There is no button for it any more: a control that says "maximise"
          described the mechanism rather than the intent, and the intent is
          "put the faces over there". Dropping it anywhere outside Zpot opens
          it as a window the host can move to another screen. The way back is
          the People chip in the title bar.
        */}
        <button
          role="tab"
          aria-selected={tab === 'people'}
          className={`${tab === 'people' ? 'on' : ''}${canPopOut ? ' draggable' : ''}`}
          onClick={() => onTab('people')}
          draggable={canPopOut && !poppedOut}
          onDragStart={(e) => {
            // Something has to be on the transfer or Chrome cancels the drag.
            e.dataTransfer.setData('text/plain', 'bell-people')
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragEnd={(e) => {
            // `none` means it was let go somewhere that would not take it —
            // outside the window, or over anything that is not a drop target.
            // That is the gesture: take this away from here.
            if (e.dataTransfer.dropEffect === 'none') setPoppedOut(true)
          }}
          title={
            canPopOut
              ? 'Drag this out of the window to put the register on another screen'
              : undefined
          }
        >
          People <span className="count">{people.length}</span>
        </button>
        {workspace && (
          <>
            <button role="tab" aria-selected={tab === 'notes'} className={tab === 'notes' ? 'on' : ''} onClick={() => onTab('notes')}>
              Notes
            </button>
            <button role="tab" aria-selected={tab === 'tasks'} className={tab === 'tasks' ? 'on' : ''} onClick={() => onTab('tasks')}>
              Tasks
            </button>
          </>
        )}

      </div>

      {tab === 'notes' && workspace ? (
        <MeetingNotesPanel meeting={workspace} />
      ) : tab === 'tasks' && workspace ? (
        <MeetingTasksPanel meeting={workspace} />
      ) : tab === 'chat' || tab === 'notes' || tab === 'tasks' ? (
        <ChatPanel
          messages={messages}
          localIdentity={localIdentity}
          localRole={localRole}
          canModerate={canModerate}
          onSend={onSend}
          onSendAttachment={onSendAttachment}
          trailing={banner}
          onReact={onReact}
          onMsgReact={onMsgReact}
          onDelete={onDelete}
        />
      ) : poppedOut ? (
        <div className="people-elsewhere">
          <p>The register is in its own window.</p>
          <button className="btn" onClick={() => setPoppedOut(false)}>
            Bring it back
          </button>
        </div>
      ) : (
        register
      )}

      {/*
        Rendered outside the tabs on purpose: with the register in its own
        window the host can sit on Chat and still watch every face. It is the
        same element either way, so nothing is re-created and nobody's camera
        blinks when it moves.
      */}
      {poppedOut && (
        <PopoutWindow title="Zpot — People" onClose={() => setPoppedOut(false)}>
          <div className="popout-people">{register}</div>
        </PopoutWindow>
      )}

      {controls}
    </aside>
  )
}
