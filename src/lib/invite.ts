export function inviteText(code: string, title?: string) {
  const raw = code.replace(/[^a-z0-9]/gi, '').toUpperCase()
  const half = raw.length / 2
  const label = title?.replace(/\s+/g, ' ').trim()
  return [
    label ? `Join “${label}” on Zpot.` : 'Join me on Zpot.',
    `Meeting code: ${raw.slice(0, half)}-${raw.slice(half)}`,
    `https://zpot-60088527616.development.catalystserverless.in/app/?code=${raw}`,
  ].join('\n')
}
