import type { MicrophoneInputSelection } from '../shared/types'

/** Self-contained for contextBridge serialization into the real page world. */
export function installChatGPTMicrophoneGate(options?: { initialTracks?: MediaStreamTrack[]; initialActive?: boolean }): { ok: boolean; message?: string } {
  const page = window as Window & { __speaksubMicrophoneGate?: { version?: number; setActive: (active: boolean) => { ok: boolean }; setInputDevice: (selection: MicrophoneInputSelection) => { ok: boolean }; status?: () => { active: boolean; liveTracks: number; enabledTracks: number } } }
  const previous = page.__speaksubMicrophoneGate
  if (previous?.version === 2) return { ok: true }
  const original = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices)
  if (!original) return { ok: false, message: '当前网页无法使用麦克风，请检查浏览器权限。' }
  const tracks = new Set<MediaStreamTrack>()
  let active = options?.initialActive ?? previous?.status?.().active ?? true
  previous?.setActive(active)
  const register = (track: MediaStreamTrack) => {
    if (tracks.has(track)) return
    track.enabled = active; tracks.add(track)
    track.addEventListener('ended', () => tracks.delete(track), { once: true })
  }
  options?.initialTracks?.forEach(register)
  // The provider can send cloned tracks while retaining the original stream.
  // Native MediaStream.clone() bypasses the JavaScript track.clone() method,
  // so both entry points must carry the microphone gate to their descendants.
  if (typeof MediaStreamTrack !== 'undefined') {
    const cloneTrack = MediaStreamTrack.prototype.clone
    MediaStreamTrack.prototype.clone = function () {
      const cloned = cloneTrack.call(this)
      if (tracks.has(this)) register(cloned)
      return cloned
    }
  }
  if (typeof MediaStream !== 'undefined') {
    const cloneStream = MediaStream.prototype.clone
    MediaStream.prototype.clone = function () {
      const originalAudio = this.getAudioTracks(), cloned = cloneStream.call(this)
      const allManaged = originalAudio.length > 0 && originalAudio.every(track => tracks.has(track))
      const devices = new Set(originalAudio.filter(track => tracks.has(track)).map(track => track.getSettings().deviceId).filter(Boolean))
      cloned.getAudioTracks().forEach(track => { if (allManaged || (track.getSettings().deviceId && devices.has(track.getSettings().deviceId))) register(track) })
      return cloned
    }
  }
  let inputDevice: MicrophoneInputSelection | undefined
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    let normalized = constraints
    if (constraints?.audio && inputDevice) {
      let deviceId = inputDevice.deviceId
      if (deviceId !== 'default') {
        let devices = await navigator.mediaDevices.enumerateDevices()
        let bootstrap: MediaStream | undefined
        try {
          if (!devices.some(device => device.kind === 'audioinput' && device.label)) {
            bootstrap = await original({ audio: true })
            devices = await navigator.mediaDevices.enumerateDevices()
          }
          const matches = devices.filter(device => device.kind === 'audioinput' && !['default', 'communications'].includes(device.deviceId) && device.label === inputDevice!.label)
          const match = matches[inputDevice.labelIndex]
          if (!match) throw new Error('选择的麦克风不可用，请在 SpeakHub 设置中重新选择语音输入设备。')
          deviceId = match.deviceId
        } finally { bootstrap?.getTracks().forEach(track => track.stop()) }
      }
      normalized = { ...constraints, audio: { ...(typeof constraints.audio === 'object' ? constraints.audio : {}), deviceId: { exact: deviceId } } }
    } else if (constraints && constraints.audio && typeof constraints.audio === 'object') {
      const device = constraints.audio.deviceId
      const communicationsOnly = (value: unknown): boolean => value === 'communications' || (Array.isArray(value) && value.length === 1 && value[0] === 'communications')
      let replacement: ConstrainDOMString | undefined
      if (communicationsOnly(device)) replacement = 'default'
      else if (device && typeof device === 'object' && !Array.isArray(device)) {
        if (communicationsOnly(device.exact)) replacement = { ...device, exact: 'default' }
        else if (communicationsOnly(device.ideal)) replacement = { ...device, ideal: 'default' }
      }
      if (replacement !== undefined) normalized = { ...constraints, audio: { ...constraints.audio, deviceId: replacement } }
    }
    const stream = await original(normalized)
    if (constraints && constraints.audio !== false) for (const track of stream.getAudioTracks()) {
      register(track)
    }
    return stream
  }
  page.__speaksubMicrophoneGate = {
    version: 2,
    setActive(next) { active = Boolean(next); previous?.setActive(active); for (const track of tracks) track.enabled = active; return { ok: true } },
    setInputDevice(selection) { inputDevice = { ...selection }; previous?.setInputDevice(selection); return { ok: true } },
    status() { const live = [...tracks].filter(t => t.readyState !== 'ended'); return { active, liveTracks: live.length, enabledTracks: live.filter(t => t.enabled).length } }
  }
  return { ok: true }
}
