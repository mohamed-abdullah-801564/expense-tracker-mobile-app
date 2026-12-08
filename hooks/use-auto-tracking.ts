import { useState, useEffect, useCallback } from 'react';
import { Platform, Alert, Linking } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseUpiNotification, ParsedUpiNotification } from '@/utils/upi-notification-parser';
import { useExpenses } from '@/hooks/expense-store';
import { posthog } from '@/utils/posthog';

const AUTO_TRACKING_ENABLED_KEY = 'auto_tracking_enabled';
const RECENT_TRACKED_CACHE_KEY = 'recent_tracked_notifications';

interface RecentTrackedItem {
    amount: number;
    merchant: string;
    timestamp: number;
}

export function useAutoTracking() {
    const [isAutoTrackingEnabled, setIsAutoTrackingEnabled] = useState<boolean>(false);
    const [isLoading, setIsLoading] = useState<boolean>(true);
    const { addExpense, allExpenses } = useExpenses();

    useEffect(() => {
        loadSettings();
    }, []);

    const loadSettings = async () => {
        try {
            const stored = await AsyncStorage.getItem(AUTO_TRACKING_ENABLED_KEY);
            if (stored !== null) {
                setIsAutoTrackingEnabled(stored === 'true');
            }
        } catch (e) {
            console.error('Failed to load auto-tracking settings:', e);
        } finally {
            setIsLoading(false);
        }
    };

    const setAutoTrackingEnabled = async (enabled: boolean) => {
        try {
            await AsyncStorage.setItem(AUTO_TRACKING_ENABLED_KEY, enabled ? 'true' : 'false');
            setIsAutoTrackingEnabled(enabled);

            if (enabled && Platform.OS === 'android') {
                promptAndroidNotificationListenerPermission();
            }
        } catch (e) {
            console.error('Failed to save auto-tracking settings:', e);
        }
    };

    const promptAndroidNotificationListenerPermission = () => {
        Alert.alert(
            'Prominent Disclosure: Notification Access',
            'Expense Tracker needs Notification Access to automatically detect when you make payments via UPI or banking apps (such as Google Pay, PhonePe, and Paytm).\n\n• What we read: Only the payment amount and merchant name from payment alerts.\n• Privacy guarantee: 100% processed on-device. Your notifications are NEVER sent to any remote server or shared with third parties.\n• Control: You can disable this anytime in Settings.\n\nTap "Enable" to grant access in Android Settings.',
            [
                { text: 'Not Now', style: 'cancel' },
                {
                    text: 'Enable Access',
                    onPress: async () => {
                        try {
                            // On Android, sendIntent opens the exact "Device & app notifications" screen directly
                            if (Platform.OS === 'android') {
                                await Linking.sendIntent('android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS');
                            } else {
                                await Linking.openSettings();
                            }
                        } catch (err) {
                            console.warn('Could not open listener settings, falling back to openSettings:', err);
                            await Linking.openSettings();
                        }
                    },
                },
            ]
        );
    };

    /**
     * Process an incoming notification title and body.
     * Prevents duplicate expenses if multiple apps (e.g. Bank SMS + GPay) alert for the same payment.
     */
    const processNotification = useCallback(
        async (
            title: string,
            body: string,
            packageName: string = ''
        ): Promise<{ success: boolean; parsed?: ParsedUpiNotification; duplicate?: boolean }> => {
            const parsed = parseUpiNotification(title, body, packageName);
            if (!parsed || !parsed.isValidDebit) {
                return { success: false };
            }

            // Check duplicate cache (same amount & merchant within 3 minutes)
            try {
                const now = Date.now();
                const rawCache = await AsyncStorage.getItem(RECENT_TRACKED_CACHE_KEY);
                const recentItems: RecentTrackedItem[] = rawCache ? JSON.parse(rawCache) : [];

                // Filter out entries older than 3 minutes (180,000 ms)
                const validRecent = recentItems.filter(item => now - item.timestamp < 180000);

                const isDuplicate = validRecent.some(
                    item =>
                        Math.abs(item.amount - parsed.amount) < 0.01 &&
                        item.merchant.toLowerCase() === parsed.merchant.toLowerCase()
                );

                if (isDuplicate) {
                    return { success: false, duplicate: true, parsed };
                }

                // Add to recent cache
                validRecent.push({
                    amount: parsed.amount,
                    merchant: parsed.merchant,
                    timestamp: now,
                });
                await AsyncStorage.setItem(RECENT_TRACKED_CACHE_KEY, JSON.stringify(validRecent));

                // Add expense to store using full ISO timestamp so day-1 budget comparisons work across timezones
                addExpense({
                    amount: parsed.amount,
                    description: parsed.merchant,
                    category: parsed.category,
                    date: new Date().toISOString(),
                    source: 'auto_upi',
                });
                posthog?.capture('auto_tracked_expense_recorded', {
                    category: parsed.category,
                });

                return { success: true, parsed };
            } catch (err) {
                console.error('Error processing auto-tracking notification:', err);
                return { success: false };
            }
        },
        [addExpense]
    );

    return {
        isAutoTrackingEnabled,
        setAutoTrackingEnabled,
        processNotification,
        isLoading,
    };
}
