// Shared by the backend functions. Prices are kept in euros in the data and sent to the payment
// provider in cents. Some old rentals hold the price as text with a comma, so that is read as well.
export function toCents(amount: number | string): number {
  const value = typeof amount === 'string' ? Number(amount.replace(',', '.')) : amount;
  return Math.round(value * 100);
}
