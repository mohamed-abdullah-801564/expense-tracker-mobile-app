const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Expo Config Plugin to add Android NotificationListenerService
 * for automatically capturing UPI & Bank payment notifications (GPay, PhonePe, Paytm).
 */
const withNotificationListener = (config) => {
    // 1. Register permissions and service in AndroidManifest.xml
    config = withAndroidManifest(config, async (config) => {
        const androidManifest = config.modResults.manifest;

        if (!androidManifest.application) {
            return config;
        }

        // Add required uses-permission entries
        androidManifest['uses-permission'] = androidManifest['uses-permission'] || [];
        const requiredPermissions = [
            'android.permission.POST_NOTIFICATIONS',
            'android.permission.VIBRATE',
            'android.permission.RECEIVE_BOOT_COMPLETED',
        ];

        for (const perm of requiredPermissions) {
            const exists = androidManifest['uses-permission'].some(
                (p) => p.$ && p.$['android:name'] === perm
            );
            if (!exists) {
                androidManifest['uses-permission'].push({
                    $: {
                        'android:name': perm,
                    },
                });
            }
        }

        const app = androidManifest.application[0];
        app.$ = app.$ || {};
        app.$['android:allowBackup'] = 'false';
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
        private const val CHANNEL_ID = "upi_expense_tracking_v3"
        private const val CHANNEL_NAME = "UPI Payment Alerts"
        private const val NOTIFICATION_ID_BASE = 99000

        // Known payment, banking and SMS packages across OnePlus, Xiaomi, Vivo, Samsung, Google, Truecaller
        private val PAYMENT_PACKAGES = setOf(
            "com.google.android.apps.nbu.paisa.user", // Google Pay
            "com.phonepe.app",                       // PhonePe
            "net.one97.paytm",                       // Paytm
            "com.dreamplug.androidapp",               // CRED
            "in.org.npci.upiapp",                    // BHIM
            "com.google.android.apps.messaging",     // Google Messages
            "com.samsung.android.messaging",         // Samsung SMS
            "com.android.mms",                        // Stock Android / Xiaomi SMS
            "com.xiaomi.mms",                        // MIUI SMS
            "com.coloros.mms",                       // OnePlus / Oppo / Realme SMS
            "com.vivo.mms",                          // Vivo SMS
            "com.truecaller"                         // Truecaller SMS
        )

        // Debit indicator keywords
        private val DEBIT_KEYWORDS = Pattern.compile(
            "\\\\b(paid|debited|spent|sent|transferred|transfer|payment|purchase|txn|withdrawn|dr)\\\\b",
            Pattern.CASE_INSENSITIVE
        )

        // Incoming money / credit indicator keywords (to ignore)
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
            // Ignore notifications posted by Expense Tracker itself
            if (packageName == applicationContext.packageName) return

            val isRelevantApp = PAYMENT_PACKAGES.contains(packageName) ||
                packageName.contains("bank") ||
                packageName.contains("pay") ||
                packageName.contains("upi") ||
                packageName.contains("messaging") ||
                packageName.contains("mms") ||
                packageName.contains("sms") ||
                packageName.contains("message") ||
                packageName.contains("truecaller") ||
                packageName.contains("telephony")

            if (!isRelevantApp) return

            val extras = sbn.notification?.extras ?: return
            val title = extras.getCharSequence("android.title")?.toString() ?: ""
            val text = extras.getCharSequence("android.text")?.toString() ?: ""
            val bigText = extras.getCharSequence("android.bigText")?.toString() ?: ""
            val fullText = (title + " " + text + " " + bigText).trim()

            if (fullText.isEmpty()) return

            // 1. Ignore if incoming credit/refund (unless there is also a debit keyword)
            if (CREDIT_KEYWORDS.matcher(fullText).find() && !DEBIT_KEYWORDS.matcher(fullText).find()) {
                return
            }

            // 2. Must contain payment/debit keyword
            if (!DEBIT_KEYWORDS.matcher(fullText).find()) {
                return
            }

            // 3. Extract amount
            val amount = extractAmount(fullText) ?: return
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
            // Sanitize: Do not log raw user financial amount or merchant to system Logcat in production
            Log.d(TAG, "Payment detected and categorized locally")

            // 6. Post Heads-Up Notification with Quick Category Action Buttons
            postInteractiveNotification(amount, merchant, category)
        } catch (e: Exception) {
            Log.e(TAG, "Error in onNotificationPosted", e)
        }
    }

    private fun extractAmount(text: String): Double? {
        // Strategy 1: Symbol prefix: ₹150, Rs. 150, Rs 150, INR 150
        val p1 = Pattern.compile("(?:₹|rs\\\\.?|inr)\\\\s*([\\\\d,]+(?:\\\\.\\\\d{1,2})?)", Pattern.CASE_INSENSITIVE)
        val m1 = p1.matcher(text)
        if (m1.find()) {
            val str = m1.group(1)?.replace(",", "")
            val amt = str?.toDoubleOrNull()
            if (amt != null && amt > 0) return amt
        }

        // Strategy 2: Amount before debit/paid: "150.00 debited", "500 paid", "250 spent"
        val p2 = Pattern.compile("([\\\\d,]+(?:\\\\.\\\\d{1,2})?)\\\\s*(?:debited|paid|spent|sent|transferred)", Pattern.CASE_INSENSITIVE)
        val m2 = p2.matcher(text)
        if (m2.find()) {
            val str = m2.group(1)?.replace(",", "")
            val amt = str?.toDoubleOrNull()
            if (amt != null && amt > 0) return amt
        }

        // Strategy 3: "debited by/for/of 150.00"
        val p3 = Pattern.compile("(?:debited|paid|sent)\\\\s+(?:by|for|of)?\\\\s*([\\\\d,]+(?:\\\\.\\\\d{1,2})?)", Pattern.CASE_INSENSITIVE)
        val m3 = p3.matcher(text)
        if (m3.find()) {
            val str = m3.group(1)?.replace(",", "")
            val amt = str?.toDoubleOrNull()
            if (amt != null && amt > 0) return amt
        }

        return null
    }

    private fun extractMerchant(fullText: String, title: String): String {
        // 1. "Paid to X", "Sent to X", "transfer to X"
        val p1 = Pattern.compile("(?:paid to|payment to|sent to|transferred to|transfer to|to vpa)\\\\s+([^.,\\\\n\\\\r]+)", Pattern.CASE_INSENSITIVE)
        val m1 = p1.matcher(fullText)
        if (m1.find()) {
            val candidate = m1.group(1)?.trim() ?: ""
            val cleaned = cleanMerchantName(candidate)
            if (cleaned.isNotEmpty()) return cleaned
        }

        // 2. "Sent ₹500 to Ramesh", "Paid Rs. 150 to Swiggy", "Payment of ₹150 to Swiggy"
        val p2 = Pattern.compile("(?:paid|sent|transferred|transfer|payment of|transfer of)\\\\s+(?:₹|rs\\\\.?|inr)?\\\\s*[\\\\d,.]+\\\\s+to\\\\s+([^.,\\\\n\\\\r]+)", Pattern.CASE_INSENSITIVE)
        val m2 = p2.matcher(fullText)
        if (m2.find()) {
            val candidate = m2.group(1)?.trim() ?: ""
            val cleaned = cleanMerchantName(candidate)
            if (cleaned.isNotEmpty()) return cleaned
        }

        // 3. Bank SMS Info pattern: "Info: UPI/Swiggy/..."
        val pInfo = Pattern.compile("Info:\\\\s*UPI\\\\/([^\\\\/]+)\\\\/", Pattern.CASE_INSENSITIVE)
        val mInfo = pInfo.matcher(fullText)
        if (mInfo.find()) {
            val candidate = mInfo.group(1)?.trim() ?: ""
            val cleaned = cleanMerchantName(candidate)
            if (cleaned.isNotEmpty()) return cleaned
        }

        // 4. "at Starbucks", "spent at Swiggy"
        val p3 = Pattern.compile("\\\\bat\\\\s+([^.,\\\\n\\\\r]+)", Pattern.CASE_INSENSITIVE)
        val m3 = p3.matcher(fullText)
        if (m3.find()) {
            val candidate = m3.group(1)?.trim() ?: ""
            val cleaned = cleanMerchantName(candidate)
            if (cleaned.isNotEmpty()) return cleaned
        }

        // 4. Title check
        if (title.contains("Paid to ", ignoreCase = true)) {
            val cleaned = cleanMerchantName(title.substringAfter("Paid to ").trim())
            if (cleaned.isNotEmpty()) return cleaned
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
        val lower = (merchant + " " + fullText).lowercase()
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

        val smallIcon = if (applicationInfo.icon != 0) applicationInfo.icon else android.R.drawable.ic_dialog_info

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val soundUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)
            val audioAttributes = android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            val channel = NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Alerts when UPI and bank payments are detected"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 300, 200, 300)
                setShowBadge(true)
                setSound(soundUri, audioAttributes)
                lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
            }
            notificationManager.createNotificationChannel(channel)
        }

        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)

        // 1. Action Button: 🍔 Food (Quick save without opening modal)
        val foodUri = Uri.parse("expensetracker://upi-quick-save?amount=" + amount + "&merchant=" + Uri.encode(merchant) + "&category=Food")
        val foodIntent = Intent(Intent.ACTION_VIEW, foodUri).apply {
            this.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
        }
        val foodPendingIntent = PendingIntent.getActivity(this, (System.currentTimeMillis() % 10000).toInt() + 1, foodIntent, flags)

        // 2. Action Button: 🛍️ Shopping (Quick save without opening modal)
        val shopUri = Uri.parse("expensetracker://upi-quick-save?amount=" + amount + "&merchant=" + Uri.encode(merchant) + "&category=Shopping")
        val shopIntent = Intent(Intent.ACTION_VIEW, shopUri).apply {
            this.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
        }
        val shopPendingIntent = PendingIntent.getActivity(this, (System.currentTimeMillis() % 10000).toInt() + 2, shopIntent, flags)

        // 3. Action Button: 🚕 Cab (Quick save without opening modal)
        val cabUri = Uri.parse("expensetracker://upi-quick-save?amount=" + amount + "&merchant=" + Uri.encode(merchant) + "&category=Transport")
        val cabIntent = Intent(Intent.ACTION_VIEW, cabUri).apply {
            this.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
        }
        val cabPendingIntent = PendingIntent.getActivity(this, (System.currentTimeMillis() % 10000).toInt() + 3, cabIntent, flags)

        // 4. Action Button: ✏️ Edit (Opens review modal so user can type & edit custom name)
        val editUri = Uri.parse("expensetracker://upi-detected?amount=" + amount + "&merchant=" + Uri.encode(merchant) + "&category=" + Uri.encode(category))
        val editIntent = Intent(Intent.ACTION_VIEW, editUri).apply {
            this.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
        }
        val editPendingIntent = PendingIntent.getActivity(this, (System.currentTimeMillis() % 10000).toInt() + 4, editIntent, flags)

        val formattedAmount = if (amount % 1.0 == 0.0) String.format("%.0f", amount) else String.format("%.2f", amount)

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(smallIcon)
            .setContentTitle("💸 Payment Detected: ₹" + formattedAmount)
            .setContentText("Paid to " + merchant + " • Select category or tap to edit")
            .setStyle(NotificationCompat.BigTextStyle().bigText("₹" + formattedAmount + " paid to " + merchant + " (" + category + ").\\nTap a quick category below, or tap to edit."))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setContentIntent(editPendingIntent)
            .addAction(0, "🍔 Food", foodPendingIntent)
            .addAction(0, "🛍️ Shop", shopPendingIntent)
            .addAction(0, "🚕 Cab", cabPendingIntent)
            .addAction(0, "✏️ Edit", editPendingIntent)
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
