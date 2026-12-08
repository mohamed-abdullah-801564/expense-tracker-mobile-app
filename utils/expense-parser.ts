import { ParsedExpense } from '@/types/expense';
import { CATEGORIES } from '@/constants/categories';
import { posthog } from './posthog';

export const MAX_AMOUNT = 1000000;
export const MIN_AMOUNT = 0.01;

export const getFallbackRate = (from: string, to: string): number => {
    if (from === to) return 1.0;
    
    const pair = `${from}_${to}`;
    const fallbacks: Record<string, number> = {
        'USD_INR': 83.5,
        'INR_USD': 0.012,
        'EUR_INR': 90.0,
        'INR_EUR': 0.011,
        'GBP_INR': 105.0,
        'INR_GBP': 0.0095,
        'AED_INR': 22.7,
        'INR_AED': 0.044,
        'SAR_INR': 22.2,
        'INR_SAR': 0.045,
        'SGD_INR': 61.5,
        'INR_SGD': 0.016,
        'CAD_INR': 61.0,
        'INR_CAD': 0.016,
        'AUD_INR': 55.0,
        'INR_AUD': 0.018,
    };
    
    return fallbacks[pair] || 1.0;
};

export function validateAmount(amount: number, currencySymbol: string = '₹'): { valid: boolean; error?: string } {
    if (amount <= 0) {
        return { valid: false, error: 'Amount must be greater than zero' };
    }
    if (amount > MAX_AMOUNT) {
        return { valid: false, error: `Amount cannot exceed ${currencySymbol}${MAX_AMOUNT.toLocaleString('en-IN')}` };
    }
    return { valid: true };
}

export async function parseExpenseWithAI(input: string, currencySymbol: string = '₹', homeCurrencyCode: string = 'INR'): Promise<ParsedExpense> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000); // 8 seconds timeout for proxy LLM routing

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
            // Analytics identity must not affect expense parsing.
        }
        const response = await fetch(proxyUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(appSecret ? { 'x-app-secret': appSecret } : {}),
            },
            body: JSON.stringify({
                mode: 'parse_expense',
                prompt: input,
                homeCurrencyCode,
                ...(posthogDistinctId ? { posthogDistinctId } : {}),
            }),
            signal: controller.signal
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => '');
            console.warn(`[AI Parser] Cloud AI unavailable (${response.status}), seamlessly using on-device parser:`, errorText);
            return fallbackParser(input, currencySymbol, homeCurrencyCode);
        }

        const data = await response.json();
        let cleanedCompletion = (data.text || '').trim();

        if (cleanedCompletion.startsWith('```json')) {
            cleanedCompletion = cleanedCompletion.replace(/^```json\s*/, '').replace(/\s*```$/, '');
        } else if (cleanedCompletion.startsWith('```')) {
            cleanedCompletion = cleanedCompletion.replace(/^```\s*/, '').replace(/\s*```$/, '');
        }

        cleanedCompletion = cleanedCompletion.replace(/^`+|`+$/g, '');

        const jsonMatch = cleanedCompletion.match(/\{[\s\S]*\}/s);
        if (jsonMatch) {
            cleanedCompletion = jsonMatch[0];
        }

        const parsed = JSON.parse(cleanedCompletion);

        const numAmount = Number(parsed.amount) || 0;
        const validation = validateAmount(numAmount, currencySymbol);
        if (!validation.valid) {
            throw new Error(validation.error);
        }

        const isRemittance = parsed.isRemittance || false;
        let parsedCategory = parsed.category as ParsedExpense['category'];
        if (isRemittance) {
            parsedCategory = 'Remittance';
        } else if (!CATEGORIES.includes(parsedCategory)) {
            parsedCategory = 'Other';
        }

        const formattedItems = Array.isArray(parsed.items) ? parsed.items.map((i: any) => ({
            name: String(i.name || ''),
            qty: Number(i.qty) || 1,
            total: Number(i.total) || 0,
            category: (i.category as ParsedExpense['category']) || 'Other',
        })) : undefined;

        const sharedAmount = parsed.shared_amount !== undefined ? Number(parsed.shared_amount) : undefined;

        return {
            amount: numAmount,
            description: String(parsed.description || 'Expense'),
            category: parsedCategory,
            ...(parsed.time && { time: String(parsed.time) }),
            ...(sharedAmount !== undefined && !isNaN(sharedAmount) && { shared_amount: sharedAmount }),
            ...(parsed.paid_to && { paid_to: String(parsed.paid_to) }),
            ...(parsed.note && { note: String(parsed.note) }),
            isRemittance,
            remittanceCode: parsed.remittanceCode || homeCurrencyCode,
            ...(formattedItems && { items: formattedItems }),
        };
    } catch (error: any) {
        if (error.name === 'AbortError') {
            console.log('Expense parsing timed out, falling back to basic parser');
        } else {
            console.warn('[AI Parser] Notice: used on-device parser fallback:', error?.message || error);
        }
        return fallbackParser(input, currencySymbol, homeCurrencyCode);
    } finally {
        clearTimeout(timeoutId);
    }
}

export function getItemCategory(name: string): ParsedExpense['category'] {
    const lower = name.toLowerCase();
    if (/\b(sent|send|transfer|transferred|remit|remittance|family|mom|dad|parents?)\b/i.test(lower)) return 'Remittance';
    if (/\b(chai\s*point|chaayos|tea|coffee|chai|boost|bun|samosa|biscuits?|snacks?|bakery|sweets?)\b/i.test(lower)) return 'Snacks';
    if (/\b(water|juices?|sodas?|milkshakes?|drinks?|beverages?|coke|pepsi)\b/i.test(lower)) return 'Drinks';
    if (/\b(zomato|swiggy|dominos?|kfc|mcdonalds?|subway|restaurants?|cafes?|food|lunch|dinner|breakfast|rice|biryani|burgers?|pizzas?|meals?|milk|sugar|dosa|hotel)\b/i.test(lower)) return 'Food';
    if (/\b(uber|ola|rapido|irctc|railways?|metro|indigo|flights?|bus(es)?|taxis?|autos?|transport|fuel|petrol|diesel|cabs?|shell|hpcl|bpcl|iocl|toll)\b/i.test(lower)) return 'Transport';
    if (/\b(airtel|jio|vodafone|\bvi\b|recharge|broadband|bescom|mseb|electricity|gas|internet|rent|bills?|tata\s*play|dth)\b/i.test(lower)) return 'Utilities';
    if (/\b(netflix|spotify|hotstar|bookmyshow|pvr|inox|prime|movies?|games?|cinema|entertainment|youtube)\b/i.test(lower)) return 'Entertainment';
    if (/\b(amazon|flipkart|myntra|ajio|nykaa|dmart|d-mart|bigbasket|blinkit|zepto|instamart|shopping|clothes|shoes?|shirts?|decathlon)\b/i.test(lower)) return 'Shopping';
    if (/\b(apollo|medplus|pharmeasy|1mg|cult|gym|doctors?|medicines?|hospitals?|pharmacy|clinics?)\b/i.test(lower)) return 'Health';
    return 'Other';
}

function fallbackParser(input: string, currencySymbol: string = '₹', homeCurrencyCode: string = 'INR'): ParsedExpense {
    const escapedSymbol = currencySymbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lowerInput = input.toLowerCase();

    // Multi-item regex parsing: matching item name followed by amount e.g., "coffee 50 lunch 100"
    const pairRegex = new RegExp(`([a-zA-Z\\s&'-]+?)\\s+(?:${escapedSymbol})?(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)`, 'g');
    const matches: Array<{ name: string; amount: number }> = [];
    const nonItemWords = new Set(['split', 'at', 'with', 'by', 'pm', 'am', 'to', 'from', 'in', 'for', 'and']);
    let match;

    while ((match = pairRegex.exec(input)) !== null) {
        let name = match[1].trim();
        const rawAmount = match[2].replace(/,/g, '');
        const amount = parseFloat(rawAmount);

        if (amount > 0 && name.length > 0) {
            name = name.replace(/^(bought|paid for|had|got|i bought|i had|i paid|spent on)\s+/i, '').trim();
            const lowerName = name.toLowerCase();
            if (nonItemWords.has(lowerName) || /^split\b/i.test(lowerName) || /^at\b/i.test(lowerName)) {
                continue;
            }
            if (name.length > 0) {
                matches.push({ name, amount });
            }
        }
    }

    if (matches.length > 1) {
        const items: Array<{ name: string; qty: number; total: number; category?: ParsedExpense['category'] }> = [];
        const categoryTotals: Record<string, number> = {};
        let totalSum = 0;

        for (const item of matches) {
            const cat = getItemCategory(item.name);
            items.push({
                name: item.name,
                qty: 1,
                total: item.amount,
                category: cat
            });
            totalSum += item.amount;
            categoryTotals[cat] = (categoryTotals[cat] || 0) + item.amount;
        }

        // Determine dominant category (highest total amount)
        let dominantCategory: ParsedExpense['category'] = items[0].category || 'Other';
        let maxTotal = 0;
        Object.entries(categoryTotals).forEach(([cat, catTotal]) => {
            if (catTotal > maxTotal) {
                maxTotal = catTotal;
                dominantCategory = cat as ParsedExpense['category'];
            }
        });

        const description = items.map(i => i.name).join(', ');

        return {
            amount: Math.round(totalSum * 100) / 100,
            description,
            category: dominantCategory,
            items,
        };
    }

    // Single item fallback extraction
    const amountRegex = new RegExp(`(?:${escapedSymbol})?(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)`);
    const amountMatch = input.match(amountRegex);
    const amount = amountMatch ? parseFloat(amountMatch[1].replace(/,/g, '')) : 0;

    const timeMatch = input.match(/(\d{1,2}\s*(?:AM|PM|am|pm)|\d{1,2}:\d{2}\s*(?:AM|PM|am|pm)?|morning|afternoon|evening|night)/i);
    const time = timeMatch ? timeMatch[1] : undefined;

    const cleanupRegex = new RegExp(`(?:${escapedSymbol})?(?:\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)`, 'g');
    let description = input.replace(cleanupRegex, '').trim();
    if (time) {
        description = description.replace(new RegExp(time.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '').trim();
    }
    description = description.replace(/\s+at\s*$/i, '').trim() || 'Expense';

    const remittanceKeywords = ["sent", "send", "transfer", "remit", "remittance", "family", "mom", "dad", "parent"];
    const isRemittance = remittanceKeywords.some(keyword => lowerInput.includes(keyword));
    const category = getItemCategory(description);

    let remittanceCode = homeCurrencyCode;
    const words = lowerInput.toUpperCase().split(/\s+/);
    const currenciesList = ['INR', 'USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'AED', 'SAR', 'SGD', 'CNY', 'KRW'];
    for (const word of words) {
        if (currenciesList.includes(word)) {
            remittanceCode = word;
            break;
        }
    }

    return {
        amount,
        description,
        category,
        ...(time && { time }),
        isRemittance,
        remittanceCode: isRemittance ? remittanceCode : undefined,
    };
}