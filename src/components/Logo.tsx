import badgeUrl from '../assets/zpot-badge.svg'
import markUrl from '../assets/zpot-mark.svg'

/**
 * The Zpot mark, drawn from the supplied Zpot.ai artwork.
 *
 * `badge` (default) sits the mark on a white rounded tile, like the app icon,
 * for square spots. `mark` is the bare mark for wide spaces.
 */
export function Logo({ className, alt = 'Zpot', variant = 'badge' }: { className?: string; alt?: string; variant?: 'badge' | 'mark' }) {
  return <img src={variant === 'badge' ? badgeUrl : markUrl} className={className} alt={alt} draggable={false} />
}
