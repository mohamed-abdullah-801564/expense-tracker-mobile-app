/**
 * Formats a numeric currency amount cleanly.
 * If the number is a whole integer (e.g., 15000), it returns "15,000" without ".00".
 * If the number has decimal fractions (e.g., 150.50), it returns "150.50".
 *
 * @param value The numeric value to format
 * @param forceDecimals If true, always formats with 2 decimal places (e.g. 15000.00)
 */
export function formatAmount(value: number | string | undefined | null, forceDecimals: boolean = false): string {
    if (value === undefined || value === null || value === '') return '0';
    const num = typeof value === 'string' ? parseFloat(value) : value;
    if (isNaN(num)) return '0';

    const isWhole = num % 1 === 0;
    const decimals = forceDecimals ? 2 : (isWhole ? 0 : 2);

    return num.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: 2,
    });
}

/**
 * Formats amount with currency symbol prefix.
 * e.g., formatCurrency(15000, '₹') => "₹15,000"
 * e.g., formatCurrency(150.5, '₹') => "₹150.50"
 */
export function formatCurrency(
    value: number | string | undefined | null,
    symbol: string = '₹',
    forceDecimals: boolean = false
): string {
    return `${symbol}${formatAmount(value, forceDecimals)}`;
}
