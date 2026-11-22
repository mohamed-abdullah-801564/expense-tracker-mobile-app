const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Expo Config Plugin to add Android NotificationListenerService
 * for automatically capturing UPI & Bank payment notifications (GPay, PhonePe, Paytm).
 */
const withNotificationListener = (config) => {
    // 1. Register service in AndroidManifest.xml
    config = withAndroidManifest(config, async (config) => {
        const androidManifest = config.modResults.manifest;

        if (!androidManifest.application) {
            return config;
        }

        const app = androidManifest.application[0];
        app.service = app.service || [];

        const serviceName = 'com.mohamedabdullah.expensetracker.UpiNotificationListener';
        const exists = app.service.some((s) => s.$ && s.$['android:name'] === serviceName);

        if (!exists) {
            app.service.push({
                $: {
                    'android:name': serviceName,
                    'android:label': 'Expense Tracker Payment Reader',
                    'android:permission': 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
                    'android:exported': 'true',
                },
                'intent-filter': [
                    {
                        action: [
                            {
                                $: {
                                    'android:name': 'android.service.notification.NotificationListenerService',
                                },
                            },
                        ],
                    },
                ],
            });
        }

        return config;
    });

    // 2. Generate native UpiNotificationListener.kt file so Gradle compilation and binding succeed
    config = withDangerousMod(config, [
        'android',
        async (config) => {
            const projectRoot = config.modRequest.projectRoot;
            const targetDir = path.join(
                projectRoot,
                'android',
                'app',
                'src',
                'main',
                'java',
                'com',
                'mohamedabdullah',
                'expensetracker'
            );

            if (!fs.existsSync(targetDir)) {
                fs.mkdirSync(targetDir, { recursive: true });
            }

            const kotlinFile = path.join(targetDir, 'UpiNotificationListener.kt');
            const kotlinContent = `package com.mohamedabdullah.expensetracker

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import java.util.regex.Pattern

class UpiNotificationListener : NotificationListenerService() {

    companion object {
        private const val TAG = "UpiNotificationListener"
        private const val CHANNEL_ID = "upi_expense_tracking_v1"
        private const val CHANNEL_NAME = "UPI Payment Alerts"
        private const val NOTIFICATION_ID_BASE = 99000

        // Known payment, banking and SMS packages
        private val PAYMENT_PACKAGES = setOf(
            "com.google.android.apps.nbu.paisa.user", // Google Pay
            "com.phonepe.app",                       // PhonePe
            "net.one97.paytm",                       // Paytm
            "com.dreamplug.androidapp",               // CRED
            "in.org.npci.upiapp",                    // BHIM
            "com.google.android.apps.messaging",     // Google Messages (SMS)
            "com.samsung.android.messaging",         // Samsung SMS
            "com.android.mms"                        // Stock Android SMS
        )

        // Amount pattern: ₹150, Rs. 150, Rs 150, INR 150
        private val AMOUNT_PATTERN = Pattern.compile(
            "(?:₹|rs\\\\.?|inr)\\\\s*([\\\\d,]+(?:\\\\.\\\\d{1,2})?)",
            Pattern.CASE_INSENSITIVE
        )

        // Keywords indicating outbound debit / payment
        private val DEBIT_KEYWORDS = Pattern.compile(
            "\\\\b(paid|debited|spent|sent to|transferred to|payment to|payment of|purchase of|txn of|txn to)\\\\b",
            Pattern.CASE_INSENSITIVE
        )

        // Keywords indicating incoming money / credit (to ignore)
        private val CREDIT_KEYWORDS = Pattern.compile(
            "\\\\b(received|credited|refund|refunded|request from|added to wallet|cashback)\\\\b",
            Pattern.CASE_INSENSITIVE
        )
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        super.onNotificationPosted(sbn)
        if (sbn == null) return

        try {
            val packageName = sbn.packageName ?: ""
            // Ignore notifications posted by our own app
            if (packageName == applicationContext.packageName) return

            val isPayment = PAYMENT_PACKAGES.contains(packageName) ||
                packageName.contains("bank") ||
                packageName.contains("pay") ||
                packageName.contains("upi") ||
                packageName.contains("messaging")

            if (!isPayment) return

            val extras = sbn.notification?.extras ?: return
            val title = extras.getCharSequence("android.title")?.toString() ?: ""
            val text = extras.getCharSequence("android.text")?.toString() ?: ""
            val bigText = extras.getCharSequence("android.bigText")?.toString() ?: ""
            val fullText = (title + " " + text + " " + bigText).trim()

            if (fullText.isEmpty()) return

            // 1. Filter out credits / cashback unless explicit debit exists
            if (CREDIT_KEYWORDS.matcher(fullText).find() && !DEBIT_KEYWORDS.matcher(fullText).find()) {
                return
            }

            // 2. Must contain debit keywords
            if (!DEBIT_KEYWORDS.matcher(fullText).find()) {
                return
            }

            // 3. Extract amount
            val amountMatcher = AMOUNT_PATTERN.matcher(fullText)
            var amountStr: String? = null
            if (amountMatcher.find()) {
                amountStr = amountMatcher.group(1)?.replace(",", "")
            }

            if (amountStr.isNullOrEmpty()) return
            val amount = amountStr.toDoubleOrNull() ?: return
            if (amount <= 0.0) return

            // 4. Extract merchant / recipient name
            var merchant = extractMerchant(fullText, title)
            if (merchant.isEmpty()) {
                merchant = if (packageName.contains("paisa") || packageName.contains("gpay")) "Google Pay"
                           else if (packageName.contains("phonepe")) "PhonePe"
                           else if (packageName.contains("paytm")) "Paytm"
                           else "UPI Payment"
            }

            // 5. Predict category
            val category = guessCategory(merchant, fullText)
            Log.d(TAG, "Captured UPI payment: ₹" + amount + " to " + merchant + " (" + category + ")")

            // 6. Post Heads-Up Notification on Phone
            postInteractiveNotification(amount, merchant, category)
        } catch (e: Exception) {
            Log.e(TAG, "Error in onNotificationPosted", e)
        }
    }

    private fun extractMerchant(fullText: String, title: String): String {
        val p1 = Pattern.compile("(?:paid to|sent to|transferred to|payment to)\\\\s+([^.,\\\\n\\\\r]+)", Pattern.CASE_INSENSITIVE)
        val m1 = p1.matcher(fullText)
        if (m1.find()) {
            val candidate = m1.group(1)?.trim() ?: ""
            return cleanMerchantName(candidate)
        }

        if (title.contains("Paid to ", ignoreCase = true)) {
            return cleanMerchantName(title.substringAfter("Paid to ").trim())
        }

        val p3 = Pattern.compile("\\\\bat\\\\s+([^.,\\\\n\\\\r]+)", Pattern.CASE_INSENSITIVE)
        val m3 = p3.matcher(fullText)
        if (m3.find()) {
            return cleanMerchantName(m3.group(1)?.trim() ?: "")
        }

        return ""
    }

    private fun cleanMerchantName(raw: String): String {
        return raw.replace(Pattern.compile("\\\\s+(using|with|via|from|on|ref|vpa|upi).*", Pattern.CASE_INSENSITIVE).toRegex(), "")
            .replace(Pattern.compile("[#*]+.*").toRegex(), "")
            .trim()
            .take(30)
    }

    private fun guessCategory(merchant: String, fullText: String): String {
        val lower = (merchant + " " + fullText).toLowerCase()
        return when {
            lower.contains("swiggy") || lower.contains("zomato") || lower.contains("chai") ||
            lower.contains("tea") || lower.contains("food") || lower.contains("cafe") ||
            lower.contains("restaurant") || lower.contains("coffee") || lower.contains("bakery") -> "Food"

            lower.contains("uber") || lower.contains("ola") || lower.contains("rapido") ||
            lower.contains("metro") || lower.contains("petrol") || lower.contains("fuel") -> "Transport"

            lower.contains("amazon") || lower.contains("flipkart") || lower.contains("myntra") ||
            lower.contains("blinkit") || lower.contains("zepto") || lower.contains("mart") ||
            lower.contains("shop") || lower.contains("store") -> "Shopping"

            lower.contains("electricity") || lower.contains("bill") || lower.contains("recharge") ||
            lower.contains("airtel") || lower.contains("jio") || lower.contains("water") ||
            lower.contains("gas") -> "Utilities"

            lower.contains("netflix") || lower.contains("spotify") || lower.contains("pvr") ||
            lower.contains("cinema") || lower.contains("movie") -> "Entertainment"

            lower.contains("pharmacy") || lower.contains("apollo") || lower.contains("clinic") ||
            lower.contains("hospital") || lower.contains("med") -> "Health"

            else -> "Other"
        }
    }

    private fun postInteractiveNotification(amount: Double, merchant: String, category: String) {
        val notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Alerts when UPI and bank payments are detected"
                enableVibration(true)
                setShowBadge(true)
            }
            notificationManager.createNotificationChannel(channel)
        }

        val deepLinkUri = Uri.parse("expensetracker://upi-detected?amount=" + amount + "&merchant=" + Uri.encode(merchant) + "&category=" + Uri.encode(category))
        val intent = Intent(Intent.ACTION_VIEW, deepLinkUri).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
        }

        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val pendingIntent = PendingIntent.getActivity(this, (System.currentTimeMillis() % 10000).toInt(), intent, flags)

        val formattedAmount = if (amount % 1.0 == 0.0) String.format("%.0f", amount) else String.format("%.2f", amount)

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle("💸 Payment Detected: ₹" + formattedAmount)
            .setContentText("Paid to " + merchant + " • Tap to categorize & save")
            .setStyle(NotificationCompat.BigTextStyle().bigText("₹" + formattedAmount + " paid to " + merchant + " (" + category + ").\\nTap to review, edit, or save directly to Expense Tracker."))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .build()

        val notificationId = NOTIFICATION_ID_BASE + (System.currentTimeMillis() % 1000).toInt()
        notificationManager.notify(notificationId, notification)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        super.onNotificationRemoved(sbn)
    }
}
`;
            fs.writeFileSync(kotlinFile, kotlinContent, 'utf8');
            return config;
        },
    ]);

    return config;
};

module.exports = withNotificationListener;
