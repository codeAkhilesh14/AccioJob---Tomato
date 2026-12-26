const around = [0, 72, 144, 216, 288]

/** The mark: a slice of tomato that is also a hub with five routes. */
export const Logo = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <circle cx="16" cy="16" r="15" fill="#d3311f" /><circle cx="16" cy="16" r="12.6" fill="#ff8468" />
    {around.map((a) => <g key={a} transform={`rotate(${a} 16 16)`}>
      <path d="M16 4.9c2.7 0 4.3 1.5 3.9 3.4-.4 2-2 3.6-3.9 3.6s-3.5-1.6-3.9-3.6C11.7 6.4 13.3 4.9 16 4.9z" fill="#c22a19" /><ellipse cx="14.7" cy="7.9" rx=".7" ry="1.1" fill="#ffe3a6" /><ellipse cx="17.3" cy="7.9" rx=".7" ry="1.1" fill="#ffe3a6" />
    </g>)}
    <circle cx="16" cy="16" r="2.5" fill="#ffd0bf" />
  </svg>
)

const PATHS = {
  overview: 'M2.5 5H6l8 10h3.5M2.5 15H6l2.7-3.4M11.3 8.4 14 5h3.5',
  traces: 'M5 2.5h10v15l-2.5-1.7-2.5 1.7-2.5-1.7L5 17.5zM8 6.5h4M8 10h4',
  experiments: 'M7.5 2.5h5M8.5 2.5V8l-5 8.2c-.4.700.1 1.300.8 1.3h11.4c.7 0 1.2-.600.8-1.3L11.5 8V2.5M6.5 12.5h7',
  teams: 'M7.5 9.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 16.5c0-3 2.3-4.5 5.5-4.5s5.5 1.5 5.5 4.5M13 3.8a3 3 0 0 1 0 5.4M15 12.4c1.900.6 3 2 3 4.1',
  providers: 'M3 3.5h14v5H3zM3 11.5h14v5H3zM6 6h.01M6 14h.01M10 6h4M10 14h4',
  prompts: 'M4.5 2.5H12l3.5 3.5v11.5h-11zM12 2.5V6h3.5M7.5 10h5M7.5 13.5h3',
  evals: 'M3 5.5 4.5 7 7 4M3 13.5 4.5 15 7 12M10.5 5.5H17M10.5 13.5H17',
  light: 'M10 6.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM10 2v1.5M10 16.5V18M2 10h1.5M16.5 10H18M4.3 4.3l1.1 1.1M14.6 14.6l1.1 1.1M4.3 15.7l1.1-1.1M14.6 5.4l1.1-1.1',
  dark: 'M16.5 11.8A7 7 0 0 1 8.2 3.5a7 7 0 1 0 8.3 8.3z',
  signOut: 'M8 3H3.5v14H8M12.5 6.5 16 10l-3.5 3.5M16 10H7.5',
  admin: 'M10 2.5l6 2.2v4.8c0 3.8-2.5 6.6-6 8-3.5-1.4-6-4.2-6-8V4.7zM7.3 9.8l2 2 3.5-3.8',
  viewer: 'M1.8 10S4.8 4.5 10 4.5 18.2 10 18.2 10 15.2 15.5 10 15.5 1.8 10 1.8 10zM10 12.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8z',
  agent: 'M3 3.5h14v10H9.5L5.5 17v-3.5H3zM7 7.5h6M7 10h3.5',
}
export type IconName = keyof typeof PATHS
export const Icon = ({ name }: { name: IconName }) => <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
