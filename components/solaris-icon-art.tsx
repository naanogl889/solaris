export default function SolarisIconArt() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="100%"
      height="100%"
      viewBox="0 0 512 512"
      preserveAspectRatio="xMidYMid meet"
    >
      <rect width="512" height="512" rx="112" fill="#173D31" />

      {/* Rising sun and rays */}
      <g
        fill="none"
        stroke="#F2B84B"
        strokeWidth="17"
        strokeLinecap="round"
      >
        <path d="M256 56v36" />
        <path d="M137 101l25 25" />
        <path d="M375 101l-25 25" />
        <path d="M91 214h35" />
        <path d="M421 214h-35" />
      </g>
      <circle cx="256" cy="214" r="101" fill="#F2B84B" />
      <circle
        cx="256"
        cy="214"
        r="117"
        fill="none"
        stroke="#F8D88B"
        strokeWidth="7"
        opacity=".55"
      />

      {/* Low Andalusian skyline, silhouetted against the sun */}
      <path d="M0 369 95 326l96 42v144H0Z" fill="#D9B982" />
      <path d="M0 390 95 347l96 42v123H0Z" fill="#A98760" opacity=".42" />
      <path d="M162 512V301l94-55 94 55v211Z" fill="#F4E8CA" />
      <path d="M256 246l94 55v211H256Z" fill="#C5AE87" />
      <path d="M176 306l80-47 80 47" fill="none" stroke="#FFF4D9" strokeWidth="9" strokeLinejoin="round" />
      <path d="M343 512V350l81-43 88 43v162Z" fill="#E8D8B8" />
      <path d="M424 307l88 43v162h-88Z" fill="#9A8060" opacity=".5" />

      {/* Architectural windows */}
      <g fill="#24483A">
        <rect x="194" y="338" width="23" height="38" rx="4" />
        <rect x="239" y="338" width="23" height="38" rx="4" />
        <rect x="284" y="338" width="23" height="38" rx="4" />
        <rect x="194" y="404" width="23" height="38" rx="4" />
        <rect x="239" y="404" width="23" height="38" rx="4" />
        <rect x="284" y="404" width="23" height="38" rx="4" />
        <rect x="367" y="380" width="20" height="32" rx="4" />
        <rect x="405" y="380" width="20" height="32" rx="4" />
        <rect x="456" y="380" width="20" height="32" rx="4" />
        <rect x="39" y="379" width="19" height="32" rx="4" />
        <rect x="75" y="379" width="19" height="32" rx="4" />
        <rect x="118" y="379" width="19" height="32" rx="4" />
      </g>

      {/* A sunlit street across the foreground */}
      <path d="M0 480 175 449l161 30 176-31v64H0Z" fill="#24483A" />
      <path d="M0 494 178 466l158 28 176-27v45H0Z" fill="#1B372E" />
    </svg>
  );
}
