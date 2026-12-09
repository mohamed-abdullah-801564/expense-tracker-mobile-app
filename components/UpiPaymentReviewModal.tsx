import React, { useState, useEffect, useCallback } from 'react';
import {
    View,
    Text,
    StyleSheet,
    Modal,
    TextInput,
    TouchableOpacity,
    ScrollView,
    KeyboardAvoidingView,
    Platform,
    DeviceEventEmitter,
    ActivityIndicator,
    Alert,
    NativeModules,
} from 'react-native';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Zap, X, Check, Tag, ChevronDown, ChevronUp, Sparkles } from 'lucide-react-native';
import { useExpenses } from '@/hooks/expense-store';
import { useTheme } from '@/hooks/theme-store';
import { useSubscription } from '@/hooks/subscription-store';
import { CATEGORIES, CATEGORY_COLORS } from '@/constants/categories';
import { ExpenseCategory } from '@/types/expense';
import { validateAmount } from '@/utils/expense-parser';
import { checkDailyScanLimit, incrementDailyScanCount, scanUpiReceiptWithGemini } from '@/utils/ocr-scanner';
import { detectCategoryFromText, parseSharedReceiptText } from '@/utils/upi-receipt-parser';

const UPI_QUICK_SAVE_TOKEN_KEY = 'upi_quick_save_token';

function generateQuickSaveToken(): string {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(16);
        globalThis.crypto.getRandomValues(bytes);
        return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}

function safeDecodeParam(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function sanitizeMerchant(value: string): string {
    return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 80) || 'UPI Payment';
}

export const UPI_REVIEW_EVENT = 'OPEN_UPI_PAYMENT_REVIEW';

export interface UpiReviewPayload {
    amount: number | string;
    merchant: string;
    category?: ExpenseCategory | string;
    date?: string;
}

/**
 * Triggers the UPI payment review popup from anywhere inside the app (e.g. Settings test buttons)
 */
export function triggerUpiReview(payload: UpiReviewPayload) {
    DeviceEventEmitter.emit(UPI_REVIEW_EVENT, payload);
}

export function UpiPaymentReviewModal() {
    const { addExpense } = useExpenses();
    const { colors, isDarkMode } = useTheme();
    const { canUseFeature, recordAiScan, openPaywall, isPro } = useSubscription();

    const [visible, setVisible] = useState<boolean>(false);
    const [amount, setAmount] = useState<string>('');
    const [merchant, setMerchant] = useState<string>('');
    const [note, setNote] = useState<string>('');
    const [selectedCategory, setSelectedCategory] = useState<ExpenseCategory>('Food');
    const [manualCategoryOverride, setManualCategoryOverride] = useState<boolean>(false);
    const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
    const [isScanningShare, setIsScanningShare] = useState<boolean>(false);
    const [scanModeBadge, setScanModeBadge] = useState<'ai' | 'offline' | 'offline_limit' | null>(null);
    const [aiFallbackReason, setAiFallbackReason] = useState<string | null>(null);

    const dismissUpiNotifications = useCallback(() => {
        if (Platform.OS !== 'web') {
            Notifications.dismissAllNotificationsAsync().catch(() => {});
        }
    }, []);

    const processSharedReceiptPayload = useCallback(async (payload: { type?: string; base64?: string; ocrText?: string; text?: string; caption?: string } | null) => {
        if (!payload || !payload.type) return;

        setVisible(true);
        setDropdownOpen(false);
        setManualCategoryOverride(false);
        setNote('');
        setScanModeBadge(null);
        setAiFallbackReason(null);

        if (payload.type === 'text') {
            const parsed = parseSharedReceiptText(payload.text || '');
            setAmount(parsed.amount !== null ? parsed.amount.toString() : '');
            setMerchant(parsed.merchant);
            setSelectedCategory(parsed.category);
            setScanModeBadge('offline');
            if (parsed.isIncomingCredit) {
                Alert.alert('Incoming Money Detected', 'This looks like money received rather than an expense. You can dismiss or save if needed.');
            }
            return;
        }

        if (payload.type === 'image') {
            setIsScanningShare(true);
            try {
                let aiAllowed = canUseFeature('ai_scan');
                if (aiAllowed && !isPro) {
                    const localLimit = await checkDailyScanLimit();
                    if (!localLimit.allowed) aiAllowed = false;
                }

                if (aiAllowed && payload.base64) {
                    try {
                        const aiResult = await scanUpiReceiptWithGemini(payload.base64);
                        if (aiResult.error === 'invalid_document') {
                            setIsScanningShare(false);
                            setVisible(false);
                            Alert.alert(
                                'Not a Payment Receipt',
                                'The shared image does not look like a PhonePe, GPay, or bank payment receipt.'
                            );
                            return;
                        }

                        await incrementDailyScanCount();
                        await recordAiScan();

                        const safeMerchant = sanitizeMerchant(aiResult.merchant || 'UPI Payment');
                        const aiCat = aiResult.category && CATEGORIES.includes(aiResult.category as ExpenseCategory)
                            ? (aiResult.category as ExpenseCategory)
                            : detectCategoryFromText(safeMerchant);

                        setAmount(aiResult.amount ? aiResult.amount.toString() : '');
                        setMerchant(safeMerchant);
                        setSelectedCategory(aiCat);
                        setScanModeBadge('ai');

                        if (aiResult.isIncomingCredit) {
                            Alert.alert('Incoming Money Detected', 'This looks like money received rather than an expense. You can dismiss or save if needed.');
                        }
                        return;
                    } catch (aiErr: any) {
                        console.warn('Gemini shared receipt scan failed, falling back to Offline OCR:', aiErr);
                        const msg = typeof aiErr?.message === 'string' ? aiErr.message : '';
                        if (msg.includes('401') || msg.includes('Unauthorized') || msg.includes('503')) {
                            setAiFallbackReason('AI auth unavailable');
                        }
                    }
                }

                // Fallback or Free-limit reached: Offline ML Kit OCR
                const combinedText = [payload.ocrText || '', payload.caption || ''].filter(Boolean).join('\n');
                console.log('[UPI Share] Raw OCR text:', combinedText);
                const offlineParsed = parseSharedReceiptText(combinedText);
                setAmount(offlineParsed.amount !== null ? offlineParsed.amount.toString() : '');
                setMerchant(offlineParsed.merchant);
                setSelectedCategory(offlineParsed.category);
                setScanModeBadge(aiAllowed ? 'offline' : 'offline_limit');

                if (offlineParsed.isIncomingCredit) {
                    Alert.alert('Incoming Money Detected', 'This looks like money received rather than an expense. You can dismiss or save if needed.');
                }
            } finally {
                setIsScanningShare(false);
            }
        }
    }, [canUseFeature, isPro, recordAiScan]);

    const parseAndOpenFromUrl = useCallback(async (url: string) => {
        if (!url) return;

        // 1. Quick Save from Notification Action button (e.g. [Food], [Shopping], [Cab])
        if (url.includes('upi-quick-save')) {
            try {
                const parsed = Linking.parse(url);
                const query = parsed.queryParams || {};
                const rawAmount = parseFloat(String(query.amount ?? '0'));
                const rawMerchant = sanitizeMerchant(safeDecodeParam(String(query.merchant ?? 'UPI Payment')));
                const rawCategoryStr = String(query.category ?? 'Other');
                const validCategory = (CATEGORIES.includes(rawCategoryStr as ExpenseCategory)
                    ? rawCategoryStr
                    : 'Other') as ExpenseCategory;

                if (!Number.isFinite(rawAmount) || !validateAmount(rawAmount).valid) {
                    return;
                }

                // Verify internal notification token stored in AsyncStorage; otherwise require user review
                let tokenValid = false;
                try {
                    const providedToken = String(query.token ?? '');
                    if (providedToken) {
                        const expectedToken = await AsyncStorage.getItem(UPI_QUICK_SAVE_TOKEN_KEY);
                        tokenValid = Boolean(expectedToken && providedToken === expectedToken);
                    }
                } catch {
                    tokenValid = false;
                }

                if (tokenValid) {
                    addExpense({
                        amount: rawAmount,
                        description: rawMerchant,
                        category: validCategory,
                        date: new Date().toISOString(),
                        source: 'auto_upi',
                    });
                    dismissUpiNotifications();
                } else {
                    // Untrusted external deep link: open review modal for explicit confirmation instead of silent save
                    setAmount(rawAmount.toString());
                    setMerchant(rawMerchant);
                    setSelectedCategory(validCategory);
                    setDropdownOpen(false);
                    setVisible(true);
                }
            } catch (err) {
                console.error('Error handling upi-quick-save:', err);
            }
            return;
        }

        // 2. Open Review Modal when user taps [Edit] or notification body
        if (url.includes('upi-detected')) {
            try {
                const parsed = Linking.parse(url);
                const query = parsed.queryParams || {};

                const rawAmountNum = parseFloat(String(query.amount ?? ''));
                const rawAmount = Number.isFinite(rawAmountNum) && validateAmount(rawAmountNum).valid
                    ? rawAmountNum.toString()
                    : '';
                const rawMerchant = sanitizeMerchant(safeDecodeParam(String(query.merchant ?? 'UPI Payment')));
                const rawCategory = String(query.category ?? 'Food');

                setAmount(rawAmount);
                setMerchant(rawMerchant);
                setNote('');
                setManualCategoryOverride(false);
                setScanModeBadge(null);
                const validCategory = (CATEGORIES.includes(rawCategory as any) ? rawCategory : detectCategoryFromText(rawMerchant)) as ExpenseCategory;
                setSelectedCategory(validCategory);
                setDropdownOpen(false);
                setVisible(true);
                dismissUpiNotifications();
            } catch (e) {
                console.error('Error parsing UPI deep link:', e);
            }
        }
    }, [addExpense, dismissUpiNotifications]);

    // 1. Ensure install-scoped quick-save token exists and listen for deep links & notification taps
    useEffect(() => {
        AsyncStorage.getItem(UPI_QUICK_SAVE_TOKEN_KEY)
            .then(existing => {
                if (!existing) {
                    return AsyncStorage.setItem(UPI_QUICK_SAVE_TOKEN_KEY, generateQuickSaveToken());
                }
            })
            .catch(console.error);

        const handleUrl = (event: { url: string }) => {
            parseAndOpenFromUrl(event.url);
        };

        // Check if app was cold-launched from tapping the notification
        Linking.getInitialURL().then(url => {
            if (url) parseAndOpenFromUrl(url);
        });

        // Listen for incoming deep links while app is running in background/foreground
        const subscription = Linking.addEventListener('url', handleUrl);

        // Also handle Expo Notification taps (e.g., Settings "Test Live UPI Notification & Review")
        let responseSub: Notifications.EventSubscription | null = null;
        if (Platform.OS !== 'web') {
            Notifications.getLastNotificationResponseAsync()
                .then(async response => {
                    const id = response?.notification?.request?.identifier;
                    const url = response?.notification?.request?.content?.data?.url;
                    if (id && typeof url === 'string' && url.includes('upi-')) {
                        const lastHandled = await AsyncStorage.getItem('last_handled_upi_notif_id');
                        if (lastHandled !== id) {
                            await AsyncStorage.setItem('last_handled_upi_notif_id', id);
                            parseAndOpenFromUrl(url);
                        }
                    }
                })
                .catch(() => {});

            responseSub = Notifications.addNotificationResponseReceivedListener(async response => {
                const id = response?.notification?.request?.identifier;
                const url = response?.notification?.request?.content?.data?.url;
                if (typeof url === 'string' && url.includes('upi-')) {
                    if (id) {
                        await AsyncStorage.setItem('last_handled_upi_notif_id', id).catch(() => {});
                    }
                    parseAndOpenFromUrl(url);
                }
            });
        }

        return () => {
            subscription.remove();
            responseSub?.remove();
        };
    }, [parseAndOpenFromUrl]);

    // 1b. Listen for Android Share Sheet receipts (PhonePe / GPay / Paytm -> Share Receipt)
    useEffect(() => {
        if (Platform.OS !== 'android') return;

        const shareModule = NativeModules?.ShareReceiptModule;
        if (shareModule && typeof shareModule.getInitialSharedReceipt === 'function') {
            shareModule.getInitialSharedReceipt()
                .then((payload: any) => {
                    if (payload) processSharedReceiptPayload(payload);
                })
                .catch((err: any) => console.warn('getInitialSharedReceipt failed:', err));
        }

        const shareSub = DeviceEventEmitter.addListener('ON_SHARED_RECEIPT', (payload: any) => {
            if (payload) processSharedReceiptPayload(payload);
        });

        return () => shareSub.remove();
    }, [processSharedReceiptPayload]);

    // 2. Listen for in-app events (e.g. from Settings test buttons)
    useEffect(() => {
        const sub = DeviceEventEmitter.addListener(UPI_REVIEW_EVENT, (payload: UpiReviewPayload) => {
            if (!payload) return;
            const amtStr = typeof payload.amount === 'number' ? payload.amount.toString() : (payload.amount || '');
            setAmount(amtStr);
            setMerchant(payload.merchant || 'UPI Payment');
            setNote('');
            setManualCategoryOverride(false);
            setScanModeBadge(null);
            const validCategory = (CATEGORIES.includes(payload.category as any) ? payload.category : detectCategoryFromText(payload.merchant || '')) as ExpenseCategory;
            setSelectedCategory(validCategory);
            setDropdownOpen(false);
            setVisible(true);
        });
        return () => sub.remove();
    }, []);

    const handleNoteChange = (text: string) => {
        setNote(text);
        if (!manualCategoryOverride && text.trim()) {
            const inferred = detectCategoryFromText(text);
            if (inferred !== 'Other') {
                setSelectedCategory(inferred);
            }
        }
    };

    const handleSave = () => {
        const numAmount = parseFloat(amount);
        if (!Number.isFinite(numAmount) || !validateAmount(numAmount).valid) {
            return;
        }

        const trimmedMerchant = sanitizeMerchant(merchant);
        const trimmedNote = note.trim();

        addExpense({
            amount: numAmount,
            description: trimmedMerchant,
            category: selectedCategory,
            date: new Date().toISOString(),
            ...(trimmedNote ? { note: trimmedNote } : {}),
            source: 'auto_upi',
        });

        setDropdownOpen(false);
        setNote('');
        setVisible(false);
        dismissUpiNotifications();
    };

    const handleDismiss = () => {
        setDropdownOpen(false);
        setNote('');
        setVisible(false);
        dismissUpiNotifications();
    };

    const styles = createStyles(colors, isDarkMode);

    return (
        <Modal
            visible={visible}
            animationType="slide"
            transparent={true}
            onRequestClose={handleDismiss}
        >
            <KeyboardAvoidingView
                style={styles.overlay}
                behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            >
                <View style={styles.sheetContainer}>
                    {/* Header */}
                    <View style={styles.header}>
                        <View style={styles.headerTitleRow}>
                            <View style={styles.iconCircle}>
                                <Zap size={18} color="#F59E0B" />
                            </View>
                            <View>
                                <Text style={styles.headerTitle}>Shared Payment Receipt</Text>
                                <Text style={styles.headerSubtitle}>Review amount, category & add a note</Text>
                            </View>
                        </View>
                        <TouchableOpacity onPress={handleDismiss} style={styles.closeButton}>
                            <X size={20} color={colors.textSecondary} />
                        </TouchableOpacity>
                    </View>

                    {scanModeBadge && !isScanningShare && (
                        <View style={styles.scanBadgeRow}>
                            <View style={[styles.scanBadge, { backgroundColor: scanModeBadge === 'ai' ? colors.primary + '15' : '#F59E0B18' }]}>
                                <Sparkles size={12} color={scanModeBadge === 'ai' ? colors.primary : '#D97706'} />
                                <Text style={[styles.scanBadgeText, { color: scanModeBadge === 'ai' ? colors.primary : '#D97706' }]}>
                                    {scanModeBadge === 'ai'
                                        ? 'Extracted with Gemini AI'
                                        : scanModeBadge === 'offline_limit'
                                            ? 'Offline OCR (3 free AI scans used today)'
                                            : aiFallbackReason
                                                ? `Offline OCR (${aiFallbackReason})`
                                                : 'Extracted with Offline OCR'}
                                </Text>
                            </View>
                            {scanModeBadge === 'offline_limit' && (
                                <TouchableOpacity
                                    onPress={() => {
                                        setVisible(false);
                                        openPaywall('ocr_limit');
                                    }}
                                >
                                    <Text style={[styles.upgradeLink, { color: colors.primary }]}>Upgrade</Text>
                                </TouchableOpacity>
                            )}
                        </View>
                    )}

                    {isScanningShare ? (
                        <View style={styles.scanningBox}>
                            <ActivityIndicator size="large" color={colors.primary} />
                            <Text style={[styles.scanningLabel, { color: colors.textSecondary }]}>
                                Reading receipt amount & merchant...
                            </Text>
                        </View>
                    ) : (
                        <>
                    {/* Amount Input */}
                    <View style={styles.fieldSection}>
                        <Text style={styles.fieldLabel}>Amount</Text>
                        <View style={styles.amountInputRow}>
                            <Text style={styles.currencyPrefix}>{colors.currencySymbol}</Text>
                            <TextInput
                                style={styles.amountInput}
                                value={amount}
                                onChangeText={setAmount}
                                keyboardType="numeric"
                                placeholder="0"
                                placeholderTextColor={colors.textSecondary}
                                selectionColor={colors.primary}
                            />
                        </View>
                    </View>

                    {/* Paid To / Description Input (User can type & edit) */}
                    <View style={styles.fieldSection}>
                        <Text style={styles.fieldLabel}>Paid To (Tap to edit)</Text>
                        <View style={styles.inputWrapper}>
                            <TextInput
                                style={styles.textInput}
                                value={merchant}
                                onChangeText={setMerchant}
                                placeholder="Merchant or Friend name"
                                placeholderTextColor={colors.textSecondary}
                                selectionColor={colors.primary}
                            />
                        </View>
                    </View>

                    {/* Optional Note / Category Hint */}
                    <View style={styles.fieldSection}>
                        <Text style={styles.fieldLabel}>Add Note / Message (Optional)</Text>
                        <View style={styles.inputWrapper}>
                            <TextInput
                                style={styles.textInput}
                                value={note}
                                onChangeText={handleNoteChange}
                                placeholder="e.g., transport, tea with friends, groceries"
                                placeholderTextColor={colors.textSecondary}
                                selectionColor={colors.primary}
                            />
                        </View>
                    </View>

                    {/* Category Dropdown Selector */}
                    <View style={styles.fieldSection}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                            <Tag size={13} color={colors.textSecondary} />
                            <Text style={styles.fieldLabelInline}>Category</Text>
                        </View>

                        <TouchableOpacity
                            style={styles.dropdownTrigger}
                            onPress={() => setDropdownOpen(prev => !prev)}
                            activeOpacity={0.75}
                        >
                            <View style={styles.dropdownSelectedLeft}>
                                <View
                                    style={[
                                        styles.categoryDot,
                                        { backgroundColor: CATEGORY_COLORS[selectedCategory] || colors.primary },
                                    ]}
                                />
                                <Text style={styles.dropdownSelectedText}>{selectedCategory}</Text>
                            </View>
                            {dropdownOpen ? (
                                <ChevronUp size={18} color={colors.textSecondary} />
                            ) : (
                                <ChevronDown size={18} color={colors.textSecondary} />
                            )}
                        </TouchableOpacity>

                        {dropdownOpen && (
                            <ScrollView
                                style={styles.dropdownMenu}
                                nestedScrollEnabled={true}
                                showsVerticalScrollIndicator={true}
                            >
                                {CATEGORIES.map((cat) => {
                                    const isSelected = selectedCategory === cat;
                                    const catColor = CATEGORY_COLORS[cat] || colors.primary;
                                    return (
                                        <TouchableOpacity
                                            key={cat}
                                            onPress={() => {
                                                setSelectedCategory(cat as ExpenseCategory);
                                                setManualCategoryOverride(true);
                                                setDropdownOpen(false);
                                            }}
                                            style={[
                                                styles.dropdownOption,
                                                isSelected && { backgroundColor: catColor + '15' },
                                            ]}
                                            activeOpacity={0.7}
                                        >
                                            <View style={styles.dropdownSelectedLeft}>
                                                <View style={[styles.categoryDot, { backgroundColor: catColor }]} />
                                                <Text
                                                    style={[
                                                        styles.dropdownOptionText,
                                                        isSelected && { color: catColor, fontWeight: '700' },
                                                    ]}
                                                >
                                                    {cat}
                                                </Text>
                                            </View>
                                            {isSelected && <Check size={16} color={catColor} />}
                                        </TouchableOpacity>
                                    );
                                })}
                            </ScrollView>
                        )}
                    </View>

                    {/* Action Buttons */}
                    <View style={styles.buttonRow}>
                        <TouchableOpacity
                            style={styles.dismissButton}
                            onPress={handleDismiss}
                            activeOpacity={0.7}
                        >
                            <Text style={styles.dismissButtonText}>Dismiss</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={[
                                styles.saveButton,
                                {
                                    backgroundColor:
                                        !amount.trim() || parseFloat(amount) <= 0
                                            ? colors.border
                                            : colors.primary,
                                },
                            ]}
                            onPress={handleSave}
                            disabled={!amount.trim() || parseFloat(amount) <= 0}
                            activeOpacity={0.88}
                        >
                            <Check size={18} color="#FFFFFF" />
                            <Text style={styles.saveButtonText}>Save Expense</Text>
                        </TouchableOpacity>
                    </View>
                        </>
                    )}
                </View>
            </KeyboardAvoidingView>
        </Modal>
    );
}

const createStyles = (colors: any, isDarkMode: boolean) =>
    StyleSheet.create({
        overlay: {
            flex: 1,
            backgroundColor: 'rgba(0,0,0,0.5)',
            justifyContent: 'flex-end',
        },
        sheetContainer: {
            backgroundColor: colors.surface,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            paddingHorizontal: 20,
            paddingTop: 20,
            paddingBottom: Platform.OS === 'ios' ? 36 : 24,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: -4 },
            shadowOpacity: 0.15,
            shadowRadius: 12,
            elevation: 20,
        },
        header: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 20,
        },
        headerTitleRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
        },
        iconCircle: {
            width: 36,
            height: 36,
            borderRadius: 18,
            backgroundColor: '#FEF3C7',
            justifyContent: 'center',
            alignItems: 'center',
        },
        headerTitle: {
            fontSize: 17,
            fontWeight: '700',
            color: colors.text,
        },
        headerSubtitle: {
            fontSize: 12,
            color: colors.textSecondary,
            marginTop: 2,
        },
        closeButton: {
            padding: 6,
        },
        scanBadgeRow: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 12,
        },
        scanBadge: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 10,
        },
        scanBadgeText: {
            fontSize: 11,
            fontWeight: '600',
        },
        upgradeLink: {
            fontSize: 12,
            fontWeight: '700',
        },
        scanningBox: {
            paddingVertical: 40,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
        },
        scanningLabel: {
            fontSize: 14,
            fontWeight: '500',
        },
        fieldSection: {
            marginBottom: 16,
        },
        fieldLabel: {
            fontSize: 12,
            fontWeight: '600',
            color: colors.textSecondary,
            marginBottom: 6,
            textTransform: 'uppercase',
            letterSpacing: 0.5,
        },
        fieldLabelInline: {
            fontSize: 12,
            fontWeight: '600',
            color: colors.textSecondary,
            textTransform: 'uppercase',
            letterSpacing: 0.5,
        },
        amountInputRow: {
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: colors.background,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: colors.border,
            paddingHorizontal: 16,
            paddingVertical: 10,
        },
        currencyPrefix: {
            fontSize: 24,
            fontWeight: '700',
            color: colors.primary,
            marginRight: 6,
        },
        amountInput: {
            flex: 1,
            fontSize: 24,
            fontWeight: '700',
            color: colors.text,
            padding: 0,
        },
        inputWrapper: {
            backgroundColor: colors.background,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: colors.border,
            paddingHorizontal: 16,
            paddingVertical: 12,
        },
        textInput: {
            fontSize: 15,
            fontWeight: '600',
            color: colors.text,
            padding: 0,
        },
        categoryDot: {
            width: 10,
            height: 10,
            borderRadius: 5,
        },
        dropdownTrigger: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            backgroundColor: colors.background,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: colors.border,
            paddingHorizontal: 16,
            paddingVertical: 12,
        },
        dropdownSelectedLeft: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
        },
        dropdownSelectedText: {
            fontSize: 15,
            fontWeight: '600',
            color: colors.text,
        },
        dropdownMenu: {
            marginTop: 6,
            maxHeight: 200,
            backgroundColor: colors.background,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: colors.border,
            overflow: 'hidden',
        },
        dropdownOption: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: 16,
            paddingVertical: 11,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: colors.border,
        },
        dropdownOptionText: {
            fontSize: 14,
            fontWeight: '500',
            color: colors.text,
        },
        buttonRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            marginTop: 8,
        },
        dismissButton: {
            flex: 1,
            paddingVertical: 14,
            borderRadius: 14,
            backgroundColor: colors.background,
            borderWidth: 1,
            borderColor: colors.border,
            alignItems: 'center',
            justifyContent: 'center',
        },
        dismissButtonText: {
            fontSize: 15,
            fontWeight: '600',
            color: colors.textSecondary,
        },
        saveButton: {
            flex: 2,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            paddingVertical: 14,
            borderRadius: 14,
        },
        saveButtonText: {
            fontSize: 15,
            fontWeight: '700',
            color: '#FFFFFF',
        },
    });
