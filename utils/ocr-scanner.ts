import AsyncStorage from '@react-native-async-storage/async-storage';
import { posthog } from './posthog';

const LAST_SCAN_DATE_KEY = 'lastScanDate';
const DAILY_SCAN_COUNT_KEY = 'dailyScanCount';

export async function checkDailyScanLimit(): Promise<{ allowed: boolean; count: number }> {
    const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD local time
    try {
        const lastDate = await AsyncStorage.getItem(LAST_SCAN_DATE_KEY);
        const countStr = await AsyncStorage.getItem(DAILY_SCAN_COUNT_KEY);
        let count = countStr ? parseInt(countStr, 10) : 0;

        if (lastDate !== today) {
            // Reset count for new day
            await AsyncStorage.setItem(LAST_SCAN_DATE_KEY, today);
            await AsyncStorage.setItem(DAILY_SCAN_COUNT_KEY, '0');
            return { allowed: true, count: 0 };
        }

        if (count >= 3) {
            return { allowed: false, count };
        }

        return { allowed: true, count };
    } catch (e) {
        console.error('Failed to check scan limit, failing closed', e);
        return { allowed: false, count: 3 };
    }
}

export async function incrementDailyScanCount(): Promise<number> {
    const today = new Date().toLocaleDateString('en-CA');
    try {
        const countStr = await AsyncStorage.getItem(DAILY_SCAN_COUNT_KEY);
        const currentCount = countStr ? parseInt(countStr, 10) : 0;
        const newCount = currentCount + 1;
        
        await AsyncStorage.setItem(LAST_SCAN_DATE_KEY, today);
        await AsyncStorage.setItem(DAILY_SCAN_COUNT_KEY, newCount.toString());
        return newCount;
    } catch (e) {
        console.error('Failed to increment scan count', e);
        return 0;
    }
}

export interface ScannedItem {
    itemName: string;
    price: number;
    category: string;
}

interface OCRResult {
    items?: ScannedItem[];
    error?: string;
}

export async function scanReceiptWithGemini(base64Image: string): Promise<OCRResult> {
    const proxyUrl = process.env.EXPO_PUBLIC_PROXY_URL;
    if (!proxyUrl) {
        throw new Error('Proxy URL is not configured. Please define EXPO_PUBLIC_PROXY_URL.');
    }

    const appSecret = process.env.EXPO_PUBLIC_APP_SECRET;
    let posthogDistinctId: string | undefined;
    try {
        posthogDistinctId = posthog ? await posthog.getDistinctId() : undefined;
    } catch {
        // Analytics identity must not affect receipt scanning.
    }

    const response = await fetch(proxyUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            ...(appSecret ? { 'x-app-secret': appSecret } : {}),
        },
        body: JSON.stringify({
            mode: 'ocr_receipt',
            prompt: 'Analyze this receipt image and extract all items as JSON.',
            image: base64Image,
            mimeType: 'image/jpeg',
            ...(posthogDistinctId ? { posthogDistinctId } : {}),
        })
    });

    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || `Proxy error: ${response.status}`);
    }

    const data = await response.json();
    const responseText = data.text || '';
    if (__DEV__) {
        console.log('Gemini OCR raw response:', responseText);
    }

    // Clean markdown code blocks if the model wrapped it anyway
    let cleaned = responseText.trim();
    if (cleaned.startsWith('```json')) {
        cleaned = cleaned.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    } else if (cleaned.startsWith('```')) {
        cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }
    cleaned = cleaned.trim();

    let parsed: any;
    try {
        parsed = JSON.parse(cleaned);
    } catch {
        const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            try {
                parsed = JSON.parse(jsonMatch[0]);
            } catch {
                throw new Error('Could not parse receipt data. Please check receipt clarity or enter details manually.');
            }
        } else {
            throw new Error('Could not parse receipt data. Please check receipt clarity or enter details manually.');
        }
    }
    
    if (parsed.error === 'invalid_document') {
        return { error: 'invalid_document' };
    }
    
    const items = Array.isArray(parsed.items) ? parsed.items.map((item: any) => {
        const itemName = item.itemName || 'Item';
        const price = typeof item.price === 'number' ? item.price : parseFloat(item.price) || 0;
        const category = item.category || 'Others';
        return { itemName, price, category };
    }) : [];

    return { items };
}

export interface UpiReceiptOCRResult {
    amount?: number;
    merchant?: string;
    category?: string;
    isIncomingCredit?: boolean;
    error?: string;
}

export async function scanUpiReceiptWithGemini(base64Image: string): Promise<UpiReceiptOCRResult> {
    const proxyUrl = process.env.EXPO_PUBLIC_PROXY_URL;
    if (!proxyUrl) {
        throw new Error('Proxy URL is not configured. Please define EXPO_PUBLIC_PROXY_URL.');
    }

    const appSecret = process.env.EXPO_PUBLIC_APP_SECRET;
    const response = await fetch(proxyUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            ...(appSecret ? { 'x-app-secret': appSecret } : {}),
        },
        body: JSON.stringify({
            mode: 'ocr_upi_receipt',
            prompt: 'Extract amount, merchant, category, and isIncomingCredit from this UPI payment receipt as JSON.',
            image: base64Image,
            mimeType: 'image/jpeg',
        })
    });

    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || `Proxy error: ${response.status}`);
    }

    const data = await response.json();
    const responseText = data.text || '';
    if (__DEV__) {
        console.log('Gemini UPI receipt raw response:', responseText);
    }

    let cleaned = responseText.trim();
    if (cleaned.startsWith('```json')) {
        cleaned = cleaned.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    } else if (cleaned.startsWith('```')) {
        cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }
    cleaned = cleaned.trim();

    let parsed: any;
    try {
        parsed = JSON.parse(cleaned);
    } catch {
        const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
            throw new Error('Could not parse shared receipt.');
        }
        parsed = JSON.parse(jsonMatch[0]);
    }

    if (parsed.error === 'invalid_document') {
        return { error: 'invalid_document' };
    }

    const amount = typeof parsed.amount === 'number' ? parsed.amount : parseFloat(parsed.amount);
    return {
        amount: Number.isFinite(amount) && amount > 0 ? amount : undefined,
        merchant: typeof parsed.merchant === 'string' && parsed.merchant.trim() ? parsed.merchant.trim() : undefined,
        category: typeof parsed.category === 'string' ? parsed.category.trim() : undefined,
        isIncomingCredit: Boolean(parsed.isIncomingCredit),
    };
}
