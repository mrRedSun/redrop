import type { SVGProps } from 'react'

export interface BrandMarkProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  /** Optional explicit width/height applied to the SVG element. */
  readonly size?: number | string
}

/**
 * Canonical redrop mark (internal/brand/icons/favicon.svg) as inline SVG:
 * no image request, no data: URL, and semantic fill classes follow the active theme.
 */
export function BrandMark({ className, size, width, height, ...props }: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      width={width ?? size}
      height={height ?? size}
      aria-hidden="true"
      focusable="false"
      className={className}
      {...props}
    >
      <rect width="64" height="64" rx="14" className="fill-foreground" />
      <path d="M32 12L40.66 27A10 10 0 1 1 23.34 27Z" className="fill-background" />
      <rect x="16" y="47" width="32" height="5" rx="2.5" className="fill-background" />
    </svg>
  )
}
