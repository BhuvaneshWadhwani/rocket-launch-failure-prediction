/**
 * The IGNITION mark: a capital I drawn as the cross-section of a rocket nozzle
 * (chamber, throat, bell) with a single shock diamond in the exhaust.
 */
const NOZZLE = 'M4 0H38V7C38 16 27 16 27 24C27 35 41 40 42 52H0C1 40 15 35 15 24C15 16 4 16 4 7Z'
const DIAMOND = 'M21 28L28 40L21 52L14 40Z'

export const Mark = ({ className = '' }: { className?: string }) => (
  <svg className={`mark ${className}`} viewBox="0 0 42 52" aria-hidden="true">
    <path d={NOZZLE} fill="currentColor" /><path d={DIAMOND} className="mark-diamond" />
  </svg>
)

const Letter = () => <svg className="wordmark-i" viewBox="0 0 42 52" aria-hidden="true"><path d={NOZZLE} fill="currentColor" /></svg>

/** Every I in the name is the nozzle. Only the first one is lit. */
export const Wordmark = () => (
  <span className="wordmark" role="img" aria-label="IGNITION">
    <Mark />
    <span aria-hidden="true">GN</span><Letter /><span aria-hidden="true">T</span><Letter /><span aria-hidden="true">ON</span>
  </span>
)
