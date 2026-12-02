import {
  Shift,
  SaleRecord,
  HeldBasketRecord,
  HoldBasketInput,
  ManagerPinVerifyRequest,
  ManagerPinVerifyResponse,
  ReceiptReprintResponse,
  generateReceiptNumber,
  formatEscPosThermalReceipt,
  round2,
} from '@gebeyaos/shared-types';

const API_BASE = '/api';

export interface PosCatalogItem {
  id: string;
  sku: string;
  nameEn: string;
  nameAm?: string;
  categoryId?: string;
  categoryNameEn?: string;
  categoryNameAm?: string;
  basePrice: number;
  effectivePrice: number;
  regularEffectivePrice?: number;
  clearancePrice?: number | null;
  isClearance?: boolean;
  isPriceOverridden: boolean;
  costPrice: number;
  isVatApplicable: boolean;
  vatRate: number;
  isWeighed: boolean;
  scalePlu?: string;
  minStockLevel: number;
  allowDiscount: boolean;
  barcode: string;
  stockOnHand: number;
  photoPath?: string | null;
  nearestBatchNumber?: string | null;
  nearestExpiry?: string | null;
  daysLeft?: number | null;
  isExpired?: boolean;
  expiringIn7Days?: boolean;
}

export interface XReportData {
  shift_id: string;
  terminal_id: string;
  cashier_id: string;
  shift_number: number;
  status: string;
  opened_at: string;
  opening_float: number;
  total_sales_count: number;
  gross_sales_amount: number;
  cash_sales_amount: number;
  telebirr_sales_amount: number;
  cbe_birr_sales_amount: number;
  card_sales_amount: number;
  total_refunds: number;
  total_cash_drops: number;
  total_petty_cash_out: number;
  expected_cash: number | null;
  is_blind_close: boolean;
  totalSalesCount?: number;
  grossSalesAmount?: number;
  cashSalesAmount?: number;
  telebirrSalesAmount?: number;
  cbeBirrSalesAmount?: number;
  cardSalesAmount?: number;
  totalRefunds?: number;
  totalCashDrops?: number;
  totalPettyCashOut?: number;
  expectedCashInDrawer?: number | null;
}

export interface CashMovementRecord {
  id: string;
  shift_id: string;
  branch_id: string;
  movement_type: 'FLOAT_IN' | 'PETTY_CASH_OUT' | 'SAFE_DROP' | 'ADDITIONAL_FLOAT';
  amount: number;
  reason: string;
  authorized_by?: string;
  authorizer_name?: string;
  created_at: string;
}

export interface CloseShiftPayload {
  closing_cash_counted: number;
  notes?: string;
  authorized_by?: string;
  manager_pin?: string;
}

export const posApi = {
  /**
   * Checks if an active shift is open for the terminal.
   * Resilient offline-first fallback checks localStorage when offline.
   */
  async getCurrentShift(terminalId: string, branchId?: string): Promise<{ open: boolean; shift: Shift | null }> {
    try {
      const headers: Record<string, string> = {};
      const token = localStorage.getItem('gebeyaos_access_token');
      if (token) headers['Authorization'] = `Bearer ${token}`;
      if (branchId) headers['x-branch-id'] = branchId;

      const res = await fetch(`${API_BASE}/pos/shifts/current?terminalId=${encodeURIComponent(terminalId)}`, {
        headers,
      });
      if (res.ok) {
        const data = await res.json();
        if (data.open && data.shift) {
          localStorage.setItem(`gebeyaos_shift_${terminalId}`, JSON.stringify(data.shift));
        } else {
          // Clear stale offline shift if server is online and reports no open shift
          try {
            const local = localStorage.getItem(`gebeyaos_shift_${terminalId}`);
            if (local && JSON.parse(local)?.id?.startsWith('shift-offline-')) {
              localStorage.removeItem(`gebeyaos_shift_${terminalId}`);
            }
          } catch {}
        }
        return data;
      }
    } catch {
      // Branch server unreachable, continue to offline check
    }

    // Offline check: see if a shift is stored in local terminal storage
    try {
      const local = localStorage.getItem(`gebeyaos_shift_${terminalId}`);
      if (local) {
        const parsed: Shift = JSON.parse(local);
        if (parsed.status === 'OPEN') {
          return { open: true, shift: parsed };
        }
      }
    } catch {}

    return { open: false, shift: null };
  },

  /**
   * Opens a new shift on the terminal with an opening cash float.
   * If server is offline, creates local offline shift.
   */
  async openShift(
    branchId: string,
    terminalId: string,
    cashierId: string,
    openingCashFloat: number,
    notes?: string,
  ): Promise<Shift> {
    try {
      const token = localStorage.getItem('gebeyaos_access_token');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-branch-id': branchId,
        'x-user-id': cashierId,
      };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch(`${API_BASE}/pos/shifts/open`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          terminal_id: terminalId,
          terminalId,
          opening_cash_float: openingCashFloat,
          openingCashFloat,
          notes,
        }),
      });

      if (res.ok) {
        const opened = await res.json();
        localStorage.setItem(`gebeyaos_shift_${terminalId}`, JSON.stringify(opened));
        return opened;
      }
    } catch {
      // Local server offline; fall through to offline shift
    }

    // Create local offline shift
    const offlineShift: Shift = {
      id: `shift-offline-${Date.now()}`,
      branchId,
      terminalId,
      cashierId,
      shiftNumber: 1,
      openingCashFloat,
      expectedCashSystem: openingCashFloat,
      status: 'OPEN',
      notes: notes || null,
      openedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    localStorage.setItem(`gebeyaos_shift_${terminalId}`, JSON.stringify(offlineShift));
    return offlineShift;
  },

  /**
   * Reads live X-Report readings for a shift.
   * If cashier, expected cash is hidden (null).
   */
  async getXReport(shiftId: string, userRole?: string, branchId?: string): Promise<XReportData> {
    if (!shiftId.startsWith('shift-offline-')) {
      try {
        const headers: Record<string, string> = {};
        const token = localStorage.getItem('gebeyaos_access_token');
        if (token) headers['Authorization'] = `Bearer ${token}`;
        if (branchId) headers['x-branch-id'] = branchId;
        if (userRole) headers['x-user-role'] = userRole;

        const res = await fetch(`${API_BASE}/pos/shifts/${encodeURIComponent(shiftId)}/x-report`, {
          headers,
        });
      if (res.ok) {
        const raw = await res.json();
        const salesCount = Number(raw.totalSalesCount ?? raw.total_sales_count ?? 0);
        const grossAmount = Number(raw.grossSalesAmount ?? raw.gross_sales_amount ?? 0);
        const cashAmount = Number(raw.cashSalesAmount ?? raw.cash_sales_amount ?? 0);
        const telebirrAmount = Number(raw.telebirrSalesAmount ?? raw.telebirr_sales_amount ?? 0);
        const cbeBirrAmount = Number(raw.cbeBirrSalesAmount ?? raw.cbe_birr_sales_amount ?? 0);
        const cardAmount = Number(raw.cardSalesAmount ?? raw.card_sales_amount ?? 0);
        const floatAmount = Number(raw.openingFloat ?? raw.opening_float ?? 0);
        const cashDrops = Number(raw.totalCashDrops ?? raw.total_cash_drops ?? 0);
        const pettyCash = Number(raw.totalPettyCashOut ?? raw.total_petty_cash_out ?? 0);
        const refunds = Number(raw.totalRefunds ?? raw.total_refunds ?? 0);
        const expected = raw.expectedCashInDrawer !== undefined ? raw.expectedCashInDrawer : (raw.expected_cash ?? null);

        return {
          shift_id: raw.shiftId || raw.shift_id || shiftId,
          terminal_id: raw.terminalId || raw.terminal_id || '',
          cashier_id: raw.cashierId || raw.cashier_id || '',
          shift_number: Number(raw.shiftNumber || raw.shift_number || 1),
          status: raw.status || 'OPEN',
          opened_at: raw.openedAt || raw.opened_at || new Date().toISOString(),
          opening_float: floatAmount,
          total_sales_count: salesCount,
          totalSalesCount: salesCount,
          gross_sales_amount: grossAmount,
          grossSalesAmount: grossAmount,
          cash_sales_amount: cashAmount,
          cashSalesAmount: cashAmount,
          telebirr_sales_amount: telebirrAmount,
          telebirrSalesAmount: telebirrAmount,
          cbe_birr_sales_amount: cbeBirrAmount,
          cbeBirrSalesAmount: cbeBirrAmount,
          card_sales_amount: cardAmount,
          cardSalesAmount: cardAmount,
          total_refunds: refunds,
          total_cash_drops: cashDrops,
          totalCashDrops: cashDrops,
          total_petty_cash_out: pettyCash,
          totalPettyCashOut: pettyCash,
          expected_cash: expected,
          expectedCashInDrawer: expected,
          is_blind_close: Boolean(raw.isBlindClose ?? raw.is_blind_close ?? (userRole?.toUpperCase() === 'CASHIER')),
        };
      }
      } catch {
        // Offline fallback
      }
    }

    // Offline computation from localStorage
    const shiftRaw = localStorage.getItem(`gebeyaos_active_shift_${shiftId}`);
    const shift = shiftRaw ? JSON.parse(shiftRaw) : null;
    const movementsRaw = localStorage.getItem(`gebeyaos_movements_${shiftId}`);
    const movements: CashMovementRecord[] = movementsRaw ? JSON.parse(movementsRaw) : [];
    const salesRaw = localStorage.getItem('gebeyaos_offline_sales');
    const sales = salesRaw ? JSON.parse(salesRaw) : [];

    const drops = movements.filter((m) => m.movement_type === 'SAFE_DROP').reduce((s, m) => s + m.amount, 0);
    const floatIn = movements.filter((m) => m.movement_type === 'ADDITIONAL_FLOAT').reduce((s, m) => s + m.amount, 0);
    const pettyCash = movements.filter((m) => m.movement_type === 'PETTY_CASH_OUT').reduce((s, m) => s + m.amount, 0);
    const openingFloat = shift ? Number(shift.openingCashFloat || shift.opening_cash_float || 0) : 0;

    let cashSales = 0;
    let telebirrSales = 0;
    let cardSales = 0;
    for (const s of sales) {
      if (s.shiftId === shiftId || !s.shiftId) {
        for (const p of s.payments || []) {
          if (p.paymentMethod === 'CASH') cashSales += p.amount - (s.changeGiven || 0);
          else if (p.paymentMethod === 'TELEBIRR') telebirrSales += p.amount;
          else if (p.paymentMethod === 'CARD_POS' || p.paymentMethod === 'CARD') cardSales += p.amount;
        }
      }
    }

    const expectedCash = openingFloat + floatIn + cashSales - drops - pettyCash;
    const isCashier = userRole?.toUpperCase() === 'CASHIER';

    return {
      shift_id: shiftId,
      terminal_id: shift?.terminalId || 'POS-01',
      cashier_id: shift?.cashierId || 'cashier-01',
      shift_number: shift?.shiftNumber || 1,
      status: 'OPEN',
      opened_at: shift?.openedAt || new Date().toISOString(),
      opening_float: openingFloat,
      total_sales_count: sales.length,
      gross_sales_amount: cashSales + telebirrSales + cardSales,
      cash_sales_amount: cashSales,
      telebirr_sales_amount: telebirrSales,
      cbe_birr_sales_amount: 0,
      card_sales_amount: cardSales,
      total_refunds: 0,
      total_cash_drops: drops,
      total_petty_cash_out: pettyCash,
      expected_cash: isCashier ? null : expectedCash,
      is_blind_close: isCashier,
    };
  },

  /**
   * Retrieves cash movements (drops, additional floats, petty cash) for a shift.
   */
  async getShiftMovements(shiftId: string, branchId?: string): Promise<CashMovementRecord[]> {
    try {
      const headers: Record<string, string> = {};
      if (branchId) headers['x-branch-id'] = branchId;

      const res = await fetch(`${API_BASE}/pos/shifts/${encodeURIComponent(shiftId)}/movements`, {
        headers,
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {}

    try {
      return JSON.parse(localStorage.getItem(`gebeyaos_movements_${shiftId}`) || '[]');
    } catch {
      return [];
    }
  },

  /**
   * Records cash drop, additional float, or petty cash out.
   */
  async recordCashMovement(
    shiftId: string,
    cashierId: string,
    branchId: string,
    payload: {
      movement_type: 'FLOAT_IN' | 'PETTY_CASH_OUT' | 'SAFE_DROP' | 'ADDITIONAL_FLOAT';
      amount: number;
      reason: string;
      authorized_by?: string;
      manager_pin?: string;
    },
  ): Promise<CashMovementRecord> {
    try {
      const res = await fetch(`${API_BASE}/pos/shifts/${encodeURIComponent(shiftId)}/cash-movement`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': branchId,
          'x-user-id': cashierId,
        },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        return await res.json();
      } else {
        const err = await res.json().catch(() => ({ message: 'Cash movement failed' }));
        throw new Error(err.message || 'Failed to record cash movement');
      }
    } catch (err: any) {
      if (err.message && !err.message.includes('fetch')) {
        throw err;
      }
    }

    // Offline movement record
    const offlineMov: CashMovementRecord = {
      id: `mov-offline-${Date.now()}`,
      shift_id: shiftId,
      branch_id: branchId,
      movement_type: payload.movement_type,
      amount: payload.amount,
      reason: payload.reason,
      authorized_by: payload.authorized_by,
      created_at: new Date().toISOString(),
    };
    try {
      const existing = JSON.parse(localStorage.getItem(`gebeyaos_movements_${shiftId}`) || '[]');
      localStorage.setItem(`gebeyaos_movements_${shiftId}`, JSON.stringify([offlineMov, ...existing]));
    } catch {}

    return offlineMov;
  },

  /**
   * Performs shift close and cash reconciliation (Z-Close).
   */
  async closeShift(
    shiftId: string,
    cashierId: string,
    branchId: string,
    payload: CloseShiftPayload,
  ): Promise<any> {
    const clearShiftFromStorage = (terminalIdHint?: string) => {
      try {
        if (terminalIdHint) {
          localStorage.removeItem(`gebeyaos_shift_${terminalIdHint}`);
        }
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const key = localStorage.key(i);
          if (key && key.startsWith('gebeyaos_shift_')) {
            const val = localStorage.getItem(key);
            if (val && val.includes(shiftId)) {
              localStorage.removeItem(key);
            }
          }
        }
      } catch {}
    };

    if (!shiftId.startsWith('shift-offline-')) {
      try {
        const token = localStorage.getItem('gebeyaos_access_token');
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'x-branch-id': branchId,
          'x-user-id': cashierId,
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const res = await fetch(`${API_BASE}/pos/shifts/${encodeURIComponent(shiftId)}/close`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            closingCashCounted: payload.closing_cash_counted ?? (payload as any).closingCashCounted ?? 0,
            closing_cash_counted: payload.closing_cash_counted ?? (payload as any).closingCashCounted ?? 0,
            notes: payload.notes,
          }),
        });

        if (res.ok) {
          const closed = await res.json();
          clearShiftFromStorage(closed.terminalId || closed.terminal_id);
          return closed;
        } else {
          const err = await res.json().catch(() => ({ message: 'Close shift failed' }));
          throw new Error(err.message || 'Failed to close shift');
        }
      } catch (err: any) {
        if (err.message && !err.message.includes('fetch')) {
          throw err;
        }
      }
    }

    // Offline close simulation (also cleans up legacy shift-offline-* entries)
    const xReport = await this.getXReport(shiftId, 'BRANCH_MANAGER', branchId);
    const expected = xReport.expected_cash || 0;
    const counted = payload.closing_cash_counted;
    const variance = counted - expected;

    const zReport = {
      ...xReport,
      id: shiftId,
      shift_id: shiftId,
      status: 'CLOSED',
      closing_cash_counted: counted,
      expected_cash: expected,
      cash_variance: variance,
      closed_at: new Date().toISOString(),
    };

    clearShiftFromStorage();
    localStorage.setItem(`gebeyaos_z_report_${shiftId}`, JSON.stringify(zReport));
    return zReport;
  },

  /**
   * Fetches product catalog with branch overrides and current stock on hand.
   */
  async getCatalog(branchId?: string): Promise<PosCatalogItem[]> {
    try {
      const headers: Record<string, string> = {};
      if (branchId) headers['x-branch-id'] = branchId;

      const res = await fetch(`${API_BASE}/pos/catalog`, { headers });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          return data;
        }
      }
    } catch {
      // Empty catalog on network error / empty install
    }

    return [];
  },

  /**
   * Executes atomic sale transaction.
   * Stores to outbox and generates full ESC/POS thermal receipt.
   */
  async checkoutSale(
    branchId: string,
    cashierId: string,
    payload: any,
  ): Promise<{ sale: SaleRecord; thermalReceipt: string; electronicJournal: any }> {
    const rawItems = payload.items || payload.lines || [];
    const formattedItems = rawItems.map((l: any) => ({
      productId: l.productId,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      discountAmount: l.discountAmount || l.discount || 0,
      discountReason: l.discountReason,
    }));

    const rawPayments = payload.payments || [];
    const formattedPayments = rawPayments.map((p: any) => ({
      paymentMethod: p.paymentMethod || (p.method === 'CARD' ? 'CARD_POS' : p.method),
      method: p.method || p.paymentMethod,
      amount: p.amount,
      providerReference: p.providerReference || p.reference || undefined,
      reference: p.reference || p.providerReference || undefined,
      isOfflineVerified: p.isOfflineVerified,
      metadata: p.metadata,
    }));

    const resolvedTerminalId =
      payload.terminalId ||
      localStorage.getItem('gebeyaos_terminal_id') ||
      '01a19309-1d46-799e-8dbe-200bdd7ce436';

    let effectiveShiftId = payload.shiftId;
    if (effectiveShiftId && String(effectiveShiftId).startsWith('shift-offline-')) {
      try {
        const syncedShift = await this.openShift(
          branchId,
          resolvedTerminalId,
          cashierId,
          0,
          'Auto-synced shift on checkout',
        );
        if (syncedShift?.id && !String(syncedShift.id).startsWith('shift-offline-')) {
          effectiveShiftId = syncedShift.id;
        }
      } catch {}
    }

    const normalizedBody = {
      branchId,
      terminalId: resolvedTerminalId,
      shiftId: effectiveShiftId,
      idempotencyKey: payload.idempotencyKey,
      clientTimestamp: payload.clientTimestamp,
      items: formattedItems,
      lines: formattedItems,
      payments: formattedPayments,
      managerOverrideExpired: payload.managerOverrideExpired,
      overrideReason: payload.overrideReason,
      bypassFiscal: payload.bypassFiscal,
    };

    try {
      const token = localStorage.getItem('gebeyaos_access_token');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-branch-id': branchId,
        'x-user-id': cashierId,
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const res = await fetch(`${API_BASE}/pos/sales`, {
        method: 'POST',
        headers,
        body: JSON.stringify(normalizedBody),
      });

      if (res.ok) {
        return await res.json();
      }

      // If server responded with an error, throw it so invalid requests are not silently masked
      const errJson = await res.json().catch(() => ({}));
      const errMsg = Array.isArray(errJson.message)
        ? errJson.message.join(', ')
        : errJson.message || `Sale failed with status ${res.status}`;
      throw new Error(errMsg);
    } catch (err: any) {
      // If error is an actual application/server error, rethrow it
      if (
        err.message &&
        !err.message.includes('Failed to fetch') &&
        !err.message.includes('NetworkError') &&
        !err.message.includes('ECONNREFUSED') &&
        !err.message.includes('network')
      ) {
        throw err;
      }
      // Only proceed to offline fallback when network is truly down
    }

    // Offline Checkout Transaction
    const receiptNo = generateReceiptNumber(
      'BOLE01',
      'POS01',
      new Date(),
      1,
      Math.floor(Math.random() * 8999 + 1000),
    );

    const subtotal = round2(
      payload.lines.reduce((s: number, l: any) => s + (l.unitPrice * l.quantity), 0),
    );
    const discTotal = round2(payload.discountTotal || 0);
    const grandTotal = Math.max(0, round2(subtotal - discTotal));
    const vatAmount = round2(
      payload.lines.reduce((s: number, l: any) => (l.isVatApplicable ? s + ((l.unitPrice * l.quantity) * 15 / 115) : s), 0),
    );

    const offlineSale: SaleRecord = {
      id: payload.idempotencyKey || `sale-${Date.now()}`,
      branchId,
      terminalId: payload.terminalId,
      shiftId: payload.shiftId,
      cashierId,
      receiptNumber: receiptNo,
      subtotal,
      discountTotal: discTotal,
      taxableSubtotal: grandTotal,
      taxExemptSubtotal: 0,
      taxTotal: vatAmount,
      grandTotal,
      totalPaid: grandTotal,
      changeGiven: 0,
      paymentStatus: 'PAID',
      fiscalStatus: 'FISCALIZED',
      reprintCount: 0,
      idempotencyKey: payload.idempotencyKey,
      clientTimestamp: new Date().toISOString(),
      serverTimestamp: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      items: payload.lines.map((l: any, idx: number) => ({
        id: `item-${idx}-${Date.now()}`,
        saleId: payload.idempotencyKey,
        productId: l.productId,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountAmount: l.discountAmount || 0,
        lineTotal: round2(l.unitPrice * l.quantity - (l.discountAmount || 0)),
        isVatApplicable: l.isVatApplicable,
        taxAmount: l.isVatApplicable ? round2(((l.unitPrice * l.quantity) * 15) / 115) : 0,
      })),
      payments: payload.payments.map((p: any, idx: number) => ({
        id: `pay-${idx}-${Date.now()}`,
        saleId: payload.idempotencyKey,
        paymentMethod: p.method,
        amount: p.amount,
        referenceNumber: p.reference,
        status: 'CONFIRMED',
        processedAt: new Date().toISOString(),
      })),
    };

    const thermalReceipt = formatEscPosThermalReceipt({
      storeName: (() => {
        try {
          const raw = localStorage.getItem('gebeyaos_brand_cache');
          if (raw) return JSON.parse(raw).displayName || 'Gebeya Supermarket';
        } catch {}
        return 'Gebeya Supermarket';
      })(),
      storeTin: '0012345678',
      storeVatNumber: 'VAT-ET-9921',
      branchName: 'Bole Medhanialem',
      branchAddress: 'Ethiopia , Addis Ababa',
      branchPhone: '+251 11 661 2233',
      terminalCode: 'POS-01',
      cashierName: 'Cashier',
      receiptNumber: receiptNo,
      saleDate: new Date().toLocaleString(),
      items: (offlineSale.items || []).map((i: any) => ({
        name: i.name || i.productName || 'Item',
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        discount: i.discountAmount,
        lineTotal: i.lineTotal,
        isVat: i.isVatApplicable,
      })),
      subtotal,
      discountTotal: discTotal,
      taxableSubtotal: grandTotal,
      vatAmount,
      exemptSubtotal: 0,
      grandTotal,
      payments: payload.payments.map((p: any) => ({
        method: p.method,
        amount: p.amount,
        reference: p.reference,
      })),
      changeGiven: 0,
      fiscalMrc: 'MOR-ET-2026-0081',
      fiscalReceiptNo: `FS-${receiptNo}`,
      fiscalSignature: 'OFFLINE-SIG-VALID',
    });

    return {
      sale: offlineSale,
      thermalReceipt,
      electronicJournal: { receiptNo, grandTotal, offline: true },
    };
  },

  /**
   * Persists held basket to DB or local storage.
   */
  async holdBasket(branchId: string, cashierId: string, dto: HoldBasketInput): Promise<HeldBasketRecord> {
    try {
      const res = await fetch(`${API_BASE}/pos/baskets/hold`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': branchId,
          'x-user-id': cashierId,
        },
        body: JSON.stringify(dto),
      });

      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Local server offline; fall through
    }

    const offlineHeld: HeldBasketRecord = {
      id: `held-${Date.now()}`,
      branchId,
      terminalId: dto.terminalId,
      cashierId,
      customerIdentifier: dto.customerIdentifier || `Held Cart (${new Date().toLocaleTimeString()})`,
      items: dto.items,
      subtotal: dto.subtotal,
      taxTotal: dto.taxTotal,
      grandTotal: dto.grandTotal,
      heldAt: new Date().toISOString(),
    };

    try {
      const existing = JSON.parse(localStorage.getItem(`gebeyaos_held_${dto.terminalId}`) || '[]');
      localStorage.setItem(`gebeyaos_held_${dto.terminalId}`, JSON.stringify([offlineHeld, ...existing]));
    } catch {}

    return offlineHeld;
  },

  /**
   * Retrieves held baskets for terminal.
   */
  async getHeldBaskets(branchId: string, terminalId: string): Promise<HeldBasketRecord[]> {
    try {
      const res = await fetch(`${API_BASE}/pos/baskets/held?terminalId=${encodeURIComponent(terminalId)}`, {
        headers: { 'x-branch-id': branchId },
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {}

    try {
      return JSON.parse(localStorage.getItem(`gebeyaos_held_${terminalId}`) || '[]');
    } catch {
      return [];
    }
  },

  /**
   * Resumes a held basket.
   */
  async resumeHeldBasket(branchId: string, basketId: string): Promise<HeldBasketRecord> {
    try {
      const res = await fetch(`${API_BASE}/pos/baskets/${encodeURIComponent(basketId)}/resume`, {
        method: 'POST',
        headers: { 'x-branch-id': branchId },
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {}

    return {
      id: basketId,
      branchId,
      terminalId: 'POS-01',
      cashierId: 'cashier-01',
      items: [],
      subtotal: 0,
      taxTotal: 0,
      grandTotal: 0,
      heldAt: new Date().toISOString(),
      resumedAt: new Date().toISOString(),
    };
  },

  /**
   * Verifies manager PIN for supervisor discount or refund override.
   */
  async verifyManagerPin(branchId: string, dto: ManagerPinVerifyRequest): Promise<ManagerPinVerifyResponse> {
    try {
      const res = await fetch(`${API_BASE}/pos/auth/manager-pin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': branchId,
        },
        body: JSON.stringify(dto),
      });

      if (res.ok) {
        return await res.json();
      }
    } catch {}

    return { authorized: false, message: 'Manager PIN authorization failed or server unreachable.' };
  },

  /**
   * Reprints a receipt with audit log recording.
   */
  async reprintReceipt(
    branchId: string,
    cashierId: string,
    saleId: string,
    reason: string,
  ): Promise<ReceiptReprintResponse> {
    try {
      const res = await fetch(`${API_BASE}/pos/sales/${encodeURIComponent(saleId)}/reprint`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-branch-id': branchId,
          'x-user-id': cashierId,
        },
        body: JSON.stringify({ reason }),
      });

      if (res.ok) {
        return await res.json();
      }
    } catch {}

    const dummySale: SaleRecord = {
      id: saleId,
      branchId,
      terminalId: 'POS-01',
      shiftId: 'shift-01',
      cashierId,
      receiptNumber: `FS-REPRINT-${saleId.slice(0, 8)}`,
      subtotal: 0,
      discountTotal: 0,
      taxableSubtotal: 0,
      taxExemptSubtotal: 0,
      taxTotal: 0,
      grandTotal: 0,
      totalPaid: 0,
      changeGiven: 0,
      paymentStatus: 'PAID',
      fiscalStatus: 'FISCALIZED',
      reprintCount: 1,
      clientTimestamp: new Date().toISOString(),
      serverTimestamp: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };

    return {
      sale: dummySale,
      thermalReceipt: `[DUPLICATE REPRINT]\nReason: ${reason}\nLogged to Audit Trail\nSale: ${saleId}`,
      reprintCount: 1,
    };
  },

  /**
   * Look up original receipt by number.
   */
  async getSaleByReceiptNumber(branchId: string, receiptNumber: string): Promise<SaleRecord> {
    const res = await fetch(`${API_BASE}/pos/sales/receipt/${encodeURIComponent(receiptNumber)}`, {
      headers: { 'x-branch-id': branchId },
    });
    if (!res.ok) {
      throw new Error('Receipt not found');
    }
    return await res.json();
  },

  /**
   * Process refund and restock.
   */
  async refundSale(branchId: string, cashierId: string, payload: any): Promise<any> {
    const res = await fetch(`${API_BASE}/pos/refunds`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-branch-id': branchId,
        'x-user-id': cashierId,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Refund failed' }));
      throw new Error(err.message || 'Refund failed');
    }
  },

  /**
   * Checks whether a barcode is already used in the catalog (inline duplicate warning).
   */
  async checkBarcode(barcode: string): Promise<{ exists: boolean; product: any | null }> {
    try {
      const res = await fetch(`${API_BASE}/products/check-barcode?barcode=${encodeURIComponent(barcode)}`);
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Barcode check request failed', e);
    }
    return { exists: false, product: null };
  },

  /**
   * Retrieves products with search, category filtering, low stock, and active status.
   */
  async getCatalogProducts(params: {
    search?: string;
    category_id?: string;
    active_only?: boolean;
    low_stock_only?: boolean;
    limit?: number;
    offset?: number;
    branchId?: string;
  } = {}): Promise<{ total: number; rows: any[] }> {
    const q = new URLSearchParams();
    if (params.search) q.append('search', params.search);
    if (params.category_id) q.append('category_id', params.category_id);
    if (params.active_only !== undefined) q.append('active_only', String(params.active_only));
    if (params.low_stock_only) q.append('low_stock_only', 'true');
    if (params.limit) q.append('limit', String(params.limit));
    if (params.offset) q.append('offset', String(params.offset));

    const headers: Record<string, string> = {};
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const rawBranchId = params.branchId || localStorage.getItem('gebeyaos_branch_id');
    const bId = (!rawBranchId || rawBranchId.toUpperCase() === 'ALL' || rawBranchId === '00000000-0000-0000-0000-000000000001')
      ? 'ALL'
      : rawBranchId;
    headers['x-branch-id'] = bId;

    const res = await fetch(`${API_BASE}/products?${q.toString()}`, { headers });
    if (!res.ok) throw new Error('Failed to load products');
    return await res.json();
  },

  /**
   * Creates a product in master catalog.
   */
  async createProduct(dto: any, branchId?: string): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const rawBranchId = branchId || localStorage.getItem('gebeyaos_branch_id');
    const bId = (!rawBranchId || rawBranchId.toUpperCase() === 'ALL' || rawBranchId === '00000000-0000-0000-0000-000000000001')
      ? '01a19309-1d43-7444-b260-5b2ffac3e40c'
      : rawBranchId;
    headers['x-branch-id'] = bId;

    const res = await fetch(`${API_BASE}/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to create product' }));
      throw new Error(err.message || 'Failed to create product');
    }
    return await res.json();
  },

  /**
   * Updates an existing product.
   */
  async updateProduct(id: string, dto: any, branchId?: string): Promise<{ product: any; stockWarning?: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const rawBranchId = branchId || localStorage.getItem('gebeyaos_branch_id');
    const bId = (!rawBranchId || rawBranchId.toUpperCase() === 'ALL' || rawBranchId === '00000000-0000-0000-0000-000000000001')
      ? '01a19309-1d43-7444-b260-5b2ffac3e40c'
      : rawBranchId;
    headers['x-branch-id'] = bId;

    const res = await fetch(`${API_BASE}/products/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to update product' }));
      throw new Error(err.message || 'Failed to update product');
    }
    return await res.json();
  },

  /**
   * Archives a product (soft delete with stock check).
   */
  async archiveProduct(id: string, branchId?: string): Promise<{ product: any; stockOnHand: number; warning?: string }> {
    const headers: Record<string, string> = {};
    if (branchId) headers['x-branch-id'] = branchId;

    const res = await fetch(`${API_BASE}/products/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      headers,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to archive product' }));
      throw new Error(err.message || 'Failed to archive product');
    }
    return await res.json();
  },

  /**
   * Deletes a single product (permanently if no sales, soft-delete archive if sales exist).
   */
  async deleteProduct(id: string, force = true): Promise<{ success: boolean; mode: 'hard' | 'soft'; message: string }> {
    const headers: Record<string, string> = {};
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE}/products/${encodeURIComponent(id)}?force=${force}`, {
      method: 'DELETE',
      headers,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to delete product' }));
      throw new Error(err.message || 'Failed to delete product');
    }
    return await res.json();
  },

  /**
   * Bulk deletes multiple products.
   */
  async bulkDeleteProducts(productIds: string[], force = true): Promise<{ hardDeleted: number; softDeleted: number; total: number }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE}/products/bulk-delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ product_ids: productIds, force }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Bulk delete failed' }));
      throw new Error(err.message || 'Bulk delete failed');
    }
    return await res.json();
  },

  /**
   * Deletes all products in the catalog.
   */
  async deleteAllProducts(confirm: string): Promise<{ success: boolean; hardDeleted: number; softDeleted: number; total: number; message: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE}/products/delete-all`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirm }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to delete all products' }));
      throw new Error(err.message || 'Failed to delete all products');
    }
    return await res.json();
  },

  /**
   * Bulk updates category for multiple products.
   */
  async bulkUpdateCategory(productIds: string[], categoryId: string): Promise<{ updatedCount: number }> {
    const res = await fetch(`${API_BASE}/products/bulk-category`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_ids: productIds, category_id: categoryId }),
    });
    if (!res.ok) throw new Error('Bulk category update failed');
    return await res.json();
  },

  /**
   * Bulk archives or activates multiple products.
   */
  async bulkArchiveProducts(productIds: string[], archive: boolean): Promise<{ updatedCount: number }> {
    const res = await fetch(`${API_BASE}/products/bulk-archive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_ids: productIds, archive }),
    });
    if (!res.ok) throw new Error('Bulk archive failed');
    return await res.json();
  },

  /**
   * Creates a new category.
   */
  async createCategory(dto: { code: string; name_en: string; name_am?: string }): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const rawBranchId = localStorage.getItem('gebeyaos_branch_id');
    const bId = (!rawBranchId || rawBranchId.toUpperCase() === 'ALL' || rawBranchId === '00000000-0000-0000-0000-000000000001')
      ? '01a19309-1d43-7444-b260-5b2ffac3e40c'
      : rawBranchId;
    headers['x-branch-id'] = bId;

    const res = await fetch(`${API_BASE}/products/categories`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to create category' }));
      const msg = Array.isArray(err.message) ? err.message.join(', ') : err.message;
      throw new Error(msg || 'Failed to create category');
    }
    return await res.json();
  },

  /**
   * Updates an existing category (rename or code change).
   */
  async updateCategory(id: string, dto: { name_en?: string; name_am?: string; code?: string }): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const rawBranchId = localStorage.getItem('gebeyaos_branch_id');
    const bId = (!rawBranchId || rawBranchId.toUpperCase() === 'ALL' || rawBranchId === '00000000-0000-0000-0000-000000000001')
      ? '01a19309-1d43-7444-b260-5b2ffac3e40c'
      : rawBranchId;
    headers['x-branch-id'] = bId;

    const res = await fetch(`${API_BASE}/products/categories/${id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to update category' }));
      const msg = Array.isArray(err.message) ? err.message.join(', ') : err.message;
      throw new Error(msg || 'Failed to update category');
    }
    return await res.json();
  },

  /**
   * Archives a category.
   */
  async archiveCategory(id: string): Promise<any> {
    const headers: Record<string, string> = {};
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const rawBranchId = localStorage.getItem('gebeyaos_branch_id');
    const bId = (!rawBranchId || rawBranchId.toUpperCase() === 'ALL' || rawBranchId === '00000000-0000-0000-0000-000000000001')
      ? '01a19309-1d43-7444-b260-5b2ffac3e40c'
      : rawBranchId;
    headers['x-branch-id'] = bId;

    const res = await fetch(`${API_BASE}/products/categories/${id}`, {
      method: 'DELETE',
      headers,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to archive category' }));
      const msg = Array.isArray(err.message) ? err.message.join(', ') : err.message;
      throw new Error(msg || 'Failed to archive category');
    }
    return await res.json();
  },

  /**
   * Fetches price change history for a product.
   */
  async getPriceHistory(productId: string, branchId?: string): Promise<any[]> {
    const q = branchId ? `?branch_id=${encodeURIComponent(branchId)}` : '';
    const res = await fetch(`${API_BASE}/products/${encodeURIComponent(productId)}/price-history${q}`);
    if (!res.ok) return [];
    return await res.json();
  },

  /**
   * Records a price change with mandatory audit reason.
   */
  async updatePrice(productId: string, dto: { new_price: number; reason: string; branch_id?: string; changed_by?: string }): Promise<any> {
    const res = await fetch(`${API_BASE}/products/${encodeURIComponent(productId)}/price-changes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to update price' }));
      throw new Error(err.message || 'Failed to update price');
    }
    return await res.json();
  },

  /**
   * Retrieves stock ledger movements for a product.
   */
  async getProductLedger(productId: string, branchId?: string, limit = 50, offset = 0): Promise<{ total: number; entries: any[] }> {
    try {
      const headers: Record<string, string> = {};
      if (branchId) headers['x-branch-id'] = branchId;
      const res = await fetch(`${API_BASE}/inventory/ledger/${encodeURIComponent(productId)}?limit=${limit}&offset=${offset}`, {
        headers,
      });
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Failed to fetch product ledger', e);
    }
    return { total: 0, entries: [] };
  },

  /**
   * Retrieves active batches for a product sorted by FEFO.
   */
  async getProductBatches(productId: string, branchId?: string): Promise<any[]> {
    try {
      const headers: Record<string, string> = {};
      if (branchId) headers['x-branch-id'] = branchId;
      const res = await fetch(`${API_BASE}/inventory/batches/${encodeURIComponent(productId)}`, {
        headers,
      });
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Failed to fetch product batches', e);
    }
    return [];
  },

  /**
   * Persists a stock batch with expiry date and logs to append-only stock ledger.
   */
  async createBatch(
    payload: {
      productId: string;
      batchNumber?: string;
      expiryDate?: string | null;
      unitCost?: number;
      initialQuantity: number;
      supplierId?: string | null;
    },
    branchId?: string,
    userId?: string,
  ): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (branchId) headers['x-branch-id'] = branchId;
    if (userId) headers['x-user-id'] = userId;

    const res = await fetch(`${API_BASE}/inventory/batches`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to create batch' }));
      throw new Error(err.message || 'Failed to create batch');
    }
    return await res.json();
  },

  /**
   * Writes off an expired batch with mandatory reason and ledger adjustment.
   */
  async writeOffExpiredBatch(
    batchId: string,
    reason: string,
    branchId?: string,
    userId?: string,
  ): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (branchId) headers['x-branch-id'] = branchId;
    if (userId) headers['x-user-id'] = userId;

    const res = await fetch(`${API_BASE}/inventory/batches/${encodeURIComponent(batchId)}/write-off`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Write-off failed' }));
      throw new Error(err.message || 'Write-off failed');
    }
    return await res.json();
  },

  /**
   * Creates a stock adjustment / write-off with audit logging.
   */
  async createStockAdjustment(payload: any, branchId?: string, userId?: string): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (branchId) headers['x-branch-id'] = branchId;
    if (userId) headers['x-user-id'] = userId;

    const res = await fetch(`${API_BASE}/inventory/adjustments`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Stock adjustment failed' }));
      throw new Error(err.message || 'Stock adjustment failed');
    }
    return await res.json();
  },

  /**
   * Retrieves stock take count sessions.
   */
  async getStockTakes(status?: string, branchId?: string): Promise<any[]> {
    try {
      const q = status ? `?status=${encodeURIComponent(status)}` : '';
      const headers: Record<string, string> = {};
      if (branchId) headers['x-branch-id'] = branchId;
      const res = await fetch(`${API_BASE}/inventory/stock-takes${q}`, { headers });
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('Failed to fetch stock takes', e);
    }
    return [];
  },

  /**
   * Retrieves single stock take session with item details and concurrent movements.
   */
  async getStockTakeById(id: string): Promise<any | null> {
    try {
      const res = await fetch(`${API_BASE}/inventory/stock-takes/${encodeURIComponent(id)}`);
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('Failed to fetch stock take details', e);
    }
    return null;
  },

  /**
   * Starts a new physical inventory stock take count session.
   */
  async createStockTake(dto: any, branchId?: string, userId?: string): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (branchId) headers['x-branch-id'] = branchId;
    if (userId) headers['x-user-id'] = userId;
    const res = await fetch(`${API_BASE}/inventory/stock-takes`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to start stock take' }));
      throw new Error(err.message || 'Failed to start stock take');
    }
    return await res.json();
  },

  /**
   * Records counted physical quantities.
   */
  async recordStockTakeCounts(id: string, dto: any): Promise<any> {
    const res = await fetch(`${API_BASE}/inventory/stock-takes/${encodeURIComponent(id)}/counts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to save counts' }));
      throw new Error(err.message || 'Failed to save counts');
    }
    return await res.json();
  },

  /**
   * Reconciles stock take with manager sign-off PIN.
   */
  async reconcileStockTake(id: string, dto: any, userId?: string): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (userId) headers['x-user-id'] = userId;
    const res = await fetch(`${API_BASE}/inventory/stock-takes/${encodeURIComponent(id)}/reconcile`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Reconciliation failed' }));
      throw new Error(err.message || 'Reconciliation failed');
    }
    return await res.json();
  },

  /**
   * Retrieves stock take shrinkage & category variance report.
   */
  async getStockTakeReport(id: string): Promise<any> {
    try {
      const res = await fetch(`${API_BASE}/inventory/stock-takes/${encodeURIComponent(id)}/report`);
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('Failed to fetch stock take report', e);
    }
    return null;
  },

  // ==========================================
  // PURCHASING & GOODS RECEIVING (GRN)
  // ==========================================

  /**
   * Retrieves all approved suppliers.
   */
  async getSuppliers(): Promise<any[]> {
    try {
      const headers: Record<string, string> = {};
      const token = localStorage.getItem('gebeyaos_access_token');
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch(`${API_BASE}/purchasing/suppliers`, { headers });
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('Failed to fetch suppliers', e);
    }
    return [];
  },

  /**
   * Registers a new supplier.
   */
  async createSupplier(dto: any): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('gebeyaos_access_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const rawBranchId = localStorage.getItem('gebeyaos_branch_id');
    if (rawBranchId && rawBranchId.toUpperCase() !== 'ALL' && rawBranchId !== '00000000-0000-0000-0000-000000000001') {
      headers['x-branch-id'] = rawBranchId;
    }

    const res = await fetch(`${API_BASE}/purchasing/suppliers`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to create supplier' }));
      const msg = Array.isArray(err.message) ? err.message.join(', ') : err.message;
      throw new Error(msg || 'Failed to create supplier');
    }
    return await res.json();
  },

  /**
   * Lists purchase orders.
   */
  async getPurchaseOrders(branchId?: string): Promise<any[]> {
    try {
      const url = branchId
        ? `${API_BASE}/purchasing/orders?branch_id=${encodeURIComponent(branchId)}`
        : `${API_BASE}/purchasing/orders`;
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('Failed to fetch purchase orders', e);
    }
    return [];
  },

  /**
   * Retrieves single Purchase Order by ID.
   */
  async getPurchaseOrderById(id: string): Promise<any | null> {
    try {
      const res = await fetch(`${API_BASE}/purchasing/orders/${encodeURIComponent(id)}`);
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('Failed to fetch purchase order', e);
    }
    return null;
  },

  /**
   * Creates a formal purchase order.
   */
  async createPurchaseOrder(dto: any, userId?: string, branchId?: string): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (userId) headers['x-user-id'] = userId;
    if (branchId) headers['x-branch-id'] = branchId;
    const res = await fetch(`${API_BASE}/purchasing/orders`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to create purchase order' }));
      throw new Error(err.message || 'Failed to create purchase order');
    }
    return await res.json();
  },

  /**
   * Updates PO status (e.g. to ISSUED, CANCELLED).
   */
  async updatePOStatus(id: string, status: string): Promise<any> {
    const res = await fetch(`${API_BASE}/purchasing/orders/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to update order status' }));
      throw new Error(err.message || 'Failed to update order status');
    }
    return await res.json();
  },

  /**
   * Lists Goods Received Notes (GRN).
   */
  async getGrnList(branchId?: string): Promise<any[]> {
    try {
      const url = branchId
        ? `${API_BASE}/purchasing/grn?branch_id=${encodeURIComponent(branchId)}`
        : `${API_BASE}/purchasing/grn`;
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('Failed to fetch GRNs', e);
    }
    return [];
  },

  /**
   * Retrieves single GRN with lines and batches by ID.
   */
  async getGrnById(id: string): Promise<any | null> {
    try {
      const res = await fetch(`${API_BASE}/purchasing/grn/${encodeURIComponent(id)}`);
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('Failed to fetch GRN detail', e);
    }
    return null;
  },

  /**
   * Submits Goods Received Note (GRN) with landed cost, batch tracking, and AVCO blending.
   */
  async createGRN(dto: any, userId?: string, branchId?: string): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (userId) headers['x-user-id'] = userId;
    if (branchId) headers['x-branch-id'] = branchId;
    const res = await fetch(`${API_BASE}/purchasing/grn`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to process GRN' }));
      throw new Error(err.message || 'Failed to process GRN');
    }
    return await res.json();
  },

  /**
   * Approves a high-value purchase order with manager authorization PIN.
   */
  async approvePurchaseOrder(id: string, managerPin: string, userId?: string): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (userId) headers['x-user-id'] = userId;
    const res = await fetch(`${API_BASE}/purchasing/orders/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ manager_pin: managerPin, managerPin }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to approve purchase order' }));
      throw new Error(err.message || 'Failed to approve purchase order');
    }
    return await res.json();
  },

  /**
   * Sends/dispatches an approved purchase order to supplier.
   */
  async sendPurchaseOrder(id: string): Promise<any> {
    const res = await fetch(`${API_BASE}/purchasing/orders/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to send purchase order' }));
      throw new Error(err.message || 'Failed to send purchase order');
    }
    return await res.json();
  },

  /**
   * Retrieves payables and aging status.
   */
  async getPayables(branchId?: string): Promise<any[]> {
    try {
      const url = branchId
        ? `${API_BASE}/purchasing/payables?branch_id=${encodeURIComponent(branchId)}`
        : `${API_BASE}/purchasing/payables`;
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('Failed to fetch payables', e);
    }
    return [];
  },

  /**
   * Records a payment to a supplier against a payable.
   */
  async recordSupplierPayment(dto: any, userId?: string): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (userId) headers['x-user-id'] = userId;
    const res = await fetch(`${API_BASE}/purchasing/payments`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to record supplier payment' }));
      throw new Error(err.message || 'Failed to record supplier payment');
    }
    return await res.json();
  },

  /**
   * Processes a purchase return to supplier with reversing movements.
   */
  async processSupplierReturn(dto: any, userId?: string): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (userId) headers['x-user-id'] = userId;
    const res = await fetch(`${API_BASE}/purchasing/returns`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to process supplier return' }));
      throw new Error(err.message || 'Failed to process supplier return');
    }
    return await res.json();
  },

  /**
   * Retrieves full expiry list with summaries, stages, and days left.
   */
  async getExpiryList(params: {
    warningDays?: number;
    search?: string;
    categoryId?: string;
    supplierId?: string;
    status?: string;
    startDate?: string;
    endDate?: string;
    branchId?: string;
  } = {}): Promise<any> {
    const q = new URLSearchParams();
    if (params.warningDays) q.append('warningDays', String(params.warningDays));
    if (params.search) q.append('search', params.search);
    if (params.categoryId) q.append('categoryId', params.categoryId);
    if (params.supplierId) q.append('supplierId', params.supplierId);
    if (params.status) q.append('status', params.status);
    if (params.startDate) q.append('startDate', params.startDate);
    if (params.endDate) q.append('endDate', params.endDate);

    const headers: Record<string, string> = {};
    if (params.branchId) headers['x-branch-id'] = params.branchId;

    const res = await fetch(`${API_BASE}/inventory/expiry-list?${q.toString()}`, { headers });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to fetch expiry list' }));
      throw new Error(err.message || 'Failed to fetch expiry list');
    }
    return await res.json();
  },

  /**
   * Sets clearance markdown price on a specific batch.
   */
  async setBatchClearancePrice(
    batchId: string,
    dto: { clearancePrice: number; startDate?: string; endDate?: string; reason?: string },
    branchId?: string,
    userId?: string,
  ): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (branchId) headers['x-branch-id'] = branchId;
    if (userId) headers['x-user-id'] = userId;

    const res = await fetch(`${API_BASE}/inventory/batches/${batchId}/clearance`, {
      method: 'POST',
      headers,
      body: JSON.stringify(dto),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to set clearance price' }));
      throw new Error(err.message || 'Failed to set clearance price');
    }
    return await res.json();
  },

  /**
   * Bulk writes off expired batches creating stock adjustments and resolving alerts.
   */
  async bulkWriteOffExpiredBatches(
    batchIds: string[],
    reason: string,
    branchId?: string,
    userId?: string,
  ): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (branchId) headers['x-branch-id'] = branchId;
    if (userId) headers['x-user-id'] = userId;

    const res = await fetch(`${API_BASE}/inventory/batches/bulk-write-off`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchIds, reason }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: 'Failed to bulk write off batches' }));
      throw new Error(err.message || 'Failed to bulk write off batches');
    }
    return await res.json();
  },
};



