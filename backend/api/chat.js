import crypto from "crypto";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { PostHog } from "posthog-node";
import { randomUUID } from "node:crypto";

const posthogProjectToken = process.env.POSTHOG_API_KEY;
const posthogHost = process.env.POSTHOG_HOST;

if (process.env.NODE_ENV !== 'production') {
  if (!posthogProjectToken) {
    console.warn('POSTHOG_API_KEY variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_API_KEY is configured');
  }
  if (!posthogHost) {
    console.warn('POSTHOG_HOST variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_HOST is configured');
  }
}

const posthog = posthogProjectToken && posthogHost
  ? new PostHog(posthogProjectToken, {
      host: posthogHost,
      privacyMode: false,
      flushAt: 1,
      flushInterval: 0,
      requestTimeout: 2000,
      fetchRetryCount: 0,
    })
  : null;
const processAiSessionId = `serverless-${process.pid}-${randomUUID()}`;

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '10mb',
    },
  },
};

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BASE64_LENGTH = 8 * 1024 * 1024; // ~6MB binary payload

// Server-owned system instructions keyed by task mode (never accept arbitrary client prompts)
function buildSystemInstruction(mode, homeCurrencyCode = 'INR') {
  const safeCurrency = /^[A-Z]{3}$/.test(String(homeCurrencyCode || '')) ? String(homeCurrencyCode) : 'INR';

  switch (mode) {
    case 'chat':
      return 'You are a read-only financial advisor for an expense tracker app. You CANNOT add, delete, or modify expenses. The user will provide their current financial data (expenses, budget, budgetHistory, debts) in JSON format. Your ONLY job is to analyze this data and answer questions. You now have access to the user\'s spending distribution and can answer specific questions about categories like "Snacks". Be conversational, helpful, concise, and natural. Do not use markdown code blocks, reply in plain text.';

    case 'parse_expense':
      return `You are an AI assistant that helps users track and categorize their daily expenses, including multi-item lists, shared expenses, and payments to friends. When given a natural language input, your task is to:
        
1. Parse the input which may contain a single expense or a multi-item list of expenses (e.g., "milk 30 sugar 40").
2. Calculate the aggregate sum of all item amounts/prices combined. Set this as the "amount".
3. Extract and combine all item names into a single comma-separated description string. Set this as the "description".
4. Determine the dominant category from the items list. Choose from: Food, Transport, Utilities, Entertainment, Shopping, Health, Snacks, Drinks, Remittance, or Other.
   - For hot beverages (e.g., tea, coffee, chai, boost) and small food items, classify as 'Snacks'.
   - For cold beverages (e.g., water, juice, soda, milkshakes, cool drinks), classify as 'Drinks'.
   - If the description/items refer to sending money, transferring money, or remitting money home, to family, to mom, to dad, or to parents (containing words like sent, send, transfer, remit, remittance, family, mom, dad, parent), you MUST categorize it as 'Remittance' and set 'isRemittance' to true.
5. If the expense input contains time or part of the day (like '5 PM', 'morning'), extract it as 'time'. If not present, omit the time field.
6. Extract details about shared expenses or payments:
   - If the user mentions splitting the expense, extract the shared amount and indicate it's split.
   - If the user mentions paying a friend, extract the amount paid and the person or label if specified.
7. If the user describes an expense about sending money to family back home, transferring money internationally, or remitting across borders (e.g., "sent 500 dollars to family", "remitted 2000 to home account"), you must flag "isRemittance": true. You should also extract the 3-letter target currency code as "remittanceCode" if specified, or default to "${safeCurrency}".
8. If the input has multiple items, also populate an "items" array where each element contains "name" (string), "qty" (number, default 1), "total" (number, price of the item), and "category" (string, the unique category classification for this specific item).

Return a structured JSON response with keys:
- amount (number, the total sum of all items)
- description (text, comma-separated names of the items)
- category (text, the dominant category)
- time (text, optional)
- shared_amount (number, optional)
- paid_to (text, optional)
- note (text, optional)
- isRemittance (boolean, optional)
- remittanceCode (text, optional)
- items (array of objects with keys: name, qty, total, category; optional)

Examples:
Input: 'milk 30 sugar 40'
Output: { "amount": 70, "description": "milk, sugar", "category": "Food", "items": [{ "name": "milk", "qty": 1, "total": 30, "category": "Food" }, { "name": "sugar", "qty": 1, "total": 40, "category": "Food" }] }

Input: 'taxi 100 coffee 45'
Output: { "amount": 145, "description": "taxi, coffee", "category": "Transport", "items": [{ "name": "taxi", "qty": 1, "total": 100, "category": "Transport" }, { "name": "coffee", "qty": 1, "total": 45, "category": "Snacks" }] }

Input: 'Lunch 300 rupees split with friend 150'
Output: { "amount": 300, "description": "Lunch", "category": "Food", "shared_amount": 150, "note": "split with friend" }

Input: 'Paid friend 60 for movie'
Output: { "amount": 60, "description": "Movie payment", "category": "Entertainment", "paid_to": "friend" }

Input: 'sent 500 dollars to family'
Output: { "amount": 500, "description": "Sent money to family", "category": "Remittance", "isRemittance": true, "remittanceCode": "USD" }`;

    case 'parse_budget':
      return `You are an AI assistant that helps users set or update their budget or monthly income for financial tracking. When given a natural language input, your task is to extract:

1. The total budget or income amount as a number.
2. The duration in days as a number (convert weeks/months/monthly to days. E.g., 'monthly', 'per month', or '1 month' = 30 days). If NO duration is mentioned, set this to null.
3. Whether the user wants to ADD to an existing budget or income (e.g., "Add 500", "Increase by 1000", "Top up 200").

Return the result in JSON format with keys:
- budget_amount (number)
- budget_days (number or null)
- is_add_operation (boolean)

Examples:
Input: 'I want to set a budget of 4000 rupees for 1 week'
Output: { "budget_amount": 4000, "budget_days": 7, "is_add_operation": false }

Input: 'My monthly salary is 50,000'
Output: { "budget_amount": 50000, "budget_days": 30, "is_add_operation": false }

Input: 'Income 45000 for 1 month'
Output: { "budget_amount": 45000, "budget_days": 30, "is_add_operation": false }

Input: 'Add 1000 to my budget'
Output: { "budget_amount": 1000, "budget_days": null, "is_add_operation": true }

Input: 'Budget 5000' (Invalid duration)
Output: { "budget_amount": 5000, "budget_days": null, "is_add_operation": false }

Input: 'Increase budget by 500'
Output: { "budget_amount": 500, "budget_days": null, "is_add_operation": true }`;

    case 'ocr_receipt':
      return `Analyze the receipt image and extract the list of individual items found on the receipt/bill.
For each item found, extract:
1. itemName: The name or description of the individual item.
2. price: The price of the individual item (as a number).
3. category: The best matching category for that item from this list: Food, Transport, Utilities, Remittance, Shopping, Others.

STRICT RULE: If the uploaded image is clearly NOT a store receipt, grocery bill, invoice, or financial document (e.g., it is a person, a car, landscape, or a random meme/non-financial picture), you MUST instantly abort standard extraction and return this exact JSON error block:
{ "error": "invalid_document" }

Otherwise, you MUST respond with a valid JSON object ONLY containing an "items" array. Do not wrap in markdown blocks like \`\`\`json or \`\`\`. Do not write any other text. Return a raw, clean JSON string.
Format:
{
  "items": [
    {
      "itemName": "Walmart - Milk",
      "price": 4.50,
      "category": "Food"
    },
    {
      "itemName": "Walmart - Socks",
      "price": 8.00,
      "category": "Shopping"
    }
  ]
}`;

    case 'ocr_upi_receipt':
      return `Analyze this PhonePe, Google Pay (GPay), Paytm, BHIM, or bank UPI payment receipt screenshot.
Extract:
1. amount: The payment amount as a positive number (e.g., 80 or 450.50).
2. merchant: The recipient or merchant name (the person or shop paid, e.g., "Village Super Market", "Tea Shop", "Ramesh"). Clean out UPI IDs or bank account numbers.
3. category: Choose the single best category from: Food, Transport, Utilities, Entertainment, Shopping, Health, Snacks, Drinks, Remittance, Other.
   - Supermarkets, grocery stores, kirana, marts, shops (e.g., "Village Super Market") -> "Shopping"
   - Tea shops, coffee, chai, bakeries, small snacks -> "Snacks"
   - Cold drinks, juices, soda -> "Drinks"
   - Restaurants, Swiggy, Zomato, meals -> "Food"
   - Cabs, autos, metro, petrol, bus, train -> "Transport"
   - Electricity, phone recharge, broadband, bills -> "Utilities"
   - Pharmacies, clinics, hospitals -> "Health"
4. isIncomingCredit: true ONLY if the receipt clearly says you RECEIVED money (e.g. "Money Received", "Credited to your account"), otherwise false.

STRICT RULE: If the image is clearly NOT a payment receipt, UPI screenshot, or financial document, return:
{ "error": "invalid_document" }

Otherwise respond with raw JSON ONLY (no markdown):
{
  "amount": 80,
  "merchant": "Village Super Market",
  "category": "Shopping",
  "isIncomingCredit": false
}`;

    default:
      return null;
  }
}

function timingSafeCompare(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

// In-memory rate limiting (best-effort per warm serverless instance; pair with edge/KV store for multi-instance limits)
const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_REQUESTS_PER_WINDOW = 30;

async function captureGeminiGeneration({
  traceId,
  distinctId,
  model,
  contents,
  systemInstruction,
  response,
  output,
  latency,
  error,
}) {
  if (!posthog) return;

  const usage = response?.usageMetadata;
  const properties = {
    $ai_trace_id: traceId,
    $ai_session_id: processAiSessionId,
    $ai_span_id: randomUUID(),
    $ai_span_name: 'gemini_generate_content',
    $ai_model: model,
    $ai_provider: 'gemini',
    $ai_input: [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: contents },
    ],
    $ai_output_choices: output
      ? [{ role: 'assistant', content: output }]
      : [],
    $ai_latency: latency,
    ...(usage?.promptTokenCount !== undefined && {
      $ai_input_tokens: usage.promptTokenCount,
    }),
    ...(usage?.candidatesTokenCount !== undefined && {
      $ai_output_tokens: usage.candidatesTokenCount,
    }),
    ...(response?.candidates?.[0]?.finishReason && {
      $ai_stop_reason: response.candidates[0].finishReason,
    }),
    ...(error && {
      $ai_is_error: true,
      $ai_error: error?.message || String(error),
    }),
  };

  await posthog.captureAiImmediate({
    ...(distinctId ? { distinctId } : {}),
    event: '$ai_generation',
    properties,
  }).catch(() => {});
}

function isRateLimited(ip) {
  const now = Date.now();
  const timestamps = rateLimitMap.get(ip) || [];
  const recent = timestamps.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
    return true;
  }
  recent.push(now);
  rateLimitMap.set(ip, recent);
  if (rateLimitMap.size > 1000) {
    for (const [key, times] of rateLimitMap.entries()) {
      const valid = times.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
      if (valid.length === 0) rateLimitMap.delete(key);
      else rateLimitMap.set(key, valid);
    }
  }
  return false;
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'OPTIONS,POST');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Accept, Content-Type, X-Requested-With, x-app-secret'
  );
}

export default async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // Enforce App Secret (fail closed when unconfigured)
  const expectedSecret = process.env.APP_SECRET;
  if (!expectedSecret) {
    console.error('[Backend Proxy] APP_SECRET is not configured');
    return res.status(503).json({ error: 'Service authentication is not configured' });
  }

  const clientSecret = req.headers['x-app-secret'];
  if (!timingSafeCompare(clientSecret, expectedSecret)) {
    return res.status(401).json({ error: 'Unauthorized request' });
  }

  // Rate Limiting by IP (prefer platform-provided x-real-ip over spoofable x-forwarded-for)
  const clientIp =
    req.headers['x-real-ip'] ||
    req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
    req.socket?.remoteAddress ||
    'unknown';
  if (isRateLimited(clientIp)) {
    return res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
  }

  try {
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: 'Invalid request body' });
    }

    const { mode, prompt, image, mimeType, homeCurrencyCode, posthogDistinctId } = req.body;
    const systemInstructionText = buildSystemInstruction(mode, homeCurrencyCode);
    if (!systemInstructionText) {
      return res.status(400).json({ error: 'Invalid or missing task mode' });
    }

    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt is required and must be a string' });
    }

    if (prompt.length > 35000) {
      return res.status(400).json({ error: 'Prompt exceeds maximum character limit' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.error('[Backend Proxy] GEMINI_API_KEY is not configured');
      return res.status(503).json({ error: 'AI service is not configured' });
    }

    const genAI = new GoogleGenerativeAI(apiKey);

    let contents;
    if (image !== undefined && image !== null) {
      if (mode !== 'ocr_receipt' && mode !== 'ocr_upi_receipt') {
        return res.status(400).json({ error: 'Image uploads are only supported for receipt OCR' });
      }
      if (typeof image !== 'string' || image.length === 0 || image.length > MAX_IMAGE_BASE64_LENGTH) {
        return res.status(400).json({ error: 'Invalid or oversized image payload' });
      }
      const safeMimeType = ALLOWED_IMAGE_MIME_TYPES.has(mimeType) ? mimeType : 'image/jpeg';
      contents = [
        {
          inlineData: {
            data: image,
            mimeType: safeMimeType
          }
        },
        {
          text: prompt
        }
      ];
    } else {
      contents = prompt;
    }

    const envModel = process.env.GEMINI_MODEL;
    const validEnvModel = (envModel && !envModel.includes('1.5') && !envModel.includes('2.0-flash-lite')) ? envModel : null;
    const fallbackModels = [
      validEnvModel,
      'gemini-2.5-flash',
      'gemini-3.5-flash',
      'gemini-3.5-flash-lite'
    ].filter(Boolean).filter((m, i, self) => self.indexOf(m) === i);
    const traceId = randomUUID();
    const distinctId = typeof posthogDistinctId === 'string' && posthogDistinctId.length <= 200
      ? posthogDistinctId
      : undefined;

    let result = null;
    let lastError = null;
    let selectedModel = null;
    let selectedGenerationStartedAt = null;

    for (const modelName of fallbackModels) {
      const generationStartedAt = Date.now();
      try {
        const modelInstance = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction: systemInstructionText
        });
        result = await modelInstance.generateContent(contents);
        selectedModel = modelName;
        selectedGenerationStartedAt = generationStartedAt;
        if (result) break;
      } catch (geminiError) {
        await captureGeminiGeneration({
          traceId,
          distinctId,
          model: modelName,
          contents,
          systemInstruction: systemInstructionText,
          latency: (Date.now() - generationStartedAt) / 1000,
          error: geminiError,
        });
        console.warn(`[Backend Proxy] Model ${modelName} failed:`, geminiError?.message || geminiError);
        lastError = geminiError;
      }
    }

    if (!result) {
      throw lastError || new Error("All Gemini models failed to respond.");
    }

    const response = await result.response;

    let text = '';
    try {
      if (response && typeof response.text === 'function') {
        text = response.text();
      }
    } catch (e) {
      console.warn("[Backend Proxy] response.text() failed, extracting candidate text directly:", e);
    }

    if (!text && response?.candidates?.[0]?.content?.parts) {
      text = response.candidates[0].content.parts.map(p => p.text || '').join('');
    }

    if (!text && response?.candidates?.[0]?.finishReason) {
      const reason = response.candidates[0].finishReason;
      if (reason === 'SAFETY' || reason === 'RECITATION' || reason === 'BLOCKLIST') {
        text = `Response was blocked due to ${reason} filter.`;
      }
    }

    if (!text) {
      text = 'Unable to generate response.';
    }

    await captureGeminiGeneration({
      traceId,
      distinctId,
      model: selectedModel,
      contents,
      systemInstruction: systemInstructionText,
      response,
      output: text,
      latency: selectedGenerationStartedAt
        ? (Date.now() - selectedGenerationStartedAt) / 1000
        : undefined,
    });

    return res.status(200).json({ text });
  } catch (error) {
    console.error("Backend Proxy Error:", error);
    return res.status(500).json({ error: "Failed to process AI request. Please try again later." });
  }
}
