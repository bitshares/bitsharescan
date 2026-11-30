import { useId } from "react"

/**
 * BitSharesScan chain-lens mark: a vertical chain link interlocked with a
 * slanted loop that also reads as a magnifier; the blue disc is the probe.
 * Colors follow the site theme; the probe stays the link accent #0784C3.
 */
export function Logo({ className = "h-9 w-9" }: { className?: string }) {
  const clipId = `chain-lens-${useId().replace(/:/g, "")}`
  return (
    <svg viewBox="25.25 -11.25 526.49 526.49" className={className} aria-hidden="true" fill="none">
      <g
        className="text-[#0c8f62] dim:text-[#3ef0a8] black:text-[#00ba7c]"
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeLinecap="butt"
      >
        <g transform="rotate(48 350 350)">
          <rect x="282" y="240" width="136" height="220" rx="68" strokeWidth="48" />
        </g>
        <rect x="132" y="62" width="196" height="336" rx="98" strokeWidth="56" />
      </g>
      <defs>
        <clipPath id={clipId}>
          <circle cx="413.91" cy="407.55" r="115" />
        </clipPath>
      </defs>
      <g
        className="text-[#0c8f62] dim:text-[#3ef0a8] black:text-[#00ba7c]"
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        clipPath={`url(#${clipId})`}
      >
        <g transform="rotate(48 350 350)">
          <rect x="282" y="240" width="136" height="220" rx="68" strokeWidth="48" />
        </g>
      </g>
      <circle cx="413.91" cy="407.55" r="24" fill="#0784C3" />
    </svg>
  )
}
