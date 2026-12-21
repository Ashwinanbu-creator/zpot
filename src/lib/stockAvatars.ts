/**
 * Built-in profile pictures: simple flat vectors made here (no downloads).
 * Faceless people of different ages, a flower, and small animals.
 */
const wrap = (bg: string, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${bg}"/>${body}</svg>`

const SVGS: { id: string; name: string; svg: string }[] = [
  {
    id: 'child',
    name: 'Child',
    svg: wrap('#ffd6a5', `<path d="M24 100c0-18 12-28 26-28s26 10 26 28z" fill="#f97316"/><circle cx="50" cy="50" r="17" fill="#c68642"/><path d="M33 46c0-11 8-17 17-17s17 6 17 15c-5-3-10-5-17-5-6 0-11 3-17 7z" fill="#3b2314"/><circle cx="50" cy="28" r="5" fill="#3b2314"/>`),
  },
  {
    id: 'girl',
    name: 'Young woman',
    svg: wrap('#bde0fe', `<path d="M30 48c0-16 9-26 20-26s20 10 20 26v28H30z" fill="#1f2937"/><path d="M20 100c0-20 14-30 30-30s30 10 30 30z" fill="#7c3aed"/><rect x="45" y="58" width="10" height="12" rx="3" fill="#e0ac69"/><circle cx="50" cy="45" r="15" fill="#e0ac69"/><path d="M35 42c2-10 8-15 15-15s14 4 16 13c-8-1-15-4-20-9-3 5-6 8-11 11z" fill="#1f2937"/>`),
  },
  {
    id: 'man',
    name: 'Man',
    svg: wrap('#caffbf', `<path d="M16 100c0-22 15-32 34-32s34 10 34 32z" fill="#2563eb"/><path d="M43 68l7 10 7-10z" fill="#fff"/><rect x="44" y="56" width="12" height="13" rx="3" fill="#8d5524"/><circle cx="50" cy="42" r="16" fill="#8d5524"/><path d="M34 40c0-11 7-17 16-17 10 0 16 6 16 15-3-4-7-6-11-6h-9c-5 0-9 3-12 8z" fill="#111827"/>`),
  },
  {
    id: 'elder',
    name: 'Grandparent',
    svg: wrap('#ffc8dd', `<path d="M18 100c0-21 14-31 32-31s32 10 32 31z" fill="#0f766e"/><rect x="44" y="57" width="12" height="13" rx="3" fill="#f1c27d"/><circle cx="50" cy="44" r="16" fill="#f1c27d"/><path d="M33 44c0-12 8-19 17-19s17 7 17 19c-2-6-6-10-10-11-4 3-11 4-18 3-3 2-5 5-6 8z" fill="#e5e7eb"/><circle cx="50" cy="24" r="7" fill="#e5e7eb"/>`),
  },
  {
    id: 'student',
    name: 'Student',
    svg: wrap('#fde68a', `<path d="M20 100c0-20 13-30 30-30s30 10 30 30z" fill="#dc2626"/><rect x="45" y="58" width="10" height="12" rx="3" fill="#ffdbac"/><circle cx="50" cy="45" r="15" fill="#ffdbac"/><path d="M33 33l17-9 17 9-17 8z" fill="#1f2937"/><path d="M38 36v6c4 3 8 4 12 4s8-1 12-4v-6l-12 6z" fill="#374151"/><path d="M67 33v12" stroke="#f59e0b" stroke-width="2"/>`),
  },
  {
    id: 'flower',
    name: 'Flower',
    svg: wrap('#d9f99d', `<path d="M50 60v36" stroke="#15803d" stroke-width="5" stroke-linecap="round"/><path d="M50 80c-10-2-16-8-18-16 9 0 15 5 18 16zM50 86c9-3 15-9 16-17-8 1-14 6-16 17z" fill="#22c55e"/>${[0, 60, 120, 180, 240, 300]
      .map((a) => `<ellipse cx="50" cy="26" rx="10" ry="15" fill="#f472b6" transform="rotate(${a} 50 42)"/>`)
      .join('')}<circle cx="50" cy="42" r="10" fill="#facc15"/>`),
  },
  {
    id: 'sunflower',
    name: 'Sunflower',
    svg: wrap('#bae6fd', `<path d="M50 62v36" stroke="#166534" stroke-width="5" stroke-linecap="round"/>${Array.from({ length: 12 }, (_, i) => `<ellipse cx="50" cy="22" rx="6" ry="13" fill="#fbbf24" transform="rotate(${i * 30} 50 42)"/>`).join('')}<circle cx="50" cy="42" r="12" fill="#78350f"/>`),
  },
  {
    id: 'elephant',
    name: 'Elephant',
    svg: wrap('#e9d5ff', `<ellipse cx="27" cy="48" rx="17" ry="21" fill="#94a3b8"/><ellipse cx="73" cy="48" rx="17" ry="21" fill="#94a3b8"/><ellipse cx="27" cy="48" rx="10" ry="14" fill="#f9a8d4"/><ellipse cx="73" cy="48" rx="10" ry="14" fill="#f9a8d4"/><circle cx="50" cy="46" r="22" fill="#a8b5c7"/><path d="M44 58c0 14 0 24 8 30 4 3 9 1 9-3-6-2-7-10-7-27z" fill="#a8b5c7"/>`),
  },
  {
    id: 'fox',
    name: 'Fox',
    svg: wrap('#fed7aa', `<path d="M22 22l14 26-18 6zM78 22l-14 26 18 6z" fill="#ea580c"/><path d="M26 30l8 15-9 3zM74 30l-8 15 9 3z" fill="#1f2937"/><path d="M18 50c4-12 18-20 32-20s28 8 32 20L50 86z" fill="#f97316"/><path d="M18 50c10 2 22 10 32 36-14-6-28-20-32-36zM82 50c-10 2-22 10-32 36 14-6 28-20 32-36z" fill="#fff7ed"/><circle cx="50" cy="84" r="4" fill="#1f2937"/>`),
  },
  {
    id: 'monkey',
    name: 'Monkey',
    svg: wrap('#bbf7d0', `<circle cx="22" cy="46" r="11" fill="#92400e"/><circle cx="78" cy="46" r="11" fill="#92400e"/><circle cx="22" cy="46" r="6" fill="#fcd9b6"/><circle cx="78" cy="46" r="6" fill="#fcd9b6"/><circle cx="50" cy="48" r="27" fill="#92400e"/><path d="M50 40c-6-7-17-6-18 4-1 6 3 9 3 13 0 9 7 15 15 15s15-6 15-15c0-4 4-7 3-13-1-10-12-11-18-4z" fill="#fcd9b6"/>`),
  },
  {
    id: 'frog',
    name: 'Frog',
    svg: wrap('#fef9c3', `<circle cx="33" cy="34" r="12" fill="#22c55e"/><circle cx="67" cy="34" r="12" fill="#22c55e"/><circle cx="33" cy="34" r="6" fill="#bbf7d0"/><circle cx="67" cy="34" r="6" fill="#bbf7d0"/><ellipse cx="50" cy="58" rx="32" ry="24" fill="#22c55e"/><ellipse cx="50" cy="66" rx="20" ry="12" fill="#bbf7d0"/><circle cx="30" cy="62" r="4" fill="#f9a8d4" opacity=".7"/><circle cx="70" cy="62" r="4" fill="#f9a8d4" opacity=".7"/>`),
  },
  {
    id: 'cat',
    name: 'Cat',
    svg: wrap('#fecdd3', `<path d="M24 26l16 14-18 10zM76 26L60 40l18 10z" fill="#475569"/><circle cx="50" cy="54" r="28" fill="#64748b"/><path d="M50 30c-5 6-5 14 0 20 5-6 5-14 0-20z" fill="#475569"/><ellipse cx="50" cy="66" rx="13" ry="10" fill="#e2e8f0"/><path d="M47 60h6l-3 4z" fill="#f472b6"/>`),
  },
  {
    id: 'owl',
    name: 'Owl',
    svg: wrap('#c7d2fe', `<path d="M26 26l12 10M74 26L62 36" stroke="#78350f" stroke-width="6" stroke-linecap="round"/><ellipse cx="50" cy="58" rx="28" ry="32" fill="#a16207"/><ellipse cx="50" cy="70" rx="17" ry="18" fill="#fde68a"/><circle cx="38" cy="46" r="10" fill="#fef3c7"/><circle cx="62" cy="46" r="10" fill="#fef3c7"/><path d="M46 54h8l-4 7z" fill="#f59e0b"/>`),
  },
]

export const STOCK_AVATARS = SVGS.map((a) => ({
  id: a.id,
  name: a.name,
  url: `data:image/svg+xml;base64,${btoa(a.svg)}`,
}))
