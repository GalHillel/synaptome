/** Line icons on a 20-pixel grid, drawn for this product: 1.5 stroke, round ends, one idea each. */
const P: Record<string, string> = {
  home: 'M3 9.5 10 4l7 5.5V16a1 1 0 0 1-1 1h-3.5v-4.5h-5V17H4a1 1 0 0 1-1-1z',
  hosts: 'M3.5 4.5h13v8h-13zM7 16h6M10 12.5V16M7 7.2l1.8 1.6L7 10.4M11 10.4h2.5',
  library: 'M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM13.5 11v5M11 13.5h5',
  discovery: 'M9 15A6 6 0 1 0 9 3a6 6 0 0 0 0 12zM13.4 13.4 17 17M9 6.2v5.6M6.2 9h5.6',
  review: 'M10 3 4 5.2v4.6c0 3.6 2.4 6 6 7.2 3.6-1.2 6-3.6 6-7.2V5.2zM7.5 9.8l1.8 1.8 3.3-3.6',
  routing: 'M4 5.5h3c3.5 0 2.5 9 6 9h3M4 14.5h3c1.4 0 2-1.3 2.5-3M13 5.5h3M10.6 8.4c.5-1.7 1-2.9 2.4-2.9M14.5 3.7 16.3 5.5l-1.8 1.8M14.5 12.7l1.8 1.8-1.8 1.8',
  studio: 'M4 16l1-3.5L13.2 4.3a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2L7.5 15zM11.7 5.8l2.5 2.5M12 16h4.5',
  work: 'M5.5 7.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM14.5 7.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM10 16.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5.5 7.5c0 3 1.5 5 2.9 5.9M14.5 7.5c0 3-1.5 5-2.9 5.9M7.5 5.5h5',
  autonomy: 'M10 17a7 7 0 1 1 7-7M10 6v4l2.8 1.8M14 15.5l1.6 1.6 3-3.4',
  activity: 'M2.5 10.5H6l2-6 3.6 11 2-5h3.9',
  settings: 'M3.5 6h7M14 6h2.5M3.5 14H6M9.5 14h7M12.2 7.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6zM7.8 15.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z',
  sun: 'M10 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7 6 6M14 14l1.3 1.3M4.7 15.3 6 14M14 6l1.3-1.3',
  moon: 'M16 11.6A6.5 6.5 0 0 1 8.4 4 6.5 6.5 0 1 0 16 11.6z',
  auto: 'M10 16.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM10 3.5v13M10 6.5h4.8M10 10h6.4M10 13.5h4.8',
  arrow: 'M4 10h12M11.5 5.5 16 10l-4.5 4.5',
};
export const Icon = ({ name, size = 20 }: { name: string; size?: number }) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[name] ?? P.home} /></svg>
);
export const Brand = ({ size = 26 }: { size?: number }) => (
  <svg className="brandmark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" /><path d="M11 8a8 8 0 0 1 0 16M21 8a8 8 0 0 0 0 16" /><circle cx="16" cy="16" r="2.6" /></svg>
);
