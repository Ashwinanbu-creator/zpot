import { persisted, useStore } from './workspaceStore'

/** The profile photo, kept on this device as a small JPEG data URL. */
export const avatarStore = persisted<string | null>(
  'bell3.avatar',
  null,
  (v): v is string | null => v === null || (typeof v === 'string' && v.startsWith('data:image/')),
  true,
)

export const useAvatar = () => useStore(avatarStore)

/** Square-crops and shrinks a picked image to 256 px so it stays light. */
export async function imageToAvatar(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file (JPG, PNG, HEIC or WebP).')
  if (file.size > 15 * 1024 * 1024) throw new Error('That image is over 15 MB. Choose a smaller one.')
  const bmp = await createImageBitmap(file)
  const side = Math.min(bmp.width, bmp.height)
  const size = 256
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size)
  bmp.close()
  return c.toDataURL('image/jpeg', 0.86)
}
