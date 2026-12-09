import React, { useState } from 'react';
import {
    View,
    Text,
    TextInput,
    TouchableOpacity,
    StyleSheet,
    Modal,
    ScrollView,
} from 'react-native';
import { Search, Filter, X, Calendar } from 'lucide-react-native';
import { ExpenseCategory } from '@/types/expense';
import { SearchFilters, safeParseDate } from '@/utils/search-filter';
import { useTheme } from '@/hooks/theme-store';

interface SearchBarProps {
    filters: SearchFilters;
    onFiltersChange: (filters: SearchFilters) => void;
    placeholder?: string;
}

const categories: (ExpenseCategory | 'All')[] = [
    'All', 'Food', 'Transport', 'Utilities', 'Entertainment', 'Shopping', 'Health', 'Snacks', 'Drinks', 'Remittance', 'Other'
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDateDDMMYYYY(date: Date): string {
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yyyy = date.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
}

export default function SearchBar({ filters, onFiltersChange, placeholder = 'Search expenses...' }: SearchBarProps) {
    const { colors } = useTheme();
    const [showFilters, setShowFilters] = useState<boolean>(false);
    const [tempFilters, setTempFilters] = useState<SearchFilters>(filters);
    const [datePickerTarget, setDatePickerTarget] = useState<'from' | 'to' | null>(null);
    const [pickerDay, setPickerDay] = useState<number>(new Date().getDate());
    const [pickerMonth, setPickerMonth] = useState<number>(new Date().getMonth());
    const [pickerYear, setPickerYear] = useState<number>(new Date().getFullYear());

    const openDatePicker = (target: 'from' | 'to') => {
        const raw = target === 'from' ? tempFilters.dateFrom : tempFilters.dateTo;
        const parsed = safeParseDate(raw) || new Date();
        setPickerDay(parsed.getDate());
        setPickerMonth(parsed.getMonth());
        setPickerYear(parsed.getFullYear());
        setDatePickerTarget(target);
    };

    const confirmDatePicker = () => {
        if (!datePickerTarget) return;
        const maxDays = new Date(pickerYear, pickerMonth + 1, 0).getDate();
        const clampedDay = Math.min(pickerDay, maxDays);
        const formatted = formatDateDDMMYYYY(new Date(pickerYear, pickerMonth, clampedDay));
        if (datePickerTarget === 'from') {
            setTempFilters({ ...tempFilters, dateFrom: formatted });
        } else {
            setTempFilters({ ...tempFilters, dateTo: formatted });
        }
        setDatePickerTarget(null);
    };

    const applyQuickDatePreset = (preset: 'today' | 'last7' | 'thisMonth' | 'lastMonth') => {
        const now = new Date();
        let from: Date;
        let to: Date = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        if (preset === 'today') {
            from = to;
        } else if (preset === 'last7') {
            from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
        } else if (preset === 'thisMonth') {
            from = new Date(now.getFullYear(), now.getMonth(), 1);
        } else {
            from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            to = new Date(now.getFullYear(), now.getMonth(), 0);
        }

        setTempFilters({
            ...tempFilters,
            dateFrom: formatDateDDMMYYYY(from),
            dateTo: formatDateDDMMYYYY(to),
        });
    };

    const styles = createStyles(colors);

    const handleSearchChange = (text: string) => {
        onFiltersChange({ ...filters, searchText: text });
    };

    const handleApplyFilters = () => {
        onFiltersChange(tempFilters);
        setShowFilters(false);
    };

    const handleResetFilters = () => {
        const resetFilters: SearchFilters = {
            searchText: '',
            category: 'All',
            dateFrom: undefined,
            dateTo: undefined,
            amountMin: undefined,
            amountMax: undefined,
        };
        setTempFilters(resetFilters);
        onFiltersChange(resetFilters);
        setShowFilters(false);
    };

    const hasActiveFilters = filters.category !== 'All' ||
        filters.dateFrom || filters.dateTo ||
        filters.amountMin !== undefined || filters.amountMax !== undefined;

    return (
        <View style={styles.container}>
            <View style={styles.searchContainer}>
                <View style={styles.searchInputContainer}>
                    <Search size={20} color={colors.textSecondary} />
                    <TextInput
                        style={styles.searchInput}
                        placeholder={placeholder}
                        placeholderTextColor={colors.textSecondary}
                        value={filters.searchText}
                        onChangeText={handleSearchChange}
                    />
                </View>
                <TouchableOpacity
                    style={[styles.filterButton, hasActiveFilters && styles.filterButtonActive]}
                    onPress={() => {
                        setTempFilters(filters);
                        setShowFilters(true);
                    }}
                >
                    <Filter size={20} color={hasActiveFilters ? colors.surface : colors.textSecondary} />
                </TouchableOpacity>
            </View>

            <Modal
                visible={showFilters}
                animationType="slide"
                presentationStyle="pageSheet"
                onRequestClose={() => setShowFilters(false)}
            >
                <View style={styles.modalContainer}>
                    <View style={styles.modalHeader}>
                        <Text style={styles.modalTitle}>Filter Expenses</Text>
                        <TouchableOpacity onPress={() => setShowFilters(false)}>
                            <X size={24} color={colors.text} />
                        </TouchableOpacity>
                    </View>

                    <ScrollView style={styles.modalContent}>
                        <View style={styles.filterSection}>
                            <Text style={styles.filterLabel}>Category</Text>
                            <View style={styles.categoryGrid}>
                                {categories.map((category) => (
                                    <TouchableOpacity
                                        key={category}
                                        style={[
                                            styles.categoryButton,
                                            tempFilters.category === category && styles.categoryButtonActive
                                        ]}
                                        onPress={() => setTempFilters({ ...tempFilters, category })}
                                    >
                                        <Text style={[
                                            styles.categoryButtonText,
                                            tempFilters.category === category && styles.categoryButtonTextActive
                                        ]}>
                                            {category}
                                        </Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                        </View>

                        <View style={styles.filterSection}>
                            <Text style={styles.filterLabel}>Date Range</Text>
                            <View style={styles.quickDateRow}>
                                {[
                                    { key: 'today', label: 'Today' },
                                    { key: 'last7', label: 'Last 7 Days' },
                                    { key: 'thisMonth', label: 'This Month' },
                                    { key: 'lastMonth', label: 'Last Month' },
                                ].map((preset) => (
                                    <TouchableOpacity
                                        key={preset.key}
                                        style={styles.quickDateChip}
                                        onPress={() => applyQuickDatePreset(preset.key as 'today' | 'last7' | 'thisMonth' | 'lastMonth')}
                                    >
                                        <Text style={styles.quickDateChipText}>{preset.label}</Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                            <View style={styles.dateRow}>
                                <View style={styles.dateInputContainer}>
                                    <TouchableOpacity
                                        onPress={() => openDatePicker('from')}
                                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                    >
                                        <Calendar size={16} color={colors.primary} />
                                    </TouchableOpacity>
                                    <TextInput
                                        style={styles.dateInput}
                                        placeholder="From DD/MM/YYYY"
                                        placeholderTextColor={colors.textSecondary}
                                        value={tempFilters.dateFrom || ''}
                                        onChangeText={(text) => setTempFilters({ ...tempFilters, dateFrom: text || undefined })}
                                    />
                                </View>
                                <View style={styles.dateInputContainer}>
                                    <TouchableOpacity
                                        onPress={() => openDatePicker('to')}
                                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                    >
                                        <Calendar size={16} color={colors.primary} />
                                    </TouchableOpacity>
                                    <TextInput
                                        style={styles.dateInput}
                                        placeholder="To DD/MM/YYYY"
                                        placeholderTextColor={colors.textSecondary}
                                        value={tempFilters.dateTo || ''}
                                        onChangeText={(text) => setTempFilters({ ...tempFilters, dateTo: text || undefined })}
                                    />
                                </View>
                            </View>
                        </View>

                        <View style={styles.filterSection}>
                            <Text style={styles.filterLabel}>Amount Range</Text>
                            <View style={styles.amountRow}>
                                <TextInput
                                    style={styles.amountInput}
                                    placeholder="Min amount"
                                    placeholderTextColor={colors.textSecondary}
                                    keyboardType="numeric"
                                    value={tempFilters.amountMin?.toString() || ''}
                                    onChangeText={(text) => setTempFilters({
                                        ...tempFilters,
                                        amountMin: text ? parseFloat(text) : undefined
                                    })}
                                />
                                <Text style={styles.amountSeparator}>to</Text>
                                <TextInput
                                    style={styles.amountInput}
                                    placeholder="Max amount"
                                    placeholderTextColor={colors.textSecondary}
                                    keyboardType="numeric"
                                    value={tempFilters.amountMax?.toString() || ''}
                                    onChangeText={(text) => setTempFilters({
                                        ...tempFilters,
                                        amountMax: text ? parseFloat(text) : undefined
                                    })}
                                />
                            </View>
                        </View>
                    </ScrollView>

                    <View style={styles.modalFooter}>
                        <TouchableOpacity style={styles.resetButton} onPress={handleResetFilters}>
                            <Text style={styles.resetButtonText}>Reset</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.applyButton} onPress={handleApplyFilters}>
                            <Text style={styles.applyButtonText}>Apply Filters</Text>
                        </TouchableOpacity>
                    </View>
                </View>

                <Modal
                    visible={datePickerTarget !== null}
                    transparent
                    animationType="fade"
                    onRequestClose={() => setDatePickerTarget(null)}
                >
                    <View style={styles.pickerOverlay}>
                        <View style={styles.pickerCard}>
                            <View style={styles.pickerHeader}>
                                <Text style={styles.pickerTitle}>
                                    Select {datePickerTarget === 'from' ? 'From' : 'To'} Date
                                </Text>
                                <TouchableOpacity onPress={() => setDatePickerTarget(null)}>
                                    <X size={20} color={colors.textSecondary} />
                                </TouchableOpacity>
                            </View>
                            <View style={styles.pickerColumns}>
                                <ScrollView style={styles.pickerColumn} showsVerticalScrollIndicator={false}>
                                    {Array.from({ length: new Date(pickerYear, pickerMonth + 1, 0).getDate() }, (_, idx) => idx + 1).map((d) => (
                                        <TouchableOpacity
                                            key={d}
                                            style={[styles.pickerItem, pickerDay === d && styles.pickerItemActive]}
                                            onPress={() => setPickerDay(d)}
                                        >
                                            <Text style={[styles.pickerItemText, pickerDay === d && styles.pickerItemTextActive]}>
                                                {String(d).padStart(2, '0')}
                                            </Text>
                                        </TouchableOpacity>
                                    ))}
                                </ScrollView>
                                <ScrollView style={styles.pickerColumn} showsVerticalScrollIndicator={false}>
                                    {MONTHS.map((m, idx) => (
                                        <TouchableOpacity
                                            key={m}
                                            style={[styles.pickerItem, pickerMonth === idx && styles.pickerItemActive]}
                                            onPress={() => setPickerMonth(idx)}
                                        >
                                            <Text style={[styles.pickerItemText, pickerMonth === idx && styles.pickerItemTextActive]}>
                                                {m}
                                            </Text>
                                        </TouchableOpacity>
                                    ))}
                                </ScrollView>
                                <ScrollView style={styles.pickerColumn} showsVerticalScrollIndicator={false}>
                                    {Array.from({ length: 7 }, (_, idx) => new Date().getFullYear() - 4 + idx).map((y) => (
                                        <TouchableOpacity
                                            key={y}
                                            style={[styles.pickerItem, pickerYear === y && styles.pickerItemActive]}
                                            onPress={() => setPickerYear(y)}
                                        >
                                            <Text style={[styles.pickerItemText, pickerYear === y && styles.pickerItemTextActive]}>
                                                {y}
                                            </Text>
                                        </TouchableOpacity>
                                    ))}
                                </ScrollView>
                            </View>
                            <TouchableOpacity style={styles.pickerConfirmButton} onPress={confirmDatePicker}>
                                <Text style={styles.pickerConfirmText}>Set Date</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </Modal>
            </Modal>
        </View>
    );
}

const createStyles = (colors: any) => StyleSheet.create({
    container: {
        paddingHorizontal: 20,
        paddingVertical: 12,
        backgroundColor: colors.surface,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
    },
    searchContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    searchInputContainer: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: colors.background,
        borderRadius: 12,
        paddingHorizontal: 16,
        height: 50,
        gap: 8,
    },
    searchInput: {
        flex: 1,
        fontSize: 16,
        color: colors.text,
        paddingVertical: 0,
    },
    filterButton: {
        padding: 12,
        borderRadius: 12,
        backgroundColor: colors.background,
    },
    filterButtonActive: {
        backgroundColor: colors.primary,
    },
    modalContainer: {
        flex: 1,
        backgroundColor: colors.background,
    },
    modalHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingHorizontal: 20,
        paddingVertical: 16,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        backgroundColor: colors.surface,
    },
    modalTitle: {
        fontSize: 20,
        fontWeight: '700',
        color: colors.text,
    },
    modalContent: {
        flex: 1,
        padding: 20,
    },
    filterSection: {
        marginBottom: 24,
    },
    filterLabel: {
        fontSize: 16,
        fontWeight: '600',
        color: colors.text,
        marginBottom: 12,
    },
    categoryGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
    },
    categoryButton: {
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderRadius: 20,
        backgroundColor: colors.surface,
        borderWidth: 1,
        borderColor: colors.border,
    },
    categoryButtonActive: {
        backgroundColor: colors.primary,
        borderColor: colors.primary,
    },
    categoryButtonText: {
        fontSize: 14,
        fontWeight: '500',
        color: colors.text,
    },
    categoryButtonTextActive: {
        color: colors.surface,
    },
    dateRow: {
        flexDirection: 'row',
        gap: 12,
    },
    quickDateRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
        marginBottom: 12,
    },
    quickDateChip: {
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 16,
        backgroundColor: colors.surface,
        borderWidth: 1,
        borderColor: colors.border,
    },
    quickDateChipText: {
        fontSize: 13,
        fontWeight: '500',
        color: colors.primary,
    },
    pickerOverlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.5)',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 20,
    },
    pickerCard: {
        width: '100%',
        maxWidth: 340,
        backgroundColor: colors.surface,
        borderRadius: 16,
        padding: 18,
    },
    pickerHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 14,
    },
    pickerTitle: {
        fontSize: 16,
        fontWeight: '700',
        color: colors.text,
    },
    pickerColumns: {
        flexDirection: 'row',
        gap: 10,
        height: 200,
    },
    pickerColumn: {
        flex: 1,
        backgroundColor: colors.background,
        borderRadius: 12,
        paddingVertical: 6,
    },
    pickerItem: {
        paddingVertical: 9,
        alignItems: 'center',
        borderRadius: 8,
        marginHorizontal: 6,
    },
    pickerItemActive: {
        backgroundColor: colors.primary,
    },
    pickerItemText: {
        fontSize: 14,
        fontWeight: '600',
        color: colors.text,
    },
    pickerItemTextActive: {
        color: colors.surface,
    },
    pickerConfirmButton: {
        marginTop: 16,
        backgroundColor: colors.primary,
        borderRadius: 12,
        paddingVertical: 12,
        alignItems: 'center',
    },
    pickerConfirmText: {
        fontSize: 15,
        fontWeight: '700',
        color: colors.surface,
    },
    dateInputContainer: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: colors.surface,
        borderRadius: 12,
        paddingHorizontal: 16,
        height: 45,
        gap: 8,
        borderWidth: 1,
        borderColor: colors.border,
    },
    dateInput: {
        flex: 1,
        fontSize: 14,
        color: colors.text,
        paddingVertical: 8,
    },
    amountRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    amountInput: {
        flex: 1,
        backgroundColor: colors.surface,
        borderRadius: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
        fontSize: 14,
        color: colors.text,
        borderWidth: 1,
        borderColor: colors.border,
    },
    amountSeparator: {
        fontSize: 14,
        color: colors.textSecondary,
        fontWeight: '500',
    },
    modalFooter: {
        flexDirection: 'row',
        paddingHorizontal: 20,
        paddingVertical: 16,
        gap: 12,
        borderTopWidth: 1,
        borderTopColor: colors.border,
        backgroundColor: colors.surface,
    },
    resetButton: {
        flex: 1,
        paddingVertical: 12,
        borderRadius: 12,
        backgroundColor: colors.background,
        alignItems: 'center',
    },
    resetButtonText: {
        fontSize: 16,
        fontWeight: '600',
        color: colors.textSecondary,
    },
    applyButton: {
        flex: 1,
        paddingVertical: 12,
        borderRadius: 12,
        backgroundColor: colors.primary,
        alignItems: 'center',
    },
    applyButtonText: {
        fontSize: 16,
        fontWeight: '600',
        color: colors.surface,
    },
});