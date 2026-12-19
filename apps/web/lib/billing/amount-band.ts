/** Whole units of the quoted currency, or USD for credit values. */
export function amountBand(units: number) {
  if (units < 5) return "under_5";
  if (units < 25) return "5_to_24";
  if (units < 100) return "25_to_99";
  return "100_plus";
}
