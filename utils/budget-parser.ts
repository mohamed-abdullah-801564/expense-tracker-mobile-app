import { ParsedBudget } from '@/types/expense';
import { validateAmount } from './expense-parser';
import { posthog } from './posthog';

export async function parseBudgetWithAI(input: string, currencySymbol: string = '₹'): Promise<ParsedBudget> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000); // 8 second timeout

    try {
        const proxyUrl = process.env.EXPO_PUBLIC_PROXY_URL;
        if (!proxyUrl) {
            throw new Error('EXPO_PUBLIC_PROXY_URL is not configured');
        }

        const appSecret = process.env.EXPO_PUBLIC_APP_SECRET;
        let posthogDistinctId: string | undefined;
        try {
            posthogDistinctId = posthog ? await posthog.getDistinctId() : undefined;
        } catch {
            // Analytics identity must not affect budget parsing.
        }
        const response = await fetch(proxyUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(appSecret ? { 'x-app-secret': appSecret } : {}),
            },
            body: JSON.stringify({
                mode: 'parse_budget',
                prompt: input,
                ...(posthogDistinctId ? { posthogDistinctId } : {}),
            }),
            signal: controller.signal
        });

        if (!response.ok) {
            throw new Error('Failed to parse budget');
        }

        const data = await response.json();

        // Clean the response to handle markdown code blocks and other formatting
        let cleanedCompletion = (data.text || '').trim();

        // Remove markdown code blocks if present
        if (cleanedCompletion.startsWith('```json')) {
            cleanedCompletion = cleanedCompletion.replace(/^```json\s*/, '').replace(/\s*```$/, '');
        } else if (cleanedCompletion.startsWith('```')) {
            cleanedCompletion = cleanedCompletion.replace(/^```\s*/, '').replace(/\s*```$/, '');
        }

        // Remove any leading/trailing backticks that might remain
        cleanedCompletion = cleanedCompletion.replace(/^`+|`+$/g, '');

        // Try to extract JSON from the response if it's wrapped in other text
        const jsonMatch = cleanedCompletion.match(/\{[\s\S]*\}/s);
        if (jsonMatch) {
            cleanedCompletion = jsonMatch[0];
        }

        const parsed = JSON.parse(cleanedCompletion);

        const numBudgetAmount = Number(parsed.budget_amount) || 0;
        const validation = validateAmount(numBudgetAmount, currencySymbol);
        if (!validation.valid) {
            throw new Error(validation.error);
        }

        const numDays = parsed.budget_days !== null && parsed.budget_days !== undefined
            ? Number(parsed.budget_days)
            : null;

        return {
            budget_amount: numBudgetAmount,
            budget_days: numDays,
            is_add_operation: Boolean(parsed.is_add_operation)
        };
    } catch (error: any) {
        if (error.name === 'AbortError') {
            console.log('Budget parsing timed out, falling back to basic parser');
        } else {
            console.error('Error parsing budget:', error);
        }
        // Fallback to basic parsing
        return fallbackBudgetParser(input, currencySymbol);
    } finally {
        clearTimeout(timeoutId);
    }
}

function fallbackBudgetParser(input: string, currencySymbol: string = '₹'): ParsedBudget {
    const lowerInput = input.toLowerCase();

    // Detect add/increase intent
    const is_add_operation = lowerInput.includes('add') ||
        lowerInput.includes('increase') ||
        lowerInput.includes('top up');

    let budget_days: number | null = null;
    let textWithoutDuration = input;

    // Look for specific day numbers e.g., "10 days"
    const dayMatch = input.match(/(\d+)\s*days?/i);
    if (dayMatch) {
        budget_days = parseInt(dayMatch[1], 10);
        textWithoutDuration = textWithoutDuration.replace(dayMatch[0], '');
    } else {
        // Look for weeks
        const weekMatch = input.match(/(\d+)\s*weeks?/i);
        if (weekMatch) {
            budget_days = parseInt(weekMatch[1], 10) * 7;
            textWithoutDuration = textWithoutDuration.replace(weekMatch[0], '');
        } else {
            const monthMatch = input.match(/(\d+)\s*months?/i);
            if (monthMatch) {
                budget_days = parseInt(monthMatch[1], 10) * 30;
                textWithoutDuration = textWithoutDuration.replace(monthMatch[0], '');
            } else if (/\bweek\b/i.test(lowerInput)) {
                budget_days = 7;
                textWithoutDuration = textWithoutDuration.replace(/\bweek\b/i, '');
            } else if (/\b(month|monthly|per\s*month)\b/i.test(lowerInput)) {
                budget_days = 30;
                textWithoutDuration = textWithoutDuration.replace(/\b(month|monthly|per\s*month)\b/i, '');
            }
        }
    }

    const escapedSymbol = currencySymbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const amountRegex = new RegExp(`(?:${escapedSymbol})?(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)`);
    const amountMatch = textWithoutDuration.match(amountRegex);
    const rawAmt = amountMatch ? amountMatch[1].replace(/,/g, '') : '1000';
    const budget_amount = parseFloat(rawAmt) || 1000;

    return { budget_amount, budget_days, is_add_operation };
}
