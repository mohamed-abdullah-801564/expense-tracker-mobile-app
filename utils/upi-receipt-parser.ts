import { CATEGORIES } from '@/constants/categories';
import { ExpenseCategory } from '@/types/expense';
import { getItemCategory } from '@/utils/expense-parser';

export interface ParsedSharedReceipt {
    amount: number | null;
    merchant: string;
    category: ExpenseCategory;
    isIncomingCredit: boolean;
}

const NOISE_LINE_REGEX = /^(phonepe|google\s*pay|gpay|paytm|bhim|cred|transaction\s*successful|payment\s*successful|completed|paid\s*to|sent\s*to|to|from|debited\s*from|banking\s*name|upi\s*id|upi\s*ref|utr|powered\s*by|share\s*receipt|view\s*details|check\s*balance|done|hdfc|sbi|icici|axis|kotak|canara)$/i;

/**
 * Infers an ExpenseCategory from merchant names or user-typed hints (e.g. "transport", "village super market").
 */
export function detectCategoryFromText(text: string): ExpenseCategory {
    if (!text || !text.trim()) return 'Other';
    const lower = text.toLowerCase().trim();

    // Direct category name match (e.g. user types "transport" or "shopping")
    for (const cat of CATEGORIES) {
        const catLower = cat.toLowerCase();
        const escaped = catLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`\\b${escaped}\\b`, 'i').test(lower)) {
            return cat;
        }
    }

    // Supermarket / grocery / mart keywords -> Shopping
    if (/\b(super\s*market|supermarket|hypermarket|kirana|grocery|groceries|bazaar|mall|mart|emporium|general\s*store|provision)\b/i.test(lower)) {
        return 'Shopping';
    }

    // Transport keywords
    if (/\b(transport|travel|commute|ticket|train|flight|bus|metro|cab|auto|taxi|rickshaw|petrol|diesel|fuel|parking|toll|uber|ola|rapido)\b/i.test(lower)) {
        return 'Transport';
    }

    // Snacks / Tea / Coffee
    if (/\b(tea|chai|coffee|cafe|bakery|snacks?|samosa|biscuit|puff|sweet|chai\s*point|chaayos)\b/i.test(lower)) {
        return 'Snacks';
    }

    // Drinks
    if (/\b(drinks?|juice|soda|water|milkshake|shake|cola|pepsi|coke|beverage|lassi)\b/i.test(lower)) {
        return 'Drinks';
    }

    // Food
    if (/\b(food|lunch|dinner|breakfast|meal|restaurant|hotel|dhaba|biryani|pizza|burger|swiggy|zomato|mess|canteen|tiffin)\b/i.test(lower)) {
        return 'Food';
    }

    // Utilities
    if (/\b(utilities|electricity|power|water\s*bill|gas|cylinder|recharge|mobile\s*bill|wifi|broadband|internet|dth|rent)\b/i.test(lower)) {
        return 'Utilities';
    }

    // Health
    if (/\b(health|medical|pharmacy|chemist|hospital|clinic|doctor|medicine|tablet|diagnostic|lab|apollo)\b/i.test(lower)) {
        return 'Health';
    }

    // Entertainment
    if (/\b(entertainment|movie|cinema|theatre|pvr|inox|netflix|spotify|hotstar|prime|game|concert)\b/i.test(lower)) {
        return 'Entertainment';
    }

    // Fallback to existing expense-parser keyword classifier
    const fallbackCat = getItemCategory(text);
    return CATEGORIES.includes(fallbackCat as ExpenseCategory) ? (fallbackCat as ExpenseCategory) : 'Other';
}

/**
 * Offline parser for ML Kit OCR text or shared plain text from PhonePe / GPay / Paytm receipts.
 */
export function parseSharedReceiptText(rawText: string): ParsedSharedReceipt {
    const normalized = (rawText || '')
        .replace(/[\u00A0\u200B\u200C\u200D]/g, ' ')
        .trim();

    const lower = normalized.toLowerCase();
    const isIncomingCredit =
        /\b(money\s*received|received\s*from|credited\s*to|cashback\s*received)\b/i.test(lower) &&
        !/\b(paid\s*to|payment\s*successful|sent\s*to|debited)\b/i.test(lower);

    // 1. Extract amount (prefer explicit currency symbol or payment keyword first)
    let amount: number | null = null;
    const lines = normalized
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);

    const isNonAmountLine = (line: string) =>
        /\b(a\/c|acc|acct|account|utr|ref|txn|transaction\s*id|upi\s*id|ifsc|bal|balance|card|am|pm)\b/i.test(line) ||
        /[xX*]{2,}\d+/.test(line) ||
        /\d{1,2}:\d{2}/.test(line) ||
        /\b\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/.test(line);

    const currencyMatches = Array.from(normalized.matchAll(/(?:₹|rs\.?|re\.?|inr)\s*[:\-]?\s*([\d,]+(?:\.\d{1,2})?)/gi));
    for (const m of currencyMatches) {
        const val = parseFloat(m[1].replace(/,/g, ''));
        if (Number.isFinite(val) && val > 0 && val <= 1000000) {
            amount = val;
            break;
        }
    }

    // Strategy 2: Amount right after "Paid" / "Sent" / "Amount" (when ML Kit drops ₹ symbol)
    if (amount === null) {
        for (const line of lines) {
            if (isNonAmountLine(line)) continue;
            const kwMatch = line.match(/\b(?:paid|sent|amount|debited(?:\s+by)?|total)\s*[:\-]?\s*([\d,]+(?:\.\d{1,2})?)\b/i);
            if (kwMatch && kwMatch[1]) {
                const val = parseFloat(kwMatch[1].replace(/,/g, ''));
                if (Number.isFinite(val) && val > 0 && val <= 1000000 && kwMatch[1].replace(/[,.\s]/g, '').length <= 7) {
                    amount = val;
                    break;
                }
            }
        }
    }

    // Strategy 3: Standalone numeric amount line (only pure number / currency symbol, never XX1949 or dates/times)
    if (amount === null) {
        const standaloneMatches: { raw: string; val: number }[] = [];
        for (const line of lines) {
            if (isNonAmountLine(line)) continue;
            const m = line.match(/^[₹?\s]*([\d,]+(?:\.\d{1,2})?)$/);
            if (m) {
                const digitsOnly = m[1].replace(/[,.\s]/g, '');
                const val = parseFloat(m[1].replace(/,/g, ''));
                if (Number.isFinite(val) && val > 0 && val <= 1000000 && digitsOnly.length <= 7) {
                    standaloneMatches.push({ raw: m[1].replace(/,/g, ''), val });
                }
            }
        }
        if (standaloneMatches.length > 0) {
            // ML Kit sometimes misreads '₹' as leading '7' (e.g. '₹959' -> '7959').
            // If another line on the same receipt shows the exact suffix (e.g. '959'), prefer that real amount.
            const corrected = standaloneMatches.find((cand) =>
                cand.raw.startsWith('7') &&
                cand.raw.length >= 3 &&
                standaloneMatches.some((other) => other !== cand && other.raw === cand.raw.slice(1))
            );
            amount = corrected
                ? parseFloat(corrected.raw.slice(1))
                : standaloneMatches[0].val;
        }
    }

    // 2. Extract merchant name
    let merchant = '';
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        // Pattern: "Paid to Village Super Market" or "To Village Super Market"
        const inlineMatch = line.match(/^(?:paid\s+to|sent\s+to|to|banking\s+name\s*[:\-]?)\s+(.+)$/i);
        if (inlineMatch && inlineMatch[1]) {
            const candidate = inlineMatch[1].trim();
            if (candidate.length >= 2 && !NOISE_LINE_REGEX.test(candidate) && !/@/.test(candidate)) {
                merchant = candidate;
                break;
            }
        }

        // Pattern: "Paid to" on one line, merchant name on the next line
        if (/^(?:paid\s+to|sent\s+to|to|banking\s+name\s*[:\-]?)$/i.test(line) && i + 1 < lines.length) {
            const nextLine = lines[i + 1].trim();
            if (nextLine.length >= 2 && !NOISE_LINE_REGEX.test(nextLine) && !/^[\d₹.,\s]+$/.test(nextLine) && !/@/.test(nextLine)) {
                merchant = nextLine;
                break;
            }
        }
    }

    // Fallback: pick first clean non-numeric, non-noise text line
    if (!merchant) {
        for (const line of lines) {
            if (
                line.length >= 3 &&
                line.length <= 50 &&
                !NOISE_LINE_REGEX.test(line) &&
                !/^[\d₹.,:\/\-\s]+$/.test(line) &&
                !/@/.test(line) &&
                !/\b(utr|ref|transaction\s*id|upi\s*id|debited|successful|completed|am|pm)\b/i.test(line)
            ) {
                merchant = line;
                break;
            }
        }
    }

    merchant = merchant.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 80) || 'UPI Payment';
    const category = detectCategoryFromText(`${merchant} ${normalized}`);

    return {
        amount,
        merchant,
        category,
        isIncomingCredit,
    };
}
