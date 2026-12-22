import type { Room } from 'livekit-client'
import { persisted } from './workspaceStore'

type Pair = {
  id: string
  timestamp: number
  bytesReceived: number
  bytesSent: number
  currentRoundTripTime?: number
  availableOutgoingBitrate?: number
  localCandidateId: string
  remoteCandidateId: string
}

type MeetingNetwork = {
  sampledAt: number
  latencyMs: number | null
  sentBps: number | null
  receivedBps: number | null
  availableSendBps: number | null
  connection: string | null
  region: string | null
  cipher: string | null
}

export const meetingNetworkStore = persisted<MeetingNetwork | null>(
  'bell3.meetingNetwork',
  null,
  (value): value is MeetingNetwork | null => value === null ||
    (typeof value === 'object' && typeof (value as MeetingNetwork).sampledAt === 'number'),
  true,
)

export function watchMeetingNetwork(room: Room) {
  const previous = new Map<string, Pair>()
  let stopped = false
  let busy = false
  const sample = async () => {
    const manager = room.engine.pcManager
    if (stopped || busy || !manager) return
    busy = true
    try {
      const reports = await Promise.allSettled([manager.publisher.getStats(), manager.subscriber?.getStats()])
      if (stopped) return
      const connections = new Set<string>()
      let latencyMs: number | null = null
      let sentBps: number | null = null
      let receivedBps: number | null = null
      let availableSendBps: number | null = null
      let cipher: string | null = null
      let hasSample = false
      reports.forEach((result, index) => {
        if (result.status !== 'fulfilled' || !result.value) return
        const report = result.value
        const used = new Set<string>()
        report.forEach((transport) => {
          if (transport.type !== 'transport' || !transport.selectedCandidatePairId || used.has(transport.selectedCandidatePairId)) return
          const pair = report.get(transport.selectedCandidatePairId) as Pair | undefined
          if (!pair) return
          hasSample = true
          used.add(pair.id)
          const key = `${index}:${pair.id}`
          const last = previous.get(key)
          previous.set(key, pair)
          if (last && pair.timestamp > last.timestamp) {
            const scale = 8000 / (pair.timestamp - last.timestamp)
            sentBps = (sentBps ?? 0) + Math.max(0, pair.bytesSent - last.bytesSent) * scale
            receivedBps = (receivedBps ?? 0) + Math.max(0, pair.bytesReceived - last.bytesReceived) * scale
          }
          if (typeof pair.currentRoundTripTime === 'number') latencyMs = Math.max(latencyMs ?? 0, pair.currentRoundTripTime * 1000)
          if (index === 0 && typeof pair.availableOutgoingBitrate === 'number') availableSendBps = pair.availableOutgoingBitrate
          const local = report.get(pair.localCandidateId)
          const remote = report.get(pair.remoteCandidateId)
          const protocol = local?.protocol?.toUpperCase()
          if (protocol) {
            const isRelay = local?.candidateType === 'relay' || remote?.candidateType === 'relay'
            connections.add(isRelay ? `TURN relay · ${local?.relayProtocol?.toUpperCase() ?? protocol}` : `Direct · ${protocol}`)
          }
          cipher ??= transport.srtpCipher || null
        })
      })
      if (!stopped && hasSample) {
        meetingNetworkStore.set({
          sampledAt: Date.now(), latencyMs, sentBps, receivedBps, availableSendBps,
          connection: [...connections].join(', ') || null,
          region: room.serverInfo?.region || null,
          cipher,
        })
      }
    } finally {
      busy = false
    }
  }
  const run = () => { void sample().catch(() => undefined) }
  run()
  const timer = window.setInterval(run, 4000)
  return () => {
    stopped = true
    window.clearInterval(timer)
  }
}
