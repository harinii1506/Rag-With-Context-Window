interface BrandMarkProps {
  size?: number;
}

export default function BrandMark({ size = 34 }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="7" fill="#5A1720" />
      <path
        d="M9 23C12 13 18 11 27 13"
        stroke="#F1E2D1"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M9 17C14 25 22 25 27 18"
        stroke="#DCC3AA"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx="27" cy="13" r="2.2" fill="#F1E2D1" />
    </svg>
  );
}
