'use client';

import React from 'react';
import { PaymentDetails, PaymentScheduleMode, PaymentScheduleSplit } from '@/lib/types';
import {
  formatCurrency,
  normalizePaymentSchedule,
  calculatePaymentMilestones,
  PAYMENT_SCHEDULE_PRESETS,
} from '@/lib/utils';
import { Wallet, Percent, Banknote, Tag, Sparkles, X, Check, FileText, SlidersHorizontal } from 'lucide-react';

interface PaymentSectionProps {
  payment: PaymentDetails;
  subtotal?: number;
  grandTotal: number;
  onChange: (updated: PaymentDetails) => void;
}

export function PaymentSection({ payment, subtotal: propSubtotal, grandTotal: propGrandTotal, onChange }: PaymentSectionProps) {
  // Base package subtotal before discount
  const baseSubtotal = Math.max(
    0,
    propSubtotal !== undefined
      ? propSubtotal
      : (payment.subtotal ?? (Number(payment.grandTotal || 0) + (Number(payment.discount) || 0)))
  );

  const discountType = payment.discountType || 'fixed';
  const discountAmt = Math.min(baseSubtotal, Number(payment.discount) || 0);
  const effectiveGrandTotal = Math.max(0, baseSubtotal - discountAmt);
  const activeSchedule = normalizePaymentSchedule(payment);
  const schedulePreview = calculatePaymentMilestones(effectiveGrandTotal, 0, activeSchedule);

  const handleScheduleChange = (nextSchedule: PaymentScheduleSplit) => {
    onChange({
      ...payment,
      paymentSchedule: nextSchedule,
    });
  };

  const handleCustomPctChange = (stage: 'advancePct' | 'afterEventPct' | 'beforeDeliveryPct', rawVal: number) => {
    const val = Math.max(0, Math.min(100, Math.round(Number(rawVal) || 0)));
    let p1 = activeSchedule.advancePct;
    let p2 = activeSchedule.afterEventPct;
    let p3 = activeSchedule.beforeDeliveryPct;

    if (stage === 'advancePct') {
      p1 = val;
      if (p1 + p3 > 100) {
        p3 = 100 - p1;
        p2 = 0;
      } else {
        p2 = 100 - p1 - p3;
      }
    } else if (stage === 'afterEventPct') {
      p2 = val;
      if (p1 + p2 > 100) {
        p1 = 100 - p2;
        p3 = 0;
      } else {
        p3 = 100 - p1 - p2;
      }
    } else {
      p3 = val;
      if (p1 + p3 > 100) {
        p1 = 100 - p3;
        p2 = 0;
      } else {
        p2 = 100 - p1 - p3;
      }
    }

    handleScheduleChange({
      mode: 'custom',
      advancePct: p1,
      afterEventPct: p2,
      beforeDeliveryPct: p3,
    });
  };

  // Toggle Fixed vs Percentage for Discount
  const handleDiscountTypeChange = (type: 'fixed' | 'percentage') => {
    let newDiscount = discountAmt;
    let newPercentage = payment.discountPercentage || 0;

    if (type === 'percentage') {
      newPercentage = baseSubtotal > 0 ? Math.round((discountAmt / baseSubtotal) * 100) : 0;
      newDiscount = Math.round((baseSubtotal * newPercentage) / 100);
    } else {
      newDiscount = discountAmt;
    }

    const newGrandTotal = Math.max(0, baseSubtotal - newDiscount);
    let newAdvance = Number(payment.advanceReceived) || 0;
    if (newAdvance > 0 && payment.advanceType === 'percentage') {
      newAdvance = Math.round((newGrandTotal * (payment.advancePercentage || 50)) / 100);
    }
    const balance = Math.max(0, newGrandTotal - newAdvance);

    onChange({
      ...payment,
      subtotal: baseSubtotal,
      discount: newDiscount,
      discountType: type,
      discountPercentage: newPercentage,
      grandTotal: newGrandTotal,
      advanceReceived: newAdvance,
      balancePayable: balance,
    });
  };

  // Change Discount Value
  const handleDiscountValueChange = (val: number) => {
    let newDiscount = Math.max(0, val);
    let newPercentage = payment.discountPercentage || 0;

    if (discountType === 'percentage') {
      newPercentage = Math.max(0, Math.min(100, val));
      newDiscount = Math.round((baseSubtotal * newPercentage) / 100);
    } else {
      newDiscount = Math.max(0, Math.min(baseSubtotal, val));
      newPercentage = baseSubtotal > 0 ? Math.round((newDiscount / baseSubtotal) * 100) : 0;
    }

    const newGrandTotal = Math.max(0, baseSubtotal - newDiscount);
    let newAdvance = Number(payment.advanceReceived) || 0;
    if (newAdvance > 0 && payment.advanceType === 'percentage') {
      newAdvance = Math.round((newGrandTotal * (payment.advancePercentage || 50)) / 100);
    }
    const balance = Math.max(0, newGrandTotal - newAdvance);

    onChange({
      ...payment,
      subtotal: baseSubtotal,
      discount: newDiscount,
      discountType,
      discountPercentage: newPercentage,
      grandTotal: newGrandTotal,
      advanceReceived: newAdvance,
      balancePayable: balance,
    });
  };

  // Quick Preset Discount Buttons
  const handleQuickDiscount = (amountOrPct: number, isPct: boolean) => {
    let newDiscount = 0;
    let newPercentage = 0;
    const type: 'fixed' | 'percentage' = isPct ? 'percentage' : 'fixed';

    if (isPct) {
      newPercentage = amountOrPct;
      newDiscount = Math.round((baseSubtotal * amountOrPct) / 100);
    } else {
      newDiscount = Math.min(baseSubtotal, amountOrPct);
      newPercentage = baseSubtotal > 0 ? Math.round((newDiscount / baseSubtotal) * 100) : 0;
    }

    const newGrandTotal = Math.max(0, baseSubtotal - newDiscount);
    let newAdvance = Number(payment.advanceReceived) || 0;
    if (newAdvance > 0 && payment.advanceType === 'percentage') {
      newAdvance = Math.round((newGrandTotal * (payment.advancePercentage || 50)) / 100);
    }
    const balance = Math.max(0, newGrandTotal - newAdvance);

    onChange({
      ...payment,
      subtotal: baseSubtotal,
      discount: newDiscount,
      discountType: type,
      discountPercentage: newPercentage,
      grandTotal: newGrandTotal,
      advanceReceived: newAdvance,
      balancePayable: balance,
    });
  };

  const handleAdvanceTypeChange = (type: 'fixed' | 'percentage') => {
    const percentage = payment.advancePercentage || 50;
    let newAdvance = Number(payment.advanceReceived) || 0;
    if (newAdvance > 0 && type === 'percentage') {
      newAdvance = Math.round((effectiveGrandTotal * percentage) / 100);
    }

    const balance = Math.max(0, effectiveGrandTotal - newAdvance);

    onChange({
      ...payment,
      subtotal: baseSubtotal,
      discount: discountAmt,
      grandTotal: effectiveGrandTotal,
      advanceType: type,
      advanceReceived: newAdvance,
      advancePercentage: percentage,
      balancePayable: balance,
    });
  };

  const handleAdvanceValueChange = (val: number) => {
    let advanceAmt = val;
    let percentage = payment.advancePercentage || 50;

    if (payment.advanceType === 'percentage') {
      percentage = val;
      advanceAmt = (Number(payment.advanceReceived) > 0 || val > 0) ? Math.round((effectiveGrandTotal * val) / 100) : 0;
    }

    const balance = Math.max(0, effectiveGrandTotal - advanceAmt);

    onChange({
      ...payment,
      subtotal: baseSubtotal,
      discount: discountAmt,
      grandTotal: effectiveGrandTotal,
      advanceReceived: advanceAmt,
      advancePercentage: percentage,
      balancePayable: balance,
    });
  };

  return (
    <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm space-y-4">
      <h3 className="font-serif font-bold text-base text-[#0D4F4F] flex items-center gap-2 border-b pb-2">
        <Wallet className="w-4 h-4 text-[#D4AF37]" />
        Payment Breakdown & Discount
      </h3>

      <div className="bg-[#0D4F4F]/5 rounded-xl p-4 border border-[#0D4F4F]/10 space-y-4">
        {/* Package Subtotal (Before Discount) */}
        <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/80">
          <span className="font-semibold text-slate-700 uppercase tracking-wider">
            Package Subtotal (Events + Add-ons):
          </span>
          <span className="font-mono font-bold text-sm text-slate-800">
            {formatCurrency(baseSubtotal)}
          </span>
        </div>

        {/* 🏷️ SPECIAL PACKAGE DISCOUNT SECTION */}
        <div className="bg-white p-3.5 rounded-xl border border-emerald-200/90 shadow-2xs space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="font-bold text-xs text-[#0D4F4F] flex items-center gap-1.5">
              <Tag className="w-3.5 h-3.5 text-emerald-600" />
              Special Package Discount (Optional):
            </label>

            {/* Toggle Fixed vs Percentage Discount */}
            <div className="flex items-center rounded-lg bg-slate-100 p-0.5 font-medium text-[11px]">
              <button
                type="button"
                onClick={() => handleDiscountTypeChange('fixed')}
                className={`px-2 py-0.5 rounded-md transition-all flex items-center gap-1 ${
                  discountType === 'fixed'
                    ? 'bg-emerald-700 text-white font-bold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Banknote className="w-3 h-3" /> Fixed (PKR)
              </button>
              <button
                type="button"
                onClick={() => handleDiscountTypeChange('percentage')}
                className={`px-2 py-0.5 rounded-md transition-all flex items-center gap-1 ${
                  discountType === 'percentage'
                    ? 'bg-emerald-700 text-white font-bold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Percent className="w-3 h-3" /> Percentage (%)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            {discountType === 'fixed' ? (
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Discount Amount (Rs.)</label>
                <div className="relative">
                  <span className="absolute left-3 top-2 font-bold text-xs text-emerald-700">Rs.</span>
                  <input
                    type="number"
                    min="0"
                    max={baseSubtotal}
                    placeholder="0"
                    value={discountAmt || ''}
                    onChange={(e) => handleDiscountValueChange(parseFloat(e.target.value) || 0)}
                    className="w-full pl-9 pr-3 py-1.5 border border-emerald-300 rounded-lg font-bold text-sm text-emerald-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Discount Percentage (%)</label>
                <div className="relative">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    placeholder="0"
                    value={payment.discountPercentage || ''}
                    onChange={(e) => handleDiscountValueChange(parseFloat(e.target.value) || 0)}
                    className="w-full px-3 py-1.5 border border-emerald-300 rounded-lg font-bold text-sm text-emerald-800 focus:ring-2 focus:ring-emerald-500 focus:outline-none pr-8"
                  />
                  <span className="absolute right-3 top-2 font-bold text-emerald-700 text-xs">%</span>
                </div>
              </div>
            )}

            {/* Quick Presets */}
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Quick Discount Shortcuts:</label>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleQuickDiscount(5000, false)}
                  className="px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[10.5px] font-semibold border border-emerald-200 transition-colors"
                >
                  5k
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickDiscount(10000, false)}
                  className="px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[10.5px] font-semibold border border-emerald-200 transition-colors"
                >
                  10k
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickDiscount(15000, false)}
                  className="px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[10.5px] font-semibold border border-emerald-200 transition-colors"
                >
                  15k
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickDiscount(20000, false)}
                  className="px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[10.5px] font-semibold border border-emerald-200 transition-colors"
                >
                  20k
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickDiscount(5, true)}
                  className="px-2 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-900 text-[10.5px] font-semibold border border-amber-200 transition-colors"
                >
                  5%
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickDiscount(10, true)}
                  className="px-2 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-900 text-[10.5px] font-semibold border border-amber-200 transition-colors"
                >
                  10%
                </button>
                {discountAmt > 0 && (
                  <button
                    type="button"
                    onClick={() => handleQuickDiscount(0, false)}
                    className="px-2 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 text-[10.5px] font-semibold border border-rose-200 transition-colors flex items-center gap-0.5"
                    title="Remove Discount"
                  >
                    <X className="w-3 h-3" /> Clear
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Active Discount Feedback */}
          {discountAmt > 0 && (
            <div className="pt-1.5 flex items-center justify-between text-xs text-emerald-800 font-bold border-t border-emerald-100">
              <span className="flex items-center gap-1 text-[11px]">
                <Check className="w-3.5 h-3.5 text-emerald-600" /> Special Discount Applied:
              </span>
              <span className="font-mono text-xs">
                - {formatCurrency(discountAmt)}
              </span>
            </div>
          )}
        </div>

        {/* Final Net Grand Total Display */}
        <div className="bg-gradient-to-r from-[#0D4F4F] to-[#093A3A] text-white p-3.5 rounded-xl flex items-center justify-between shadow-sm">
          <div>
            <span className="text-[11px] font-bold text-[#D4AF37] uppercase tracking-wider block">
              Final Net Grand Total:
            </span>
            {discountAmt > 0 && (
              <span className="text-[10.5px] text-[#C3DFDF] line-through block mt-0.5">
                Base Price: {formatCurrency(baseSubtotal)}
              </span>
            )}
          </div>
          <div className="text-right">
            <span className="font-serif font-extrabold text-xl text-[#D4AF37]">
              {formatCurrency(effectiveGrandTotal)}
            </span>
            {discountAmt > 0 && (
              <span className="text-[10px] text-emerald-300 font-semibold block">
                (Saved {formatCurrency(discountAmt)})
              </span>
            )}
          </div>
        </div>

        {/* Special Note under Grand Total (Optional) */}
        <div className="bg-amber-50/60 border border-amber-200/80 rounded-xl p-3 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <label className="font-semibold text-slate-800 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[#0D4F4F]" />
              Special Note under Grand Total (Optional):
            </label>
            {payment.specialNote && (
              <button
                type="button"
                onClick={() => onChange({ ...payment, specialNote: '' })}
                className="text-[10.5px] text-rose-600 hover:text-rose-800 font-medium flex items-center gap-0.5"
              >
                <X className="w-3 h-3" /> Clear Note
              </button>
            )}
          </div>
          
          <input
            type="text"
            placeholder="e.g. Note: Travelling & accommodation charges are included in this package."
            value={payment.specialNote || ''}
            onChange={(e) => onChange({ ...payment, specialNote: e.target.value })}
            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:ring-2 focus:ring-[#0D4F4F] focus:outline-none"
          />

          {/* Quick Note Presets */}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[10px] text-slate-500 font-medium">Quick suggestions:</span>
            <button
              type="button"
              onClick={() => onChange({ ...payment, specialNote: 'Travelling & accommodation charges are included in total package.' })}
              className="px-2 py-0.5 rounded bg-white hover:bg-amber-100 text-amber-900 text-[10.5px] font-medium border border-amber-200 transition-colors"
            >
              Travelling & stay included
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...payment, specialNote: 'Travelling charges are included in total package.' })}
              className="px-2 py-0.5 rounded bg-white hover:bg-amber-100 text-amber-900 text-[10.5px] font-medium border border-amber-200 transition-colors"
            >
              Travelling included
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...payment, specialNote: 'All drone permissions & logistics included.' })}
              className="px-2 py-0.5 rounded bg-white hover:bg-amber-100 text-amber-900 text-[10.5px] font-medium border border-amber-200 transition-colors"
            >
              Logistics included
            </button>
          </div>

          <p className="text-[10.5px] text-slate-500 italic">
            * Yeh note quotation preview mein Grand Total ke theek neechy tab hi show hoga jab aap ismein kuch likhenge. Agar khali rakhenge toh kuch bhi show nahi hoga.
          </p>
        </div>

        {/* Payment Mode / Milestone Split Selector */}
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="font-bold text-xs text-[#0D4F4F] flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#D4AF37]" />
              Payment Mode (Milestone Split):
            </label>
            <span className="px-2 py-0.5 rounded-full bg-[#0D4F4F]/10 text-[#0D4F4F] font-mono font-bold text-[10.5px]">
              {activeSchedule.advancePct}% / {activeSchedule.afterEventPct}%
              {activeSchedule.beforeDeliveryPct > 0 ? ` / ${activeSchedule.beforeDeliveryPct}%` : ''}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {(['standard', '50_50', '25_75'] as Exclude<PaymentScheduleMode, 'custom'>[]).map((presetKey) => {
              const preset = PAYMENT_SCHEDULE_PRESETS[presetKey];
              const isSelected = activeSchedule.mode === presetKey;
              return (
                <button
                  key={presetKey}
                  type="button"
                  onClick={() => handleScheduleChange({ ...preset.schedule })}
                  className={`p-2 rounded-lg border text-left transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-[#0D4F4F] text-white border-[#0D4F4F] shadow-xs'
                      : 'bg-slate-50/70 hover:bg-slate-100 text-slate-700 border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className={`font-bold text-[11px] ${isSelected ? 'text-[#D4AF37]' : 'text-[#0D4F4F]'}`}>
                      {preset.shortLabel}
                    </span>
                    {presetKey === 'standard' && (
                      <span
                        className={`text-[9px] px-1.5 py-0.2 rounded-full font-bold uppercase ${
                          isSelected ? 'bg-white/15 text-white' : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        Default
                      </span>
                    )}
                  </div>
                  <span className={`block text-[9.5px] mt-0.5 leading-tight ${isSelected ? 'text-slate-200' : 'text-slate-500'}`}>
                    {preset.hint}
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              onClick={() =>
                handleScheduleChange({
                  ...activeSchedule,
                  mode: 'custom',
                })
              }
              className={`p-2 rounded-lg border text-left transition-all cursor-pointer ${
                activeSchedule.mode === 'custom'
                  ? 'bg-[#0D4F4F] text-white border-[#0D4F4F] shadow-xs'
                  : 'bg-slate-50/70 hover:bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              <span className={`font-bold text-[11px] block ${activeSchedule.mode === 'custom' ? 'text-[#D4AF37]' : 'text-[#0D4F4F]'}`}>
                Custom (%)
              </span>
              <span className={`block text-[9.5px] mt-0.5 leading-tight ${activeSchedule.mode === 'custom' ? 'text-slate-200' : 'text-slate-500'}`}>
                Set manual % split
              </span>
            </button>
          </div>

          {activeSchedule.mode === 'custom' && (
            <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-slate-100">
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">Advance %</label>
                <div className="relative">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={activeSchedule.advancePct}
                    onChange={(e) => handleCustomPctChange('advancePct', parseFloat(e.target.value))}
                    className="w-full px-2.5 py-1.5 pr-6 border border-slate-300 rounded-lg font-bold text-xs text-[#0D4F4F] focus:ring-2 focus:ring-[#0D4F4F] focus:outline-none"
                  />
                  <span className="absolute right-2 top-1.5 text-[10px] font-bold text-slate-400">%</span>
                </div>
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">After Event %</label>
                <div className="relative">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={activeSchedule.afterEventPct}
                    onChange={(e) => handleCustomPctChange('afterEventPct', parseFloat(e.target.value))}
                    className="w-full px-2.5 py-1.5 pr-6 border border-slate-300 rounded-lg font-bold text-xs text-[#0D4F4F] focus:ring-2 focus:ring-[#0D4F4F] focus:outline-none"
                  />
                  <span className="absolute right-2 top-1.5 text-[10px] font-bold text-slate-400">%</span>
                </div>
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">Final Delivery %</label>
                <div className="relative">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={activeSchedule.beforeDeliveryPct}
                    onChange={(e) => handleCustomPctChange('beforeDeliveryPct', parseFloat(e.target.value))}
                    className="w-full px-2.5 py-1.5 pr-6 border border-slate-300 rounded-lg font-bold text-xs text-[#0D4F4F] focus:ring-2 focus:ring-[#0D4F4F] focus:outline-none"
                  />
                  <span className="absolute right-2 top-1.5 text-[10px] font-bold text-slate-400">%</span>
                </div>
              </div>
            </div>
          )}

          {/* Planned Split Preview Strip */}
          <div className="bg-[#FAF9F6] border border-[#E5E0D5] rounded-lg px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-slate-600">
            <span>
              <strong className="text-[#0D4F4F]">{schedulePreview.stage1Pct}% Booking:</strong>{' '}
              {formatCurrency(schedulePreview.plannedStage1Amount)}
            </span>
            <span>
              <strong className="text-[#0D4F4F]">{schedulePreview.stage2Pct}% After Event:</strong>{' '}
              {formatCurrency(schedulePreview.plannedStage2Amount)}
            </span>
            {schedulePreview.stage3Pct > 0 && (
              <span>
                <strong className="text-[#0D4F4F]">{schedulePreview.stage3Pct}% Final Delivery:</strong>{' '}
                {formatCurrency(schedulePreview.plannedStage3Amount)}
              </span>
            )}
          </div>
        </div>

        {/* Advance Received Inputs */}
        <div className="pt-2 border-t border-slate-200/80 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="font-medium text-slate-700">Advance Payment Received (Optional):</label>

            {/* Toggle Fixed vs Percentage */}
            <div className="flex items-center rounded-lg bg-slate-200 p-0.5 font-medium text-[11px]">
              <button
                type="button"
                onClick={() => handleAdvanceTypeChange('fixed')}
                className={`px-2.5 py-1 rounded-md transition-all flex items-center gap-1 ${
                  payment.advanceType === 'fixed'
                    ? 'bg-[#0D4F4F] text-[#D4AF37] shadow-2xs font-bold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Banknote className="w-3 h-3" /> Fixed (PKR)
              </button>
              <button
                type="button"
                onClick={() => handleAdvanceTypeChange('percentage')}
                className={`px-2.5 py-1 rounded-md transition-all flex items-center gap-1 ${
                  payment.advanceType === 'percentage'
                    ? 'bg-[#0D4F4F] text-[#D4AF37] shadow-2xs font-bold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Percent className="w-3 h-3" /> Percentage (%)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {payment.advanceType === 'fixed' ? (
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Advance Amount (Rs.)</label>
                <input
                  type="number"
                  placeholder="0"
                  value={payment.advanceReceived || ''}
                  onChange={(e) => handleAdvanceValueChange(parseFloat(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold text-sm text-[#0D4F4F] focus:ring-2 focus:ring-[#0D4F4F] focus:outline-none"
                />
              </div>
            ) : (
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Advance Percentage (%)</label>
                <div className="relative">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    placeholder="50"
                    value={payment.advancePercentage || ''}
                    onChange={(e) => handleAdvanceValueChange(parseFloat(e.target.value) || 0)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold text-sm text-[#0D4F4F] focus:ring-2 focus:ring-[#0D4F4F] focus:outline-none pr-8"
                  />
                  <span className="absolute right-3 top-2.5 font-bold text-slate-400 text-xs">%</span>
                </div>
              </div>
            )}

            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Calculated Balance Payable</label>
              <div className="px-3 py-2 bg-white border border-slate-300 rounded-lg font-bold text-sm text-[#1B2A4A]">
                {formatCurrency(payment.balancePayable)}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
