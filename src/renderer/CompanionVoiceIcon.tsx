export function CompanionVoiceIcon({ kind = 'microphone' }: { kind?: 'microphone' | 'arrow' | 'pause' }) {
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{kind === 'arrow' ? <path d="M5 12h14m-5-5 5 5-5 5"/> : kind === 'pause' ? <path d="M8 5v14M16 5v14"/> : <><rect x="8" y="3" width="8" height="12" rx="4"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/></>}</svg>
}
