-- ==============================================================================
-- KALTRID FINANCE - ACCOUNT HOLDER & BALANCE TRACKING MIGRATION
-- Tracks balances across: Rashid, Siyad, Company
-- Run this once in Supabase SQL Editor
-- ==============================================================================

-- 1. Add account_holder column to payments, expenses, and salaries
ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS account_holder TEXT
    CHECK (account_holder IN ('Rashid', 'Siyad', 'Company'));

ALTER TABLE public.expenses
    ADD COLUMN IF NOT EXISTS account_holder TEXT
    CHECK (account_holder IN ('Rashid', 'Siyad', 'Company'));

ALTER TABLE public.salaries
    ADD COLUMN IF NOT EXISTS account_holder TEXT
    CHECK (account_holder IN ('Rashid', 'Siyad', 'Company'));

-- 2. Create fund_accounts table
CREATE TABLE IF NOT EXISTS public.fund_accounts (
    id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
    name TEXT UNIQUE NOT NULL CHECK (name IN ('Rashid', 'Siyad', 'Company')),
    balance NUMERIC(12, 2) NOT NULL DEFAULT 0,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Seed the 3 accounts
INSERT INTO public.fund_accounts (name, balance)
VALUES ('Rashid', 0), ('Siyad', 0), ('Company', 0)
ON CONFLICT (name) DO NOTHING;

-- 3. Create account_transactions (audit history ledger)
CREATE TABLE IF NOT EXISTS public.account_transactions (
    id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
    account_name TEXT NOT NULL CHECK (account_name IN ('Rashid', 'Siyad', 'Company')),
    transaction_type TEXT NOT NULL CHECK (
        transaction_type IN (
            'payment',
            'expense',
            'salary',
            'manual_edit',
            'payment_deleted',
            'expense_deleted',
            'salary_deleted'
        )
    ),
    title TEXT NOT NULL,
    amount_change NUMERIC(12, 2) NOT NULL,
    balance_before NUMERIC(12, 2) NOT NULL,
    balance_after NUMERIC(12, 2) NOT NULL,
    reference_id UUID,
    note TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_account_transactions_created_at
    ON public.account_transactions (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_account_transactions_account_created
    ON public.account_transactions (account_name, created_at DESC);

-- 4. Atomic helper function to apply balance change + log transaction
CREATE OR REPLACE FUNCTION public.apply_account_change(
    p_account_name TEXT,
    p_delta NUMERIC,
    p_tx_type TEXT,
    p_title TEXT,
    p_ref_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL
)
RETURNS VOID AS $$
DECLARE
    v_before NUMERIC(12, 2);
    v_after  NUMERIC(12, 2);
BEGIN
    IF p_account_name IS NULL OR p_delta = 0 THEN
        RETURN;
    END IF;

    -- Ensure account exists and lock row for atomic update
    INSERT INTO public.fund_accounts (name, balance)
    VALUES (p_account_name, 0)
    ON CONFLICT (name) DO NOTHING;

    SELECT balance INTO v_before
    FROM public.fund_accounts
    WHERE name = p_account_name
    FOR UPDATE;

    v_after := v_before + p_delta;

    UPDATE public.fund_accounts
    SET balance = v_after,
        updated_at = timezone('utc'::text, now())
    WHERE name = p_account_name;

    INSERT INTO public.account_transactions (
        account_name,
        transaction_type,
        title,
        amount_change,
        balance_before,
        balance_after,
        reference_id,
        note
    ) VALUES (
        p_account_name,
        p_tx_type,
        p_title,
        p_delta,
        v_before,
        v_after,
        p_ref_id,
        NULLIF(TRIM(COALESCE(p_note, '')), '')
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 5. RPC for Admin Manual Balance Edit (atomic)
CREATE OR REPLACE FUNCTION public.adjust_account_balance(
    p_account_name TEXT,
    p_new_balance NUMERIC,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB AS $$
DECLARE
    v_before NUMERIC(12, 2);
    v_delta  NUMERIC(12, 2);
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Only administrators can manually edit account balances';
    END IF;

    IF p_account_name NOT IN ('Rashid', 'Siyad', 'Company') THEN
        RAISE EXCEPTION 'Invalid account name: %', p_account_name;
    END IF;

    SELECT balance INTO v_before
    FROM public.fund_accounts
    WHERE name = p_account_name
    FOR UPDATE;

    IF v_before IS NULL THEN
        RAISE EXCEPTION 'Account not found: %', p_account_name;
    END IF;

    v_delta := p_new_balance - v_before;

    IF v_delta = 0 THEN
        RETURN jsonb_build_object(
            'account_name', p_account_name,
            'balance_before', v_before,
            'balance_after', p_new_balance,
            'amount_change', 0
        );
    END IF;

    UPDATE public.fund_accounts
    SET balance = p_new_balance,
        updated_at = timezone('utc'::text, now())
    WHERE name = p_account_name;

    INSERT INTO public.account_transactions (
        account_name,
        transaction_type,
        title,
        amount_change,
        balance_before,
        balance_after,
        note
    ) VALUES (
        p_account_name,
        'manual_edit',
        'Manual Balance Adjustment',
        v_delta,
        v_before,
        p_new_balance,
        NULLIF(TRIM(COALESCE(p_note, '')), '')
    );

    RETURN jsonb_build_object(
        'account_name', p_account_name,
        'balance_before', v_before,
        'balance_after', p_new_balance,
        'amount_change', v_delta
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 6. Triggers for Payments, Expenses, and Salaries

-- 6.1 Payments Trigger (adds on INSERT, reverses on DELETE)
CREATE OR REPLACE FUNCTION public.sync_payment_account()
RETURNS TRIGGER AS $$
DECLARE
    v_project_name TEXT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.account_holder IS NOT NULL THEN
            SELECT name INTO v_project_name FROM public.projects WHERE id = NEW.project_id;
            PERFORM public.apply_account_change(
                NEW.account_holder,
                NEW.amount,
                'payment',
                COALESCE(v_project_name, 'Project Payment'),
                NEW.id,
                NEW.notes
            );
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF OLD.account_holder IS NOT NULL THEN
            SELECT name INTO v_project_name FROM public.projects WHERE id = OLD.project_id;
            PERFORM public.apply_account_change(
                OLD.account_holder,
                -OLD.amount,
                'payment_deleted',
                'Payment Reversed: ' || COALESCE(v_project_name, 'Project Payment'),
                OLD.id,
                OLD.notes
            );
        END IF;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS on_payment_account_sync ON public.payments;
CREATE TRIGGER on_payment_account_sync
    AFTER INSERT OR DELETE ON public.payments
    FOR EACH ROW EXECUTE FUNCTION public.sync_payment_account();

-- 6.2 Expenses Trigger (deducts on INSERT if account_holder set, reverses on DELETE)
CREATE OR REPLACE FUNCTION public.sync_expense_account()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.account_holder IS NOT NULL THEN
            PERFORM public.apply_account_change(
                NEW.account_holder,
                -NEW.amount,
                'expense',
                'Expense: ' || NEW.category,
                NEW.id,
                NEW.notes
            );
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF OLD.account_holder IS NOT NULL THEN
            PERFORM public.apply_account_change(
                OLD.account_holder,
                OLD.amount,
                'expense_deleted',
                'Expense Reversed: ' || OLD.category,
                OLD.id,
                OLD.notes
            );
        END IF;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS on_expense_account_sync ON public.expenses;
CREATE TRIGGER on_expense_account_sync
    AFTER INSERT OR DELETE ON public.expenses
    FOR EACH ROW EXECUTE FUNCTION public.sync_expense_account();

-- 6.3 Salaries Trigger (deducts on INSERT if account_holder set, reverses on DELETE)
CREATE OR REPLACE FUNCTION public.sync_salary_account()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.account_holder IS NOT NULL THEN
            PERFORM public.apply_account_change(
                NEW.account_holder,
                -NEW.amount,
                'salary',
                'Salary: ' || NEW.employee_name,
                NEW.id,
                NULL
            );
        END IF;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        IF OLD.account_holder IS NOT NULL THEN
            PERFORM public.apply_account_change(
                OLD.account_holder,
                OLD.amount,
                'salary_deleted',
                'Salary Reversed: ' || OLD.employee_name,
                OLD.id,
                NULL
            );
        END IF;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS on_salary_account_sync ON public.salaries;
CREATE TRIGGER on_salary_account_sync
    AFTER INSERT OR DELETE ON public.salaries
    FOR EACH ROW EXECUTE FUNCTION public.sync_salary_account();

-- 7. Row Level Security & Grants
ALTER TABLE public.fund_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Fund Accounts Read Access" ON public.fund_accounts;
CREATE POLICY "Fund Accounts Read Access" ON public.fund_accounts
    FOR SELECT USING (public.is_founder_or_admin());

DROP POLICY IF EXISTS "Fund Accounts Admin Write Access" ON public.fund_accounts;
CREATE POLICY "Fund Accounts Admin Write Access" ON public.fund_accounts
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Account Transactions Read Access" ON public.account_transactions;
CREATE POLICY "Account Transactions Read Access" ON public.account_transactions
    FOR SELECT USING (public.is_founder_or_admin());

DROP POLICY IF EXISTS "Account Transactions Admin Write Access" ON public.account_transactions;
CREATE POLICY "Account Transactions Admin Write Access" ON public.account_transactions
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON public.fund_accounts TO authenticated, service_role;
GRANT ALL ON public.account_transactions TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.adjust_account_balance(TEXT, NUMERIC, TEXT) TO authenticated, service_role;
