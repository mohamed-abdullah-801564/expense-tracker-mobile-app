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

        // Register internal non-exported BroadcastReceiver for background quick-save & dismiss actions
        app.receiver = app.receiver || [];
        const receiverName = 'com.mohamedabdullah.expensetracker.UpiQuickActionReceiver';
        const receiverExists = app.receiver.some((r) => r.$ && r.$['android:name'] === receiverName);
        if (!receiverExists) {
            app.receiver.push({
                $: {
                    'android:name': receiverName,
                    'android:exported': 'false',
                },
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
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.regex.Pattern

class UpiNotificationListener : NotificationListenerService() {

    companion object {
        private const val TAG = "UpiNotificationListener"
        private const val CHANNEL_ID = "upi_expense_tracking_v3"
        private const val CHANNEL_NAME = "UPI Payment Alerts"
        private const val NOTIFICATION_ID_BASE = 99000
        private const val DEDUP_WINDOW_MS = 3 * 60 * 1000L // 3 minutes
        private val REQUEST_CODE_COUNTER = AtomicInteger(1000)
        private val NOTIFICATION_COUNTER = AtomicInteger(0)
        private val RECENT_PAYMENTS = ConcurrentHashMap<String, Long>()

        private val EXCLUDED_PACKAGES = setOf(
            "com.whatsapp",
            "com.whatsapp.w4b",
            "org.telegram.messenger",
            "com.facebook.orca",
            "com.instagram.android",
            "com.discord",
            "com.snapchat.android"
        )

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

        // Explicit outbound debit phrases required to override a credit/refund match
        private val OUTBOUND_DEBIT_OVERRIDE = Pattern.compile(
            "\\\\b(debited|spent|withdrawn|dr|you paid|paid to|sent to|transferred to|transfer to|(?:paid|sent|transferred|transfer|payment of)\\\\s+(?:₹|rs\\\\.?|inr)?\\\\s*[\\\\d,.]+\\\\s+to)\\\\b",
            Pattern.CASE_INSENSITIVE
        )

        // Incoming money / credit indicator keywords (to ignore)
        private val CREDIT_KEYWORDS = Pattern.compile(
            "\\\\b(received|credited|refund|refunded|request from|requested|sent you|added to wallet|cashback|reward)\\\\b",
            Pattern.CASE_INSENSITIVE
        )
    }

    private fun readAsyncStorageValue(key: String): String? {
        return try {
            val dbFile = applicationContext.getDatabasePath("RKStorage")
            if (!dbFile.exists()) return null
            val db = SQLiteDatabase.openDatabase(dbFile.absolutePath, null, SQLiteDatabase.OPEN_READONLY)
            db.use { database ->
                database.rawQuery(
                    "SELECT value FROM catalystLocalStorage WHERE key = ? LIMIT 1",
                    arrayOf(key)
                ).use { cursor ->
                    if (cursor.moveToFirst()) cursor.getString(0) else null
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun isAutoTrackingAuthorized(): Boolean {
        val enabled = readAsyncStorageValue("auto_tracking_enabled")
        if (enabled != "true") return false

        val subRaw = readAsyncStorageValue("user_subscription_state_v1") ?: return false
        return try {
            val json = JSONObject(subRaw)
            if (json.optBoolean("isPro", false)) return true
            if (!json.optBoolean("trialActive", false)) return false
            val endsAt = json.optString("trialEndsAt", "")
            if (endsAt.isEmpty()) return false
            val parser = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }
            val normalized = endsAt.substringBefore(".").substringBefore("Z")
            val endTime = parser.parse(normalized)?.time ?: return false
            System.currentTimeMillis() <= endTime
        } catch (_: Exception) {
            false
        }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        super.onNotificationPosted(sbn)
        if (sbn == null) return

        try {
            val packageName = sbn.packageName ?: ""
            // Ignore notifications posted by Expense Tracker itself or chat/social apps
            if (packageName == applicationContext.packageName || EXCLUDED_PACKAGES.contains(packageName)) return

            if (!isAutoTrackingAuthorized()) return

            val isRelevantApp = PAYMENT_PACKAGES.contains(packageName) ||
                packageName.contains("bank") ||
                packageName.contains(".pay") ||
                packageName.endsWith("pay") ||
                packageName.contains("upi") ||
                packageName.contains("messaging") ||
                packageName.contains("mms") ||
                packageName.contains("sms") ||
                packageName.contains("truecaller") ||
                packageName.contains("telephony")

            if (!isRelevantApp) return

            val extras = sbn.notification?.extras ?: return
            val title = extras.getCharSequence("android.title")?.toString() ?: ""
            val text = extras.getCharSequence("android.text")?.toString() ?: ""
            val bigText = extras.getCharSequence("android.bigText")?.toString() ?: ""
            val rawCombined = (title + " " + text + " " + bigText)
            val fullText = rawCombined
                .replace("\\u00A0", " ")
                .replace("\\u200B", "")
                .replace("\\u200C", "")
                .replace("\\u200D", "")
                .replace(Regex("\\\\s+"), " ")
                .trim()

            if (fullText.isEmpty()) return

            // 1. Ignore if incoming credit/refund unless an explicit outbound debit phrase is present
            if (CREDIT_KEYWORDS.matcher(fullText).find() && !OUTBOUND_DEBIT_OVERRIDE.matcher(fullText).find()) {
                return
            }

            // 2. Must contain payment/debit keyword
            if (!DEBIT_KEYWORDS.matcher(fullText).find()) {
                return
            }

            // 3. Extract amount
            val amount = extractAmount(fullText) ?: return
            if (amount <= 0.0 || amount > 1000000.0) return

            // 4. Deduplicate same payment amount across GPay/PhonePe + Bank SMS within 3 minutes
            val now = System.currentTimeMillis()
            val dedupKey = Math.round(amount * 100).toString()
            val lastSeen = RECENT_PAYMENTS[dedupKey]
            if (lastSeen != null && (now - lastSeen) < DEDUP_WINDOW_MS) {
                return
            }
            RECENT_PAYMENTS[dedupKey] = now
            if (RECENT_PAYMENTS.size > 100) {
                RECENT_PAYMENTS.entries.removeIf { (now - it.value) >= DEDUP_WINDOW_MS }
            }

            // 5. Extract merchant / recipient name
            var merchant = extractMerchant(fullText, title)
            if (merchant.isEmpty()) {
                merchant = if (packageName.contains("paisa") || packageName.contains("gpay")) "Google Pay"
                           else if (packageName.contains("phonepe")) "PhonePe"
                           else if (packageName.contains("paytm")) "Paytm"
                           else "UPI Payment"
            }

            // 6. Predict category
            val category = guessCategory(merchant, fullText)
            // Sanitize: Do not log raw user financial amount or merchant to system Logcat in production
            Log.d(TAG, "Payment detected and categorized locally")

            // 7. Post minimal Heads-Up Notification with Quick Save, Edit/Category, and Dismiss
            postInteractiveNotification(amount, merchant, category)
        } catch (e: Exception) {
            Log.e(TAG, "Error in onNotificationPosted", e)
        }
    }

    private fun extractAmount(text: String): Double? {
        // Strategy 1: Symbol prefix: ₹80, ₹ 80, Rs.80/-, Rs. 150, Rs 150, INR 150
        val p1 = Pattern.compile("(?:₹|rs\\\\.?|inr)\\\\s*([\\\\d,]+(?:\\\\.\\\\d{1,2})?)", Pattern.CASE_INSENSITIVE)
        val m1 = p1.matcher(text)
        if (m1.find()) {
            val str = m1.group(1)?.replace(",", "")
            val amt = str?.toDoubleOrNull()
            if (amt != null && amt > 0) return amt
        }

        // Strategy 2: Amount before INR/debited/paid: "80.00 INR debited", "150.00 debited", "500 paid", "250 spent"
        val p2 = Pattern.compile("([\\\\d,]+(?:\\\\.\\\\d{1,2})?)\\\\s*(?:inr|debited|paid|spent|sent|transferred)", Pattern.CASE_INSENSITIVE)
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
            lower.contains("chai") || lower.contains("tea") || lower.contains("coffee") ||
            lower.contains("cafe") || lower.contains("bakery") || lower.contains("samosa") ||
            lower.contains("snack") || lower.contains("biscuit") -> "Snacks"

            lower.contains("juice") || lower.contains("soda") || lower.contains("milkshake") ||
            lower.contains("drink") || lower.contains("beverage") -> "Drinks"

            lower.contains("swiggy") || lower.contains("zomato") || lower.contains("food") ||
            lower.contains("restaurant") || lower.contains("biryani") || lower.contains("meal") ||
            lower.contains("lunch") || lower.contains("dinner") || lower.contains("breakfast") -> "Food"

            lower.contains("uber") || lower.contains("ola") || lower.contains("rapido") ||
            lower.contains("metro") || lower.contains("petrol") || lower.contains("fuel") ||
            lower.contains("cab") || lower.contains("auto") || lower.contains("irctc") -> "Transport"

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
        val notificationId = NOTIFICATION_ID_BASE + (NOTIFICATION_COUNTER.incrementAndGet() % 1000)

        // 1. Background Quick Save button (does NOT open the app; saves directly to queue and dismisses)
        val saveIntent = Intent(this, UpiQuickActionReceiver::class.java).apply {
            action = UpiQuickActionReceiver.ACTION_QUICK_SAVE
            putExtra(UpiQuickActionReceiver.EXTRA_AMOUNT, amount)
            putExtra(UpiQuickActionReceiver.EXTRA_MERCHANT, merchant)
            putExtra(UpiQuickActionReceiver.EXTRA_CATEGORY, category)
            putExtra(UpiQuickActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
        }
        val savePendingIntent = PendingIntent.getBroadcast(this, REQUEST_CODE_COUNTER.incrementAndGet(), saveIntent, flags)

        // 2. Edit / Choose Category button & Notification Tap (opens minimal review popup with Category dropdown)
        val editUri = Uri.parse(
            "expensetracker://upi-detected?amount=" + amount +
                "&merchant=" + Uri.encode(merchant) +
                "&category=" + Uri.encode(category) +
                "&nid=" + notificationId
        )
        val editIntent = Intent(Intent.ACTION_VIEW, editUri).apply {
            setPackage(applicationContext.packageName)
            this.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
        }
        val editPendingIntent = PendingIntent.getActivity(this, REQUEST_CODE_COUNTER.incrementAndGet(), editIntent, flags)

        // 3. Dismiss button (clears notification in background without opening the app)
        val dismissIntent = Intent(this, UpiQuickActionReceiver::class.java).apply {
            action = UpiQuickActionReceiver.ACTION_DISMISS
            putExtra(UpiQuickActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
        }
        val dismissPendingIntent = PendingIntent.getBroadcast(this, REQUEST_CODE_COUNTER.incrementAndGet(), dismissIntent, flags)

        val formattedAmount = if (amount % 1.0 == 0.0) String.format(Locale.US, "%.0f", amount) else String.format(Locale.US, "%.2f", amount)

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(smallIcon)
            .setContentTitle("💸 Paid ₹" + formattedAmount + " • " + merchant)
            .setContentText("Category: " + category + " • Tap Save or Edit Category")
            .setStyle(NotificationCompat.BigTextStyle().bigText("₹" + formattedAmount + " paid to " + merchant + " (" + category + ").\\nTap Save to record silently, or Category / Edit to change."))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setContentIntent(editPendingIntent)
            .addAction(0, "✅ Save (" + category + ")", savePendingIntent)
            .addAction(0, "✏️ Category / Edit", editPendingIntent)
            .addAction(0, "✕ Dismiss", dismissPendingIntent)
            .build()

        notificationManager.notify(notificationId, notification)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        super.onNotificationRemoved(sbn)
    }
}
`;
            fs.writeFileSync(kotlinFile, kotlinContent, 'utf8');

            const receiverFile = path.join(targetDir, 'UpiQuickActionReceiver.kt');
            const receiverContent = `package com.mohamedabdullah.expensetracker

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

class UpiQuickActionReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "UpiQuickActionReceiver"
        const val ACTION_QUICK_SAVE = "com.mohamedabdullah.expensetracker.ACTION_UPI_QUICK_SAVE"
        const val ACTION_DISMISS = "com.mohamedabdullah.expensetracker.ACTION_UPI_DISMISS"
        const val EXTRA_AMOUNT = "amount"
        const val EXTRA_MERCHANT = "merchant"
        const val EXTRA_CATEGORY = "category"
        const val EXTRA_NOTIFICATION_ID = "notificationId"
        private const val PENDING_KEY = "pending_upi_expenses"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, -1)
        if (notificationId != -1) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(notificationId)
        }

        if (intent.action == ACTION_DISMISS) {
            return
        }

        if (intent.action == ACTION_QUICK_SAVE) {
            val amount = intent.getDoubleExtra(EXTRA_AMOUNT, 0.0)
            if (amount <= 0.0 || amount.isNaN() || amount.isInfinite()) return

            val merchant = (intent.getStringExtra(EXTRA_MERCHANT) ?: "UPI Payment").trim().ifEmpty { "UPI Payment" }.take(80)
            val category = (intent.getStringExtra(EXTRA_CATEGORY) ?: "Other").trim().ifEmpty { "Other" }

            try {
                val nowIso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
                    timeZone = TimeZone.getTimeZone("UTC")
                }.format(Date())

                val item = JSONObject().apply {
                    put("id", "upi-" + System.currentTimeMillis() + "-" + (Math.random() * 10000).toInt())
                    put("amount", amount)
                    put("description", merchant)
                    put("category", category)
                    put("date", nowIso)
                    put("createdAt", nowIso)
                    put("source", "auto_upi")
                }

                val dbFile = context.applicationContext.getDatabasePath("RKStorage")
                val db = SQLiteDatabase.openOrCreateDatabase(dbFile, null)
                db.use { database ->
                    database.execSQL("CREATE TABLE IF NOT EXISTS catalystLocalStorage (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
                    var existingArray = JSONArray()
                    database.rawQuery(
                        "SELECT value FROM catalystLocalStorage WHERE key = ? LIMIT 1",
                        arrayOf(PENDING_KEY)
                    ).use { cursor ->
                        if (cursor.moveToFirst()) {
                            val raw = cursor.getString(0)
                            if (!raw.isNullOrEmpty()) {
                                existingArray = try { JSONArray(raw) } catch (_: Exception) { JSONArray() }
                            }
                        }
                    }
                    existingArray.put(item)
                    database.execSQL(
                        "INSERT OR REPLACE INTO catalystLocalStorage (key, value) VALUES (?, ?)",
                        arrayOf(PENDING_KEY, existingArray.toString())
                    )
                }

                val formattedAmount = if (amount % 1.0 == 0.0) String.format(Locale.US, "%.0f", amount) else String.format(Locale.US, "%.2f", amount)
                Handler(Looper.getMainLooper()).post {
                    Toast.makeText(
                        context.applicationContext,
                        "Saved ₹" + formattedAmount + " • " + merchant + " (" + category + ")",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to queue background UPI expense", e)
            }
        }
    }
}
`;
            fs.writeFileSync(receiverFile, receiverContent, 'utf8');
            return config;
        },
    ]);

    return config;
};

module.exports = withNotificationListener;
