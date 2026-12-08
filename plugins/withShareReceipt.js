const {
    withAndroidManifest,
    withAppBuildGradle,
    withMainApplication,
    withDangerousMod,
} = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Expo Config Plugin to register Expense Tracker as an Android Share Target
 * (ACTION_SEND for image/* and text/plain) for PhonePe / GPay / Paytm receipts,
 * bundled with Google ML Kit Text Recognition for on-device offline OCR.
 */
const withShareReceipt = (config) => {
    // 1. Add ACTION_SEND intent-filters to MainActivity in AndroidManifest.xml
    config = withAndroidManifest(config, async (config) => {
        const androidManifest = config.modResults.manifest;
        if (!androidManifest.application || !androidManifest.application[0]) {
            return config;
        }

        const app = androidManifest.application[0];
        app.$ = app.$ || {};
        app.$['android:allowBackup'] = 'false';

        const activities = app.activity || [];
        const mainActivity = activities.find(
            (a) => a.$ && (a.$['android:name'] === '.MainActivity' || a.$['android:name']?.endsWith('.MainActivity'))
        );

        if (mainActivity) {
            mainActivity['intent-filter'] = mainActivity['intent-filter'] || [];

            const hasShareFilter = (mimeType) =>
                mainActivity['intent-filter'].some(
                    (filter) =>
                        filter.action?.some((act) => act.$?.['android:name'] === 'android.intent.action.SEND') &&
                        filter.data?.some((d) => d.$?.['android:mimeType'] === mimeType)
                );

            for (const mimeType of ['image/*', 'text/plain']) {
                if (!hasShareFilter(mimeType)) {
                    mainActivity['intent-filter'].push({
                        action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
                        category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
                        data: [{ $: { 'android:mimeType': mimeType } }],
                    });
                }
            }
        }

        return config;
    });

    // 2. Add Google ML Kit Text Recognition dependency for offline OCR
    config = withAppBuildGradle(config, (config) => {
        const depLine = '    implementation("com.google.mlkit:text-recognition:16.0.1")';
        if (!config.modResults.contents.includes('com.google.mlkit:text-recognition')) {
            config.modResults.contents = config.modResults.contents.replace(
                /dependencies\s*\{/,
                `dependencies {\n${depLine}`
            );
        }
        return config;
    });

    // 3. Register ShareReceiptPackage in MainApplication.kt
    config = withMainApplication(config, (config) => {
        let contents = config.modResults.contents;
        const pkgImport = 'import com.mohamedabdullah.expensetracker.ShareReceiptPackage';

        if (!contents.includes(pkgImport)) {
            contents = contents.replace(
                /package\s+[^\r\n]+/,
                (match) => `${match}\n\n${pkgImport}`
            );
        }

        if (!contents.includes('ShareReceiptPackage()')) {
            if (contents.includes('PackageList(this).packages.apply {')) {
                contents = contents.replace(
                    'PackageList(this).packages.apply {',
                    'PackageList(this).packages.apply {\n              add(ShareReceiptPackage())'
                );
            } else if (contents.includes('PackageList(this).packages')) {
                contents = contents.replace(
                    'PackageList(this).packages',
                    'PackageList(this).packages.apply { add(ShareReceiptPackage()) }'
                );
            }
        }

        config.modResults.contents = contents;
        return config;
    });

    // 4. Generate ShareReceiptModule.kt and ShareReceiptPackage.kt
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

            // Clean up legacy NotificationListener files if present in prebuilt folder
            for (const legacy of ['UpiNotificationListener.kt', 'UpiQuickActionReceiver.kt']) {
                const legacyPath = path.join(targetDir, legacy);
                if (fs.existsSync(legacyPath)) {
                    fs.unlinkSync(legacyPath);
                }
            }

            const moduleFile = path.join(targetDir, 'ShareReceiptModule.kt');
            const moduleContent = `package com.mohamedabdullah.expensetracker

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.util.Base64
import android.util.Log
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

class ShareReceiptModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), ActivityEventListener {

    companion object {
        private const val TAG = "ShareReceiptModule"
        private const val EVENT_NAME = "ON_SHARED_RECEIPT"
        private const val EXTRA_HANDLED = "expensetracker_share_handled"
        private const val MAX_IMAGE_DIM = 1280
    }

    private val executor = Executors.newSingleThreadExecutor()

    init {
        reactContext.addActivityEventListener(this)
    }

    override fun getName(): String = "ShareReceiptModule"

    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        // No-op
    }

    override fun onNewIntent(intent: Intent) {
        if (intent.action != Intent.ACTION_SEND) return
        if (intent.getBooleanExtra(EXTRA_HANDLED, false)) return
        intent.putExtra(EXTRA_HANDLED, true)

        executor.execute {
            try {
                val payload = extractSharePayload(intent)
                if (payload != null && reactContext.hasActiveReactInstance()) {
                    reactContext
                        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                        .emit(EVENT_NAME, payload)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to process new share intent", e)
            }
        }
    }

    @ReactMethod
    fun getInitialSharedReceipt(promise: Promise) {
        val activity = reactContext.currentActivity
        val intent = activity?.intent
        if (intent == null || intent.action != Intent.ACTION_SEND || intent.getBooleanExtra(EXTRA_HANDLED, false)) {
            promise.resolve(null)
            return
        }

        intent.putExtra(EXTRA_HANDLED, true)
        executor.execute {
            try {
                val payload = extractSharePayload(intent)
                promise.resolve(payload)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to read initial shared receipt", e)
                promise.reject("SHARE_READ_ERROR", e.message, e)
            }
        }
    }

    private fun extractSharePayload(intent: Intent): WritableMap? {
        val type = intent.type ?: ""
        if (type.startsWith("image/")) {
            @Suppress("DEPRECATION")
            val imageUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
            }

            if (imageUri == null) return null

            val bitmap = decodeScaledBitmap(imageUri) ?: return null
            val baos = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.JPEG, 80, baos)
            val base64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)

            var ocrText = ""
            try {
                val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
                val inputImage = InputImage.fromBitmap(bitmap, 0)
                val visionText = Tasks.await(recognizer.process(inputImage))
                ocrText = visionText.text ?: ""
                recognizer.close()
            } catch (e: Exception) {
                Log.w(TAG, "Offline ML Kit OCR failed, returning image only", e)
            } finally {
                bitmap.recycle()
            }

            val extraCaption = intent.getStringExtra(Intent.EXTRA_TEXT) ?: ""
            return Arguments.createMap().apply {
                putString("type", "image")
                putString("base64", base64)
                putString("ocrText", ocrText)
                if (extraCaption.isNotEmpty()) {
                    putString("caption", extraCaption)
                }
            }
        } else if (type == "text/plain") {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return null
            return Arguments.createMap().apply {
                putString("type", "text")
                putString("text", sharedText)
            }
        }
        return null
    }

    private fun decodeScaledBitmap(uri: Uri): Bitmap? {
        return try {
            val resolver = reactContext.contentResolver
            val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            resolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, boundsOpts)
            }

            var inSample = 1
            val maxDim = maxOf(boundsOpts.outWidth, boundsOpts.outHeight)
            while (maxDim / inSample > MAX_IMAGE_DIM * 2) {
                inSample *= 2
            }

            val decodeOpts = BitmapFactory.Options().apply { inSampleSize = inSample }
            val decoded = resolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, decodeOpts)
            } ?: return null

            val curMax = maxOf(decoded.width, decoded.height)
            if (curMax <= MAX_IMAGE_DIM) {
                return decoded
            }

            val scale = MAX_IMAGE_DIM.toFloat() / curMax.toFloat()
            val targetW = (decoded.width * scale).toInt().coerceAtLeast(1)
            val targetH = (decoded.height * scale).toInt().coerceAtLeast(1)
            val scaled = Bitmap.createScaledBitmap(decoded, targetW, targetH, true)
            if (scaled != decoded) decoded.recycle()
            scaled
        } catch (e: Exception) {
            Log.e(TAG, "Failed to decode shared image URI", e)
            null
        }
    }
}
`;
            fs.writeFileSync(moduleFile, moduleContent, 'utf8');

            const packageFile = path.join(targetDir, 'ShareReceiptPackage.kt');
            const packageContent = `package com.mohamedabdullah.expensetracker

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class ShareReceiptPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return listOf(ShareReceiptModule(reactContext))
    }

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
        return emptyList()
    }
}
`;
            fs.writeFileSync(packageFile, packageContent, 'utf8');
            return config;
        },
    ]);

    return config;
};

module.exports = withShareReceipt;
