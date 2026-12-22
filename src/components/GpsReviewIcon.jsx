// Tiny glyph for the GPS Review page, styled after the ODT trail snapshot we
// started with: topo-map card, blue track, green trailhead dot, red turnaround
// dot. Keep it legible at 16px - no text, no fine detail.
export default function GpsReviewIcon({ className = 'h-4 w-4' }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <rect x="2" y="3" width="20" height="18" rx="2.5" fill="#e9f0e2" stroke="#a9b8a0" />
      <path
        d="M5 18 C8 12.5, 9.5 15.5, 12 11 C14 7.5, 16.5 9, 19 6.5"
        fill="none"
        stroke="#1a53dc"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="5" cy="18" r="2.1" fill="#1ea03c" stroke="white" strokeWidth="1" />
      <circle cx="19" cy="6.5" r="1.9" fill="#dc2828" stroke="white" strokeWidth="1" />
    </svg>
  );
}