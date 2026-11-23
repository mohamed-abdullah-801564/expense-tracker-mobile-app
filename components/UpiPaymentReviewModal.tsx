import React, { useState, useEffect } from 'react';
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
} from 'react-native';
import * as Linking from 'expo-linking';
import { Zap, X, Check, Tag, DollarSign } from 'lucide-react-native';
import { useExpenses } from '@/hooks/expense-store';
import { useTheme } from '@/hooks/theme-store';
import { CATEGORIES, CATEGORY_COLORS } from '@/constants/categories';
import { ExpenseCategory } from '@/types/expense';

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

    const [visible, setVisible] = useState<boolean>(false);
    const [amount, setAmount] = useState<string>('');
    const [merchant, setMerchant] = useState<string>('');
    const [selectedCategory, setSelectedCategory] = useState<ExpenseCategory>('Food');

    // 1. Listen for deep links from Android heads-up notification tap
    useEffect(() => {
        const handleUrl = (event: { url: string }) => {
            parseAndOpenFromUrl(event.url);
        };

        // Check if app was cold-launched from tapping the notification
        Linking.getInitialURL().then(url => {
            if (url) parseAndOpenFromUrl(url);
        });

        // Listen for incoming deep links while app is running in background/foreground
        const subscription = Linking.addEventListener('url', handleUrl);
        return () => subscription.remove();
    }, []);

    // 2. Listen for in-app events (e.g. from Settings test buttons)
    useEffect(() => {
        const sub = DeviceEventEmitter.addListener(UPI_REVIEW_EVENT, (payload: UpiReviewPayload) => {
            if (!payload) return;
            const amtStr = typeof payload.amount === 'number' ? payload.amount.toString() : (payload.amount || '');
            setAmount(amtStr);
            setMerchant(payload.merchant || 'UPI Payment');
            const validCategory = (CATEGORIES.includes(payload.category as any) ? payload.category : 'Food') as ExpenseCategory;
            setSelectedCategory(validCategory);
            setVisible(true);
        });
        return () => sub.remove();
    }, []);

    const parseAndOpenFromUrl = (url: string) => {
        if (!url) return;

        // 1. Quick Save directly from Notification Action button (e.g. [Food], [Shopping], [Cab])
        if (url.includes('upi-quick-save')) {
            try {
                const parsed = Linking.parse(url);
                const query = parsed.queryParams || {};
                const rawAmount = parseFloat((query.amount as string) || '0');
                const rawMerchant = decodeURIComponent((query.merchant as string) || 'UPI Payment');
                const rawCategory = ((query.category as string) || 'Other') as ExpenseCategory;

                if (rawAmount > 0) {
                    const today = new Date().toISOString().split('T')[0];
                    addExpense({
                        amount: rawAmount,
                        description: rawMerchant,
                        category: rawCategory,
                        date: today,
                        source: 'auto_upi',
                    });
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

                const rawAmount = (query.amount as string) || '';
                const rawMerchant = (query.merchant as string) || 'UPI Payment';
                const rawCategory = (query.category as string) || 'Food';

                setAmount(rawAmount);
                setMerchant(decodeURIComponent(rawMerchant));
                const validCategory = (CATEGORIES.includes(rawCategory as any) ? rawCategory : 'Food') as ExpenseCategory;
                setSelectedCategory(validCategory);
                setVisible(true);
            } catch (e) {
                console.error('Error parsing UPI deep link:', e);
            }
        }
    };

    const handleSave = () => {
        const numAmount = parseFloat(amount);
        if (isNaN(numAmount) || numAmount <= 0) {
            return;
        }

        const trimmedMerchant = merchant.trim() || 'UPI Payment';
        const today = new Date().toISOString().split('T')[0];

        addExpense({
            amount: numAmount,
            description: trimmedMerchant,
            category: selectedCategory,
            date: today,
            source: 'auto_upi',
        });

        setVisible(false);
    };

    const handleDismiss = () => {
        setVisible(false);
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
                                <Text style={styles.headerTitle}>Payment Detected</Text>
                                <Text style={styles.headerSubtitle}>Auto-captured from UPI • Review & Save</Text>
                            </View>
                        </View>
                        <TouchableOpacity onPress={handleDismiss} style={styles.closeButton}>
                            <X size={20} color={colors.textSecondary} />
                        </TouchableOpacity>
                    </View>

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

                    {/* Category Selector */}
                    <View style={styles.fieldSection}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                            <Tag size={13} color={colors.textSecondary} />
                            <Text style={styles.fieldLabelInline}>Category</Text>
                        </View>
                        <ScrollView
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            contentContainerStyle={styles.categoryScroll}
                        >
                            {CATEGORIES.map((cat) => {
                                const isSelected = selectedCategory === cat;
                                const catColor = CATEGORY_COLORS[cat] || colors.primary;
                                return (
                                    <TouchableOpacity
                                        key={cat}
                                        onPress={() => setSelectedCategory(cat as ExpenseCategory)}
                                        style={[
                                            styles.categoryChip,
                                            isSelected && {
                                                backgroundColor: catColor + '20',
                                                borderColor: catColor,
                                                borderWidth: 1.5,
                                            },
                                        ]}
                                        activeOpacity={0.7}
                                    >
                                        <View
                                            style={[
                                                styles.categoryDot,
                                                { backgroundColor: catColor },
                                            ]}
                                        />
                                        <Text
                                            style={[
                                                styles.categoryChipText,
                                                isSelected && { color: catColor, fontWeight: '700' },
                                            ]}
                                        >
                                            {cat}
                                        </Text>
                                    </TouchableOpacity>
                                );
                            })}
                        </ScrollView>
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
        categoryScroll: {
            gap: 8,
            paddingVertical: 4,
        },
        categoryChip: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 12,
            backgroundColor: colors.background,
            borderWidth: 1,
            borderColor: colors.border,
        },
        categoryDot: {
            width: 8,
            height: 8,
            borderRadius: 4,
        },
        categoryChipText: {
            fontSize: 13,
            color: colors.text,
            fontWeight: '500',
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
