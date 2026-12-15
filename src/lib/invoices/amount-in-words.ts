const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
  "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function words(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim();
  for (const [size, name] of [[10000000, "Crore"], [100000, "Lakh"], [1000, "Thousand"], [100, "Hundred"]] as const) {
    if (n >= size) return `${words(Math.floor(n / size))} ${name} ${words(n % size)}`.trim();
  }
  return "";
}

/** 660.8 -> "INR Six Hundred Sixty and Eighty paise Only" (lakh / crore grouping). */
export function amountInWords(amount: number): string {
  const totalPaise = Math.round(amount * 100);
  const rupees = words(Math.floor(totalPaise / 100)) || "Zero";
  const paise = totalPaise % 100;
  return `INR ${rupees}${paise ? ` and ${words(paise)} paise` : ""} Only`;
}
