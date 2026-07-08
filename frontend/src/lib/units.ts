// Feet-and-inches at the UI boundary; meters everywhere inside (the calibration is
// metric). Parse on entry, format on display.

const M_PER_FT = 0.3048;
const M_PER_IN = 0.0254;

// Accepts: 12' 6"  ·  12ft 6in  ·  12'6"  ·  12.5  ·  6"  ·  12.5'  ·  150"
// A bare number is read as feet (the natural unit for room dimensions).
export function parseFeetInches(input: string): number {
  if (!input) return NaN;
  const s = input.trim().toLowerCase();
  const ft = s.match(/(-?\d+(?:\.\d+)?)\s*(?:'|ft|feet)/);
  const inch = s.match(/(-?\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)/);
  if (ft || inch) {
    const feet = ft ? parseFloat(ft[1]) : 0;
    const inches = inch ? parseFloat(inch[1]) : 0;
    return feet * M_PER_FT + inches * M_PER_IN;
  }
  const bare = parseFloat(s); // no unit -> feet
  return isNaN(bare) ? NaN : bare * M_PER_FT;
}

// meters -> `12' 6"` (or `9"` when under a foot). Inches rounded to the nearest inch.
export function formatFeetInches(meters: number): string {
  const totalIn = meters / M_PER_IN;
  let feet = Math.floor(totalIn / 12);
  let inches = Math.round(totalIn - feet * 12);
  if (inches === 12) {
    feet += 1;
    inches = 0;
  }
  return feet === 0 ? `${inches}"` : `${feet}' ${inches}"`;
}

// meters {w,d,h} -> "6'11" × 3'1" × 2'9""
export function formatDims(dims: { w: number; d: number; h: number }): string {
  return `${formatFeetInches(dims.w)} × ${formatFeetInches(dims.d)} × ${formatFeetInches(dims.h)}`;
}
