export function validMonthFilter(month: string): boolean {
  return /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month);
}
