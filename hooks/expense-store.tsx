import createContextHook from '@nkzw/create-context-hook';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { Expense, ExpenseCategory, CategoryStats, Budget, BudgetTransaction, DashboardMode } from '@/types/expense';
import { CATEGORIES } from '@/constants/categories';
import { useTheme } from '@/hooks/theme-store';

const STORAGE_KEY = 'expenses';
const PENDING_UPI_STORAGE_KEY = 'pending_upi_expenses';
const BUDGET_STORAGE_KEY = 'budget';
const BUDGET_HISTORY_STORAGE_KEY = 'budget_history';
const BACKUP_STORAGE_KEY = 'expense_backup';
const EXPENSES_COUNT_KEY = 'total_expenses_added';
const STORAGE_VERSION_KEY = 'storage_version';
const DASHBOARD_MODE_STORAGE_KEY = 'dashboard_mode';
const CURRENT_STORAGE_VERSION = '1.0';

// Enhanced storage utilities with error handling and backup
const StorageUtils = {
    async safeGet(key: string, defaultValue: any = null) {
        try {
            const stored = await AsyncStorage.getItem(key);
            if (stored === null) return defaultValue;
            return JSON.parse(stored);
        } catch (error) {
            console.error(`Error loading ${key}:`, error);
            // Try to recover from backup if main storage fails
            if (key !== BACKUP_STORAGE_KEY) {
                try {
                    const backup = await AsyncStorage.getItem(BACKUP_STORAGE_KEY);
                    if (backup) {
                        const backupData = JSON.parse(backup);
                        if (backupData[key]) {
                            console.log(`Recovered ${key} from backup`);
                            return backupData[key];
                        }
                    }
                } catch (backupError) {
                    console.error(`Backup recovery failed for ${key}:`, backupError);
                }
            }
            return defaultValue;
        }
    },

    async safeSet(key: string, value: any) {
        try {
            await AsyncStorage.setItem(key, JSON.stringify(value));
            // Create backup of critical data
            if ([STORAGE_KEY, BUDGET_STORAGE_KEY, BUDGET_HISTORY_STORAGE_KEY].includes(key)) {
                await this.createBackup();
            }
            return true;
        } catch (error) {
            console.error(`Error saving ${key}:`, error);
            return false;
        }
    },

    async createBackup() {
        try {
            const expenses = await this.safeGet(STORAGE_KEY, []);
            const budget = await this.safeGet(BUDGET_STORAGE_KEY, null);
            const budgetHistory = await this.safeGet(BUDGET_HISTORY_STORAGE_KEY, []);

            const backup = {
                [STORAGE_KEY]: expenses,
                [BUDGET_STORAGE_KEY]: budget,
                [BUDGET_HISTORY_STORAGE_KEY]: budgetHistory,
                timestamp: new Date().toISOString(),
                version: CURRENT_STORAGE_VERSION
            };

            await AsyncStorage.setItem(BACKUP_STORAGE_KEY, JSON.stringify(backup));
            console.log('Backup created successfully');
        } catch (error) {
            console.error('Failed to create backup:', error);
        }
    },

    async validateAndMigrate() {
        try {
            const version = await AsyncStorage.getItem(STORAGE_VERSION_KEY);
            if (version !== CURRENT_STORAGE_VERSION) {
                console.log('Storage migration needed');
                // Perform any necessary migrations here
                await AsyncStorage.setItem(STORAGE_VERSION_KEY, CURRENT_STORAGE_VERSION);
            }
        } catch (error) {
            console.error('Storage validation failed:', error);
        }
    },

    async exportData() {
        try {
            const rawExpenses = await this.safeGet(STORAGE_KEY, []);
            const expenses = rawExpenses.filter((e: any) => !e.isDeleted);
            const budget = await this.safeGet(BUDGET_STORAGE_KEY, null);
            const budgetHistory = await this.safeGet(BUDGET_HISTORY_STORAGE_KEY, []);

            return {
                expenses,
                budget,
                budgetHistory,
                exportDate: new Date().toISOString(),
                version: CURRENT_STORAGE_VERSION
            };
        } catch (error) {
            console.error('Failed to export data:', error);
            return null;
        }
    },

    async importData(data: any) {
        try {
            if (!data || typeof data !== 'object' || Array.isArray(data)) {
                return false;
            }

            if (data.expenses !== undefined) {
                if (!Array.isArray(data.expenses)) return false;
                const sanitizedExpenses = data.expenses
                    .filter((item: any) => item && typeof item === 'object')
                    .map((item: any, idx: number) => {
                        const amount = Number(item.amount);
                        if (!Number.isFinite(amount) || amount <= 0) return null;
                        const parsedDate = item.date ? new Date(item.date) : new Date();
                        const safeDate = isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString();
                        const category = CATEGORIES.includes(item.category) ? item.category : 'Other';
                        return {
                            ...item,
                            id: typeof item.id === 'string' && item.id.trim() ? item.id : `restored-${Date.now()}-${idx}`,
                            amount,
                            description: typeof item.description === 'string' && item.description.trim() ? item.description.trim() : 'Expense',
                            category,
                            date: safeDate,
                            createdAt: typeof item.createdAt === 'string' ? item.createdAt : safeDate,
                        };
                    })
                    .filter(Boolean);
                await this.safeSet(STORAGE_KEY, sanitizedExpenses);
                data.expenses = sanitizedExpenses;
            }

            if (data.budget !== undefined) {
                if (data.budget === null) {
                    await AsyncStorage.removeItem(BUDGET_STORAGE_KEY);
                } else if (typeof data.budget === 'object') {
                    const bAmt = Number(data.budget.amount);
                    const bDays = Number(data.budget.days);
                    const sDate = new Date(data.budget.startDate);
                    const eDate = new Date(data.budget.endDate);
                    if (
                        Number.isFinite(bAmt) && bAmt >= 0 &&
                        Number.isFinite(bDays) && bDays > 0 &&
                        !isNaN(sDate.getTime()) && !isNaN(eDate.getTime())
                    ) {
                        await this.safeSet(BUDGET_STORAGE_KEY, data.budget);
                    } else {
                        return false;
                    }
                } else {
                    return false;
                }
            }

            if (data.budgetHistory !== undefined) {
                if (!Array.isArray(data.budgetHistory)) return false;
                const sanitizedHistory = data.budgetHistory.filter((item: any) => item && typeof item === 'object');
                await this.safeSet(BUDGET_HISTORY_STORAGE_KEY, sanitizedHistory);
                data.budgetHistory = sanitizedHistory;
            }

            return true;
        } catch (error) {
            console.error('Failed to import data:', error);
            return false;
        }
    }
};

// Create a stable context value function
function useCreateExpenseContext() {
    const queryClient = useQueryClient();
    const { colors } = useTheme();

    // Always call hooks in the same order - state hooks first
    const [expenses, setExpenses] = useState<Expense[]>([]);
    const [selectedCategory, setSelectedCategory] = useState<ExpenseCategory | null>(null);
    const [budget, setBudget] = useState<Budget | null>(null);
    const [budgetHistory, setBudgetHistory] = useState<BudgetTransaction[]>([]);
    const [totalExpensesAdded, setTotalExpensesAdded] = useState<number>(0);
    const [isAiModalVisible, setIsAiModalVisible] = useState(false);
    const [isFeedbackModalVisible, setIsFeedbackModalVisible] = useState(false);
    const [dashboardMode, setDashboardModeState] = useState<DashboardMode>('budget');

    // Initialize storage validation on first load
    useEffect(() => {
        StorageUtils.validateAndMigrate();
        const loadCount = async () => {
            const count = await StorageUtils.safeGet(EXPENSES_COUNT_KEY, 0);
            setTotalExpensesAdded(count);
        };
        const loadDashboardMode = async () => {
            const mode = await StorageUtils.safeGet(DASHBOARD_MODE_STORAGE_KEY, 'budget');
            if (mode === 'income' || mode === 'budget') {
                setDashboardModeState(mode);
            }
        };
        loadCount();
        loadDashboardMode();
    }, []);

    const setDashboardMode = useCallback((mode: DashboardMode) => {
        setDashboardModeState(mode);
        AsyncStorage.setItem(DASHBOARD_MODE_STORAGE_KEY, JSON.stringify(mode)).catch(console.error);
    }, []);

    // Load expenses from AsyncStorage with enhanced error handling
    const expensesQuery = useQuery({
        queryKey: ['expenses'],
        queryFn: async () => {
            let expenses = await StorageUtils.safeGet(STORAGE_KEY, []);
            expenses = expenses.map((expense: any) => {
                if (!CATEGORIES.includes(expense.category)) {
                    return { ...expense, category: 'Other' };
                }
                return expense;
            });
            console.log(`Loaded ${expenses.length} expenses from storage`);
            return expenses;
        },
        staleTime: Infinity, // Expenses don't change unless we change them
        gcTime: 1000 * 60 * 5, // Keep in cache for 5 minutes
    });

    // Load budget from AsyncStorage with enhanced error handling
    const budgetQuery = useQuery({
        queryKey: ['budget'],
        queryFn: async () => {
            const budget = await StorageUtils.safeGet(BUDGET_STORAGE_KEY, null);
            console.log('Loaded budget from storage:', budget ? 'Found' : 'None');
            return budget;
        },
        staleTime: Infinity,
        gcTime: 1000 * 60 * 5,
    });

    // Load budget history from AsyncStorage with enhanced error handling
    const budgetHistoryQuery = useQuery({
        queryKey: ['budget_history'],
        queryFn: async () => {
            const history = await StorageUtils.safeGet(BUDGET_HISTORY_STORAGE_KEY, []);
            console.log(`Loaded ${history.length} budget transactions from storage`);
            return history;
        },
        staleTime: Infinity,
        gcTime: 1000 * 60 * 5,
    });

    // Save expenses to AsyncStorage with enhanced error handling
    const saveMutation = useMutation({
        mutationFn: async (newExpenses: Expense[]) => {
            const success = await StorageUtils.safeSet(STORAGE_KEY, newExpenses);
            if (!success) {
                throw new Error('Failed to save expenses');
            }
            console.log(`Saved ${newExpenses.length} expenses to storage`);
            return newExpenses;
        },
        onSuccess: (newExpenses) => {
            queryClient.setQueryData(['expenses'], newExpenses);
        },
        onError: (error) => {
            console.error('Failed to save expenses:', error);
            // Could show user notification here
        }
    });
    const { mutate: saveExpenses } = saveMutation;

    // Save budget to AsyncStorage with enhanced error handling
    const saveBudgetMutation = useMutation({
        mutationFn: async (newBudget: Budget | null) => {
            if (newBudget) {
                const success = await StorageUtils.safeSet(BUDGET_STORAGE_KEY, newBudget);
                if (!success) {
                    throw new Error('Failed to save budget');
                }
                console.log('Saved budget to storage:', newBudget.amount);
            } else {
                await AsyncStorage.removeItem(BUDGET_STORAGE_KEY);
                console.log('Removed budget from storage');
            }
            return newBudget;
        },
        onSuccess: (newBudget) => {
            queryClient.setQueryData(['budget'], newBudget);
        },
        onError: (error) => {
            console.error('Failed to save budget:', error);
        }
    });
    const { mutate: saveBudget } = saveBudgetMutation;

    // Save budget history to AsyncStorage with enhanced error handling
    const saveBudgetHistoryMutation = useMutation({
        mutationFn: async (newHistory: BudgetTransaction[]) => {
            const success = await StorageUtils.safeSet(BUDGET_HISTORY_STORAGE_KEY, newHistory);
            if (!success) {
                throw new Error('Failed to save budget history');
            }
            console.log(`Saved ${newHistory.length} budget transactions to storage`);
            return newHistory;
        },
        onSuccess: (newHistory) => {
            queryClient.setQueryData(['budget_history'], newHistory);
        },
        onError: (error) => {
            console.error('Failed to save budget history:', error);
        }
    });
    const { mutate: saveBudgetHistory } = saveBudgetHistoryMutation;

    useEffect(() => {
        if (expensesQuery.data) {
            setExpenses(expensesQuery.data);
        }
    }, [expensesQuery.data]);

    useEffect(() => {
        if (budgetQuery.data !== undefined) {
            setBudget(budgetQuery.data);
        }
    }, [budgetQuery.data]);

    useEffect(() => {
        if (budgetHistoryQuery.data) {
            setBudgetHistory(budgetHistoryQuery.data);
        }
    }, [budgetHistoryQuery.data]);

    type ExpenseInput = Omit<Expense, 'id' | 'createdAt'> & { id?: string; createdAt?: string };
    const addExpense = useCallback((expenseOrExpenses: ExpenseInput | ExpenseInput[]) => {
        const itemsToAdd = Array.isArray(expenseOrExpenses) ? expenseOrExpenses : [expenseOrExpenses];
        if (itemsToAdd.length === 0) return;
        
        setExpenses(prev => {
            const now = Date.now();
            const isoNow = new Date().toISOString();
            const existingIds = new Set(prev.map(e => e.id));
            const newExpenses: Expense[] = itemsToAdd
                .map((item, index) => {
                    let validDate = item.date;
                    if (!validDate) {
                        validDate = isoNow;
                    } else {
                        const parsed = new Date(validDate);
                        validDate = isNaN(parsed.getTime()) ? isoNow : parsed.toISOString();
                    }

                    const id = (item as any).id || `${now}-${Math.floor(Math.random() * 100000000)}-${index}`;
                    if (existingIds.has(id)) return null;
                    existingIds.add(id);

                    return {
                        ...item,
                        id,
                        date: validDate,
                        createdAt: (item as any).createdAt || isoNow,
                    };
                })
                .filter(Boolean) as Expense[];

            if (newExpenses.length === 0) return prev;
            const updated = [...newExpenses, ...prev];
            saveExpenses(updated);
            return updated;
        });

        setTotalExpensesAdded(prev => {
            const newCount = prev + itemsToAdd.length;
            StorageUtils.safeSet(EXPENSES_COUNT_KEY, newCount);
            if (newCount >= 5 && (newCount % 5 === 0 || newCount === 6)) {
                setIsFeedbackModalVisible(true);
            }
            return newCount;
        });
    }, [saveExpenses]);

    // Sync any expenses saved silently in the background via Android notification Quick Save
    const isDrainingPendingRef = useRef(false);
    const drainPendingUpiExpenses = useCallback(async () => {
        if (isDrainingPendingRef.current) return;
        isDrainingPendingRef.current = true;
        try {
            const raw = await AsyncStorage.getItem(PENDING_UPI_STORAGE_KEY);
            if (!raw) return;
            await AsyncStorage.removeItem(PENDING_UPI_STORAGE_KEY);
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed) || parsed.length === 0) return;
            const validItems: ExpenseInput[] = parsed
                .filter((item: any) => item && typeof item === 'object' && Number.isFinite(Number(item.amount)) && Number(item.amount) > 0)
                .map((item: any) => ({
                    id: typeof item.id === 'string' ? item.id : undefined,
                    amount: Number(item.amount),
                    description: typeof item.description === 'string' && item.description.trim() ? item.description.trim() : 'UPI Payment',
                    category: (CATEGORIES.includes(item.category) ? item.category : 'Other') as ExpenseCategory,
                    date: typeof item.date === 'string' ? item.date : new Date().toISOString(),
                    createdAt: typeof item.createdAt === 'string' ? item.createdAt : undefined,
                    source: 'auto_upi' as const,
                }));
            if (validItems.length > 0) {
                addExpense(validItems);
            }
        } catch (err) {
            console.error('Failed to sync background UPI expenses:', err);
        } finally {
            isDrainingPendingRef.current = false;
        }
    }, [addExpense]);

    useEffect(() => {
        if (!expensesQuery.isLoading) {
            drainPendingUpiExpenses();
        }
    }, [expensesQuery.isLoading, drainPendingUpiExpenses]);

    useEffect(() => {
        const sub = AppState.addEventListener('change', (state) => {
            if (state === 'active') {
                drainPendingUpiExpenses();
            }
        });
        return () => sub.remove();
    }, [drainPendingUpiExpenses]);

    const deleteExpense = useCallback((id: string) => {
        setExpenses(prev => {
            const updated = prev.map(e =>
                e.id === id ? { ...e, isDeleted: true } : e
            );
            saveExpenses(updated);
            return updated;
        });
    }, [saveExpenses]);

    const clearAllExpenses = useCallback(() => {
        setExpenses([]);
        saveExpenses([]);
    }, [saveExpenses]);

    const setBudgetData = useCallback((
        budgetAmount: number,
        budgetDays: number,
        type: 'add' | 'replace' = 'replace',
        deductExistingExpenses: boolean = false,
        autoRenew: boolean = false,
        rolloverLeftover: boolean = false
    ) => {
        let finalAmount = budgetAmount;
        let description = '';
        let startDate = new Date();
        let endDate = new Date();
        endDate.setDate(startDate.getDate() + budgetDays);

        const isIncome = dashboardMode === 'income';
        const targetLabel = isIncome ? 'income' : 'budget';

        let baseAmount = budgetAmount;
        if (type === 'add' && budget) {
            // Keep existing dates
            startDate = new Date(budget.startDate);
            endDate = new Date(budget.endDate);

            finalAmount = budget.amount + budgetAmount;
            baseAmount = (budget.baseAmount ?? budget.amount) + budgetAmount;
            description = `Added ${colors.currencySymbol}${budgetAmount} to existing ${targetLabel} of ${colors.currencySymbol}${budget.amount}`;
        } else {
            description = `Set new ${targetLabel} of ${colors.currencySymbol}${budgetAmount} for ${budgetDays} days`;
        }

        if (deductExistingExpenses) {
            const periodStart = new Date(startDate);
            periodStart.setHours(0, 0, 0, 0);
            const periodEnd = new Date(endDate);
            periodEnd.setHours(23, 59, 59, 999);

            const relevantExpenses = expenses.filter(e => {
                if (e.isDeleted) return false;
                const d = new Date(e.date);
                return d >= periodStart && d <= periodEnd;
            });
            const totalExpenses = relevantExpenses.reduce((sum, exp) => sum + exp.amount, 0);
            finalAmount = Math.max(0, finalAmount - totalExpenses);
            description += ` (deducted ${colors.currencySymbol}${totalExpenses} existing expenses)`;
        }

        const newBudget: Budget = {
            id: Date.now().toString(),
            amount: finalAmount,
            baseAmount: baseAmount,
            days: type === 'add' && budget ? budget.days : budgetDays,
            startDate: startDate.toISOString(),
            endDate: endDate.toISOString(),
            createdAt: new Date().toISOString(),
            autoRenew: type === 'add' && budget ? (budget.autoRenew ?? autoRenew) : autoRenew,
            rolloverLeftover: type === 'add' && budget ? (budget.rolloverLeftover ?? rolloverLeftover) : rolloverLeftover,
        };

        const transaction: BudgetTransaction = {
            id: Date.now().toString(),
            type,
            amount: budgetAmount,
            previousAmount: budget?.amount,
            deductExistingExpenses,
            createdAt: new Date().toISOString(),
            description,
        };

        const updatedHistory = [transaction, ...budgetHistory];

        setBudget(newBudget);
        setBudgetHistory(updatedHistory);
        saveBudget(newBudget);
        saveBudgetHistory(updatedHistory);
    }, [budget, expenses, budgetHistory, saveBudget, saveBudgetHistory, colors.currencySymbol, dashboardMode]);

    const clearBudget = useCallback(() => {
        setBudget(null);
        saveBudget(null);
    }, [saveBudget]);

    const clearBudgetHistory = useCallback(() => {
        setBudgetHistory([]);
        saveBudgetHistory([]);
    }, [saveBudgetHistory]);

    // Data export/import functions
    const exportAllData = useCallback(async () => {
        const data = await StorageUtils.exportData();
        return data;
    }, []);

    const importAllData = useCallback(async (data: any) => {
        const success = await StorageUtils.importData(data);
        if (success) {
            if (data.expenses) setExpenses(data.expenses);
            if (data.budget !== undefined) setBudget(data.budget);
            if (data.budgetHistory) setBudgetHistory(data.budgetHistory);
            // Refresh all queries to show imported data
            queryClient.setQueryData(['expenses'], data.expenses || []);
            queryClient.setQueryData(['budget'], data.budget || null);
            queryClient.setQueryData(['budget_history'], data.budgetHistory || []);
        }
        return success;
    }, [queryClient]);

    const createBackup = useCallback(async () => {
        await StorageUtils.createBackup();
    }, []);

    // Calculate statistics
    const stats = useMemo(() => {
        const categoryTotals: Record<string, CategoryStats> = {};
        let grandTotal = 0;

        expenses.forEach(expense => {
            if (expense.isDeleted) return; // Skip deleted expenses

            if (!categoryTotals[expense.category]) {
                categoryTotals[expense.category] = {
                    category: expense.category,
                    total: 0,
                    count: 0,
                    percentage: 0,
                };
            }
            categoryTotals[expense.category].total += expense.amount;
            categoryTotals[expense.category].count += 1;
            grandTotal += expense.amount;
        });

        // Calculate percentages
        Object.values(categoryTotals).forEach(stat => {
            stat.percentage = grandTotal > 0 ? (stat.total / grandTotal) * 100 : 0;
        });

        return {
            categories: Object.values(categoryTotals).sort((a, b) => b.total - a.total),
            total: grandTotal,
            count: expenses.filter(e => !e.isDeleted).length,
        };
    }, [expenses]);

    // Calculate budget progress
    const budgetProgress = useMemo(() => {
        if (!budget) return null;

        const now = new Date();
        const budgetStart = new Date(budget.startDate);
        const budgetEnd = new Date(budget.endDate);

        // Filter expenses within budget period and NOT deleted
        const budgetExpenses = expenses.filter(expense => {
            if (expense.isDeleted) return false;
            const expenseDate = new Date(expense.date);
            return expenseDate >= budgetStart && expenseDate <= budgetEnd;
        });

        const totalSpent = budgetExpenses.reduce((sum, expense) => sum + expense.amount, 0);
        const remaining = budget.amount - totalSpent;
        const percentageUsed = budget.amount > 0 ? (totalSpent / budget.amount) * 100 : 0;

        // Calculate days remaining
        const daysRemaining = Math.max(0, Math.ceil((budgetEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
        const isExpired = now > budgetEnd;

        return {
            budget,
            totalSpent,
            remaining,
            percentageUsed,
            daysRemaining,
            isExpired,
            isOverBudget: totalSpent > budget.amount,
            dashboardMode,
            netSavings: remaining,
            savingsRate: budget.amount > 0 ? Math.max(0, (remaining / budget.amount) * 100) : 0,
        };
    }, [budget, expenses, dashboardMode]);

    // Auto-renew budget/income cycle if autoRenew is enabled and period has expired
    useEffect(() => {
        if (!budget || !budget.autoRenew) return;

        const now = new Date();
        const budgetEnd = new Date(budget.endDate);
        if (isNaN(budgetEnd.getTime())) return;

        if (now > budgetEnd) {
            const safeDays = budget.days && budget.days > 0 ? budget.days : 30;
            const newStart = new Date();
            const newEnd = new Date();
            newEnd.setDate(newStart.getDate() + safeDays);

            const base = budget.baseAmount ?? budget.amount;
            let newAmount = base;
            let rolloverNote = '';

            if (budget.rolloverLeftover) {
                const prevStart = new Date(budget.startDate);
                const prevEnd = new Date(budget.endDate);
                const prevExpenses = expenses.filter(e => {
                    if (e.isDeleted) return false;
                    const d = new Date(e.date);
                    return d >= prevStart && d <= prevEnd;
                });
                const totalPrevSpent = prevExpenses.reduce((sum, e) => sum + e.amount, 0);
                const leftover = budget.amount - totalPrevSpent;
                if (leftover > 0) {
                    newAmount = base + leftover;
                    rolloverNote = ` (+${colors.currencySymbol}${leftover} leftover rolled over)`;
                }
            }

            const renewedBudget: Budget = {
                ...budget,
                id: Date.now().toString(),
                amount: newAmount,
                baseAmount: base,
                startDate: newStart.toISOString(),
                endDate: newEnd.toISOString(),
                createdAt: new Date().toISOString(),
            };

            const modeLabel = dashboardMode === 'income' ? 'monthly income' : 'budget';
            const transaction: BudgetTransaction = {
                id: Date.now().toString(),
                type: 'replace',
                amount: newAmount,
                previousAmount: budget.amount,
                deductExistingExpenses: false,
                createdAt: new Date().toISOString(),
                description: `Auto-renewed ${modeLabel} of ${colors.currencySymbol}${base}${rolloverNote}`,
            };

            const updatedHistory = [transaction, ...budgetHistory];
            setBudget(renewedBudget);
            setBudgetHistory(updatedHistory);
            saveBudget(renewedBudget);
            saveBudgetHistory(updatedHistory);
        }
    }, [budget, budgetHistory, dashboardMode, expenses, colors.currencySymbol, saveBudget, saveBudgetHistory]);

    // Filter active expenses (non-deleted)
    const activeExpenses = useMemo(() => {
        return expenses.filter(e => !e.isDeleted);
    }, [expenses]);

    // Filter expenses by category
    const filteredExpenses = useMemo(() => {
        if (!selectedCategory) return activeExpenses;
        return activeExpenses.filter(e => e.category === selectedCategory);
    }, [activeExpenses, selectedCategory]);

    return {
        expenses: filteredExpenses,
        allExpenses: activeExpenses,
        activeExpenses,
        rawExpenses: expenses,
        stats,
        selectedCategory,
        setSelectedCategory,
        addExpense,
        deleteExpense,
        clearAllExpenses,
        budget,
        budgetProgress,
        setBudgetData,
        clearBudget,
        budgetHistory,
        clearBudgetHistory,
        dashboardMode,
        setDashboardMode,
        isAiModalVisible,
        toggleAiModal: useCallback(() => setIsAiModalVisible(prev => !prev), []),
        isFeedbackModalVisible,
        setFeedbackModalVisible: setIsFeedbackModalVisible,
        totalExpensesAdded,
        exportAllData,
        importAllData,
        createBackup,
        isLoading: expensesQuery.isLoading || budgetQuery.isLoading || budgetHistoryQuery.isLoading,
        isSaving: saveMutation.isPending || saveBudgetMutation.isPending || saveBudgetHistoryMutation.isPending,
    };
}

export const [ExpenseProvider, useExpenses] = createContextHook(useCreateExpenseContext);

export function useExpensesByDateRange(startDate: Date, endDate: Date) {
    const { allExpenses } = useExpenses();

    return useMemo(() => {
        return allExpenses.filter(expense => {
            if (expense.isDeleted) return false;
            const expenseDate = new Date(expense.date);
            if (isNaN(expenseDate.getTime())) return false;
            return expenseDate >= startDate && expenseDate <= endDate;
        });
    }, [allExpenses, startDate, endDate]);
}

export function useMonthlyExpenses() {
    const { allExpenses } = useExpenses();

    return useMemo(() => {
        const now = new Date();
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
        const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

        return allExpenses.filter(expense => {
            if (expense.isDeleted) return false;
            const expenseDate = new Date(expense.date);
            return expenseDate >= startOfMonth && expenseDate <= endOfMonth;
        });
    }, [allExpenses]);
}