import logoUrl from '../assets/logo.png'

/** The Bell mark, as supplied. Also the source of build/icon.png. */
export function Logo({ className, alt = 'Bell' }: { className?: string; alt?: string }) {
  return <img src={logoUrl} className={className} alt={alt} draggable={false} />
}
