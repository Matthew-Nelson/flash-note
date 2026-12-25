/** A sequence of rotations around a fixed joint. */
export function Movement() {
  return (
    <svg aria-hidden="true" viewBox="0 0 480 480" fill="none" className="w-full">
      <circle cx="240" cy="240" r="224" stroke="currentColor" strokeDasharray="1 6" />
      <path d="M0 240H480M240 0V480" stroke="currentColor" opacity=".35" />
      {Array.from({ length: 31 }, (_, i) => (
        <rect
          key={i}
          x="206" y="26" width="68" height="272" rx="34"
          transform={`rotate(${i * 7 - 105} 240 240)`}
          stroke="currentColor"
          opacity={0.25 + i / 40}
        />
      ))}
      <circle cx="240" cy="240" r="6" fill="currentColor" />
    </svg>
  );
}
