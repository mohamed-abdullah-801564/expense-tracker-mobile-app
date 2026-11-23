/**
 * Local test runner for UPI & SMS Notification Parser
 * Tests real-world Indian bank and UPI formats without needing an APK build.
 */
const testCases = [
    {
        name: 'PhonePe - Sent to friend',
        text: 'Sent ₹500 to Ramesh using Bank Account **1234',
        expectedDebit: true,
        expectedAmount: 500,
        expectedMerchant: 'Ramesh',
    },
    {
        name: 'PhonePe - Payment to merchant',
        text: 'Payment of ₹150 to Swiggy was successful using HDFC Bank **5678',
        expectedDebit: true,
        expectedAmount: 150,
        expectedMerchant: 'Swiggy',
    },
    {
        name: 'Google Pay - Paid to merchant',
        text: 'Paid ₹450.00 to Chai Point with Bank Account **9876',
        expectedDebit: true,
        expectedAmount: 450,
        expectedMerchant: 'Chai Point',
    },
    {
        name: 'SBI Bank SMS - Debited transfer to friend',
        text: 'Dear SBI User, your A/c ending 1234 debited by Rs 500.00 on 23Nov26 transfer to Ramesh UPI Ref 412356',
        expectedDebit: true,
        expectedAmount: 500,
        expectedMerchant: 'Ramesh',
    },
    {
        name: 'HDFC Bank SMS - Debit alert',
        text: 'HDFC Bank: Rs 250.00 debited from a/c **4321 on 23-11-26 to VPA uber@axis (UPI Ref No 987654).',
        expectedDebit: true,
        expectedAmount: 250,
        expectedMerchant: 'uber@axis',
    },
    {
        name: 'ICICI Bank SMS - Debit alert',
        text: 'ICICI Bank Acct XX567 debited for Rs 1200.00 on 23-Nov-26. Info: UPI/Swiggy/4321/PhonePe. Bal: Rs 15000.',
        expectedDebit: true,
        expectedAmount: 1200,
        expectedMerchant: 'Swiggy',
    },
    {
        name: 'Incoming Credit / Refund (Should be ignored)',
        text: 'Received Rs 500.00 in your A/c ending 1234 from Suresh',
        expectedDebit: false,
    },
    {
        name: 'Cashback received (Should be ignored)',
        text: 'Cashback of ₹25 credited to your PhonePe wallet for your transaction',
        expectedDebit: false,
    }
];

const DEBIT_KEYWORDS = /\b(paid|debited|spent|sent|transferred|transfer|payment|purchase|txn|withdrawn|dr)\b/i;
const CREDIT_KEYWORDS = /\b(received|credited|refund|refunded|request from|added to wallet|cashback)\b/i;

function parseMessage(text) {
    const isCredit = CREDIT_KEYWORDS.test(text) && !DEBIT_KEYWORDS.test(text);
    if (isCredit) {
        return { isValidDebit: false, reason: 'Credit/Refund ignored' };
    }

    if (!DEBIT_KEYWORDS.test(text)) {
        return { isValidDebit: false, reason: 'No debit keyword found' };
    }

    // Extract amount
    let amount = null;
    const p1 = /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i;
    const m1 = text.match(p1);
    if (m1 && m1[1]) {
        amount = parseFloat(m1[1].replace(/,/g, ''));
    } else {
        const p2 = /([\d,]+(?:\.\d{1,2})?)\s*(?:debited|paid|spent|sent|transferred)/i;
        const m2 = text.match(p2);
        if (m2 && m2[1]) amount = parseFloat(m2[1].replace(/,/g, ''));
    }

    // Extract merchant
    let merchant = 'Payment';
    const merchantPatterns = [
        /(?:paid to|payment to|sent to|transferred to|transfer to|to vpa)\s+([A-Za-z0-9\s&.'@-]+?)(?:\s+(?:using|with|via|from|on|ref|upi|for|\*\*|\.|$))/i,
        /(?:paid|sent|transferred|transfer|payment of|transfer of)\s+(?:₹|rs\.?|inr)?\s*[\d,.]+\s+to\s+([A-Za-z0-9\s&.'@-]+?)(?:\s+(?:using|with|via|from|on|ref|upi|for|was|\*\*|\.|$))/i,
        /Info:\s*UPI\/([A-Za-z0-9\s&.'@-]+?)\//i,
        /(?:debited.*towards|spent.*at|purchase at|spent at|\bat)\s+([A-Za-z0-9\s&.'@-]+?)(?:\s+(?:on|via|ref|\*\*|\.|$))/i,
    ];

    for (const pat of merchantPatterns) {
        const match = text.match(pat);
        if (match && match[1]) {
            const cand = match[1].trim();
            if (cand.length > 1 && cand.length < 40 && !/\b(bank|account|upi|card|ref|successful|using|with|via)\b/i.test(cand)) {
                merchant = cand;
                break;
            }
        }
    }

    return {
        isValidDebit: amount !== null && amount > 0,
        amount,
        merchant,
    };
}

console.log('=== Running Local UPI & SMS Parser Test Suite ===\n');
let passed = 0;
for (const tc of testCases) {
    const res = parseMessage(tc.text);
    const debitMatch = res.isValidDebit === tc.expectedDebit;
    const amountMatch = !tc.expectedDebit || Math.abs(res.amount - tc.expectedAmount) < 0.01;
    
    if (debitMatch && amountMatch) {
        console.log(`✅ [PASS] ${tc.name}`);
        console.log(`   Text: "${tc.text}"`);
        if (res.isValidDebit) {
            console.log(`   -> Amount: ₹${res.amount}, Merchant: "${res.merchant}"`);
        }
        passed++;
    } else {
        console.log(`❌ [FAIL] ${tc.name}`);
        console.log(`   Expected debit: ${tc.expectedDebit}, got: ${res.isValidDebit}`);
        console.log(`   Result:`, res);
    }
    console.log('');
}

console.log(`\nTest Summary: ${passed} / ${testCases.length} Passed!`);
