/**
 * Branded AnyTrader Accountant Pack PDF Generator (Monthly / Quarterly MTD / UK Tax Year)
 *
 * Produces a structured multi-section PDF containing:
 * 1. Business Header & Period Metadata
 * 2. Executive Profit & Loss Summary (Auto-Synced + Manual Income, AnyTrader Fees, Expenses, Mileage, VAT & Tax Guide)
 * 3. HMRC SA103 / SA105 Category Breakdown
 * 4. Income Schedule (Auto-Synced Platform Invoices + Manual Income with Notes)
 * 5. Allowable Expense Schedule (Auto-Synced AnyTrader Platform Fees + Receipt/Manual Expenses)
 * 6. HMRC Mileage Trip Log (45p/25p/24p breakdown)
 * 7. Client Recharges / Disbursements Schedule (when present — strictly excluded from Agency Operating P&L)
 */

import {
  getBookkeepingCategoryLabel,
  type BookkeepingEntry,
  type BookkeepingPeriodSummary,
  type BookkeepingRoleGroup,
} from "../lib/bookkeepingCore";
import { UK_TAX_ESTIMATOR_DISCLAIMER } from "../lib/ukTaxEstimator";

function fmtGbp(val: number): string {
  const n = Number.isFinite(Number(val)) ? Number(val) : 0;
  return `£${n.toLocaleString("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export async function downloadBookkeepingAccountantPdf(params: {
  businessName: string;
  roleGroup?: BookkeepingRoleGroup;
  roleGroupLabel: string;
  periodLabel: string;
  propertyFilterLabel?: string | null;
  startDate: string;
  endDate: string;
  isVatRegistered: boolean;
  vatNumber?: string | null;
  entries: readonly BookkeepingEntry[];
  summary: BookkeepingPeriodSummary;
}): Promise<void> {
  const {
    businessName,
    roleGroup,
    roleGroupLabel,
    periodLabel,
    propertyFilterLabel,
    startDate,
    endDate,
    isVatRegistered,
    vatNumber,
    entries,
    summary,
  } = params;
  const isLandlord = roleGroup === "landlord";
  const isAgency = roleGroup === "agency_property";

  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;
  let y = 16;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - 18) {
      doc.addPage();
      y = 16;
    }
  };

  // --- Header Banner ---
  doc.setFillColor(15, 23, 42);
  doc.rect(margin, y, contentWidth, 26, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text("ANYTRADER ACCOUNTANT BOOKKEEPING PACK", margin + 5, y + 8);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.text(`${businessName}  •  ${roleGroupLabel}${propertyFilterLabel ? `  •  Property: ${propertyFilterLabel}` : ""}`, margin + 5, y + 14.5);
  doc.text(
    `Period: ${periodLabel} (${startDate} to ${endDate})${isVatRegistered && vatNumber ? `  •  VAT No: ${vatNumber}` : "  •  Non-VAT Registered"}`,
    margin + 5,
    y + 20.5
  );
  y += 32;

  // --- Section 1: Executive Profit & Loss Summary ---
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(
    isLandlord
      ? "1. Executive UK Property Profit & Loss Summary (HMRC SA105)"
      : isAgency
      ? "1. Executive Agency Operating Profit & Loss Summary"
      : "1. Executive Profit & Loss Summary",
    margin,
    y
  );
  y += 4;

  const summaryRows: Array<[string, string, boolean?]> = isLandlord
    ? [
        ["Total Property & Rental Income (Gross)", fmtGbp(summary.totalIncomeGrossGbp), true],
        ["Auto-Synced AnyTrader Subscriptions & Boosts", fmtGbp(summary.autoPlatformExpensesGrossGbp)],
        ["Property Repairs, Compliance, Insurance & Running Costs", fmtGbp(summary.manualExpensesGrossGbp)],
        [`HMRC Property Inspection Mileage (${summary.mileageTotalMiles} miles)`, fmtGbp(summary.mileageTotalDeductionGbp)],
        ["Total Allowable SA105 Operating Expenses", fmtGbp(summary.totalAllowableExpensesGrossGbp), true],
        ["Net Property Operating Profit (Before Section 24 Credit)", fmtGbp(summary.netOperatingProfitGbp), true],
        [
          "Section 24 Residential Finance Costs (SA105 Box 44 — Excluded from Operating P&L)",
          fmtGbp(summary.section24FinanceCostsGbp),
        ],
        [
          "Illustrative Section 24 Basic-Rate Tax Credit (20% of Finance Costs)",
          fmtGbp(summary.section24BasicRateCreditGbp),
          true,
        ],
      ]
    : isAgency
    ? [
        ["Total Agency Commissions, Management & Project Income (Gross)", fmtGbp(summary.totalIncomeGrossGbp), true],
        ["Auto-Synced AnyTrader / Gotham B2B Subscriptions & Fees (Agency Cost)", fmtGbp(summary.autoPlatformExpensesGrossGbp)],
        ["Logged Agency Operating Expenses (Excl. Landlord Recharges)", fmtGbp(summary.manualExpensesGrossGbp)],
        [`HMRC Agency Mileage Allowance (${summary.mileageTotalMiles} miles)`, fmtGbp(summary.mileageTotalDeductionGbp)],
        ["Total Agency Operating Expenses (Deductible)", fmtGbp(summary.totalAllowableExpensesGrossGbp), true],
        ["Agency Net Operating Profit (Excl. Client Disbursements)", fmtGbp(summary.netOperatingProfitGbp), true],
      ]
    : [
        ["Auto-Synced AnyTrader Platform Income (Gross)", fmtGbp(summary.autoPlatformIncomeGrossGbp)],
        ["Manual Off-Platform Income (Gross)", fmtGbp(summary.manualIncomeGrossGbp)],
        ["Total Business Income (Gross)", fmtGbp(summary.totalIncomeGrossGbp), true],
        ["Auto-Synced AnyTrader Fees, Commissions & Subscriptions", fmtGbp(summary.autoPlatformExpensesGrossGbp)],
        ["Logged Business Expenses (Manual & Receipt-Scanned)", fmtGbp(summary.manualExpensesGrossGbp)],
        [`HMRC Business Mileage Allowance (${summary.mileageTotalMiles} miles)`, fmtGbp(summary.mileageTotalDeductionGbp)],
        ["Total Allowable Operating Expenses", fmtGbp(summary.totalAllowableExpensesGrossGbp), true],
        ["Estimated Net Operating Profit", fmtGbp(summary.netOperatingProfitGbp), true],
      ];

  if (isVatRegistered) {
    summaryRows.push(
      ["Output VAT Collected (Income)", fmtGbp(summary.vatSummary.outputVatGbp)],
      [
        isAgency
          ? "Agency Input VAT Reclaimable (Operating Costs Only — Excl. Disbursements)"
          : "Input VAT Reclaimable (Allowable Expenses)",
        fmtGbp(summary.vatSummary.inputVatGbp),
      ],
      ["Estimated Net VAT Position", fmtGbp(summary.vatSummary.netVatPayableGbp), true]
    );
  }

  if (!isLandlord && !isAgency) {
    summaryRows.push([
      "Illustrative UK Sole-Trader Tax Reserve (Income Tax + Class 4 NI)",
      `${fmtGbp(summary.taxReserveEstimate.totalEstimatedReserveGbp)} (IT: ${fmtGbp(summary.taxReserveEstimate.incomeTaxGbp)} | NI4: ${fmtGbp(summary.taxReserveEstimate.class4NiGbp)})`,
    ]);
  }

  if (summary.clientDisbursementsTotalGbp > 0 || isAgency) {
    summaryRows.push([
      "Section C: Client Recharges / Disbursements (Strictly Excluded from Agency P&L & VAT)",
      `${fmtGbp(summary.clientDisbursementsTotalGbp)} (Pending: ${fmtGbp(summary.clientDisbursementsPendingGbp)} | Settled: ${fmtGbp(summary.clientDisbursementsSettledGbp)})`,
      true,
    ]);
  }

  for (const [label, value, bold] of summaryRows) {
    ensureSpace(7);
    if (bold) {
      doc.setFillColor(241, 245, 249);
      doc.rect(margin, y, contentWidth, 6.5, "F");
    }
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.15);
    doc.line(margin, y + 6.5, margin + contentWidth, y + 6.5);
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(8.5);
    doc.text(label, margin + 2, y + 4.5);
    doc.text(value, margin + contentWidth - 2, y + 4.5, { align: "right" });
    y += 6.5;
  }

  y += 6;

  // --- Optional Per-Property SA105 / Estate Cost-Centre Breakdown ---
  if (summary.propertyBreakdown && summary.propertyBreakdown.length > 0) {
    ensureSpace(18);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(
      isAgency
        ? "Estate & Managed Property Cost-Centre Breakdown"
        : "Per-Property Profit & Loss Breakdown (SA105)",
      margin,
      y
    );
    y += 5;

    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, contentWidth, 6, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(8);
    doc.text(isAgency ? "Estate / Managed Property" : "Property", margin + 2, y + 4.2);
    doc.text(isAgency ? "Agency Income" : "Rent / Income", margin + 88, y + 4.2, { align: "right" });
    doc.text(isAgency ? "Agency Op. Exp." : "Allowable Exp.", margin + 122, y + 4.2, { align: "right" });
    doc.text(isAgency ? "Client Recharges" : "Sec. 24", margin + 150, y + 4.2, { align: "right" });
    doc.text("Net Profit", margin + contentWidth - 2, y + 4.2, { align: "right" });
    doc.setTextColor(0, 0, 0);
    y += 6;

    for (const prop of summary.propertyBreakdown) {
      ensureSpace(6.5);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.text(prop.propertyLabel.slice(0, 36), margin + 2, y + 4.2);
      doc.text(fmtGbp(prop.grossIncomeGbp), margin + 88, y + 4.2, { align: "right" });
      doc.text(fmtGbp(prop.allowableExpensesGbp), margin + 122, y + 4.2, { align: "right" });
      doc.text(
        fmtGbp(isAgency ? prop.clientDisbursementsGbp : prop.section24FinanceCostsGbp),
        margin + 150,
        y + 4.2,
        { align: "right" }
      );
      doc.setFont("helvetica", "bold");
      doc.text(fmtGbp(prop.netPropertyProfitGbp), margin + contentWidth - 2, y + 4.2, { align: "right" });
      doc.setDrawColor(200, 200, 200);
      doc.line(margin, y + 6, margin + contentWidth, y + 6);
      y += 6;
    }
    y += 6;
  }

  // --- Section 2: HMRC Category Breakdown ---
  ensureSpace(16);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(
    isLandlord
      ? "2. Allowable Property Expenses by HMRC SA105 Category"
      : isAgency
      ? "2. Section B: Agency Operating Expenses by Category (Excl. Client Disbursements)"
      : "2. Allowable Expenses by HMRC Category",
    margin,
    y
  );
  y += 5;

  if (summary.expenseCategoryBreakdown.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text("No allowable expenses recorded in this period.", margin, y);
    y += 7;
  } else {
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, contentWidth, 6, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(8);
    doc.text("Category", margin + 2, y + 4.2);
    doc.text("HMRC Reference", margin + 70, y + 4.2);
    doc.text("Count", margin + 132, y + 4.2, { align: "right" });
    doc.text("Total (£)", margin + contentWidth - 2, y + 4.2, { align: "right" });
    doc.setTextColor(0, 0, 0);
    y += 6;

    for (const row of summary.expenseCategoryBreakdown) {
      ensureSpace(6.5);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.text(row.categoryLabel.slice(0, 38), margin + 2, y + 4.2);
      doc.text(row.hmrcBox.slice(0, 34), margin + 70, y + 4.2);
      doc.text(String(row.entryCount), margin + 132, y + 4.2, { align: "right" });
      doc.setFont("helvetica", "bold");
      doc.text(fmtGbp(row.grossGbp), margin + contentWidth - 2, y + 4.2, { align: "right" });
      doc.setDrawColor(200, 200, 200);
      doc.line(margin, y + 6, margin + contentWidth, y + 6);
      y += 6;
    }
  }

  y += 6;

  // --- Section 3: Income Schedule (Auto-Synced + Manual with Notes) ---
  const incomeEntries = entries.filter((e) => e.entryType === "income");
  ensureSpace(16);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(`3. Income Schedule (${incomeEntries.length} entries)`, margin, y);
  y += 5;

  if (incomeEntries.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text("No income entries recorded in this period.", margin, y);
    y += 7;
  } else {
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, contentWidth, 6, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(8);
    doc.text("Date", margin + 2, y + 4.2);
    doc.text("Payer / Source & Notes", margin + 24, y + 4.2);
    doc.text("Type", margin + 126, y + 4.2);
    doc.text("Gross (£)", margin + contentWidth - 2, y + 4.2, { align: "right" });
    doc.setTextColor(0, 0, 0);
    y += 6;

    for (const item of incomeEntries) {
      const noteSnippet = item.notes ? ` — Note: ${item.notes.slice(0, 75)}` : "";
      const detailLine = `${item.counterpartyName}: ${item.description}${noteSnippet}`;
      const wrapped = doc.splitTextToSize(detailLine, 98) as string[];
      const rowHeight = Math.max(6, wrapped.length * 3.8 + 2.2);
      ensureSpace(rowHeight + 1);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.8);
      doc.text(item.entryDate, margin + 2, y + 4);
      doc.text(wrapped, margin + 24, y + 4);
      doc.text(item.isAutoSynced ? "Auto-Synced" : "Manual", margin + 126, y + 4);
      doc.setFont("helvetica", "bold");
      doc.text(fmtGbp(item.grossAmountGbp), margin + contentWidth - 2, y + 4, { align: "right" });
      doc.setDrawColor(220, 220, 220);
      doc.line(margin, y + rowHeight, margin + contentWidth, y + rowHeight);
      y += rowHeight;
    }
  }

  y += 6;

  // --- Section 4: Allowable Expenses Schedule ---
  const expenseEntries = entries.filter(
    (e) =>
      e.entryType === "expense" &&
      e.accountingTreatment !== "client_disbursement"
  );
  ensureSpace(16);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(`4. Allowable Expenses Schedule (${expenseEntries.length} entries)`, margin, y);
  y += 5;

  if (expenseEntries.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text("No business expenses recorded in this period.", margin, y);
    y += 7;
  } else {
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, contentWidth, 6, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(8);
    doc.text("Date", margin + 2, y + 4.2);
    doc.text("Supplier / Description", margin + 24, y + 4.2);
    doc.text("Category", margin + 106, y + 4.2);
    doc.text("Gross (£)", margin + contentWidth - 2, y + 4.2, { align: "right" });
    doc.setTextColor(0, 0, 0);
    y += 6;

    for (const item of expenseEntries) {
      const receiptFlag = item.receiptStoragePath ? " [Receipt]" : item.isAutoSynced ? " [AnyTrader]" : "";
      const detailLine = `${item.counterpartyName} — ${item.description}${receiptFlag}`;
      const wrapped = doc.splitTextToSize(detailLine, 78) as string[];
      const rowHeight = Math.max(6, wrapped.length * 3.8 + 2.2);
      ensureSpace(rowHeight + 1);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.8);
      doc.text(item.entryDate, margin + 2, y + 4);
      doc.text(wrapped, margin + 24, y + 4);
      doc.text(
        (item.categoryLabel || getBookkeepingCategoryLabel(item.categoryCode, "expense")).slice(0, 26),
        margin + 106,
        y + 4
      );
      doc.setFont("helvetica", "bold");
      doc.text(fmtGbp(item.grossAmountGbp), margin + contentWidth - 2, y + 4, { align: "right" });
      doc.setDrawColor(220, 220, 220);
      doc.line(margin, y + rowHeight, margin + contentWidth, y + rowHeight);
      y += rowHeight;
    }
  }

  // --- Section 5: HMRC Mileage Log ---
  const mileageEntries = entries.filter((e) => e.entryType === "mileage");
  if (mileageEntries.length > 0) {
    y += 6;
    ensureSpace(16);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(
      `5. HMRC Business Mileage Log (${mileageEntries.length} trips • ${summary.mileageTotalMiles} miles)`,
      margin,
      y
    );
    y += 5;

    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, contentWidth, 6, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(8);
    doc.text("Date", margin + 2, y + 4.2);
    doc.text("Route (From → To)", margin + 24, y + 4.2);
    doc.text("Miles / Rate", margin + 115, y + 4.2);
    doc.text("Claim (£)", margin + contentWidth - 2, y + 4.2, { align: "right" });
    doc.setTextColor(0, 0, 0);
    y += 6;

    for (const item of mileageEntries) {
      ensureSpace(6.5);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.8);
      doc.text(item.entryDate, margin + 2, y + 4);
      doc.text(String(item.counterpartyName || item.description).slice(0, 48), margin + 24, y + 4);
      doc.text(`${item.miles || 0} mi (${(item.appliedRateSummary || "45p/mi").slice(0, 18)})`, margin + 115, y + 4);
      doc.setFont("helvetica", "bold");
      doc.text(fmtGbp(item.grossAmountGbp), margin + contentWidth - 2, y + 4, { align: "right" });
      doc.setDrawColor(220, 220, 220);
      doc.line(margin, y + 6, margin + contentWidth, y + 6);
      y += 6;
    }
  }

  // --- Section 6: Section C Client Recharges & Disbursements Schedule ---
  const disbursementEntries = entries.filter(
    (e) => e.accountingTreatment === "client_disbursement"
  );
  if (disbursementEntries.length > 0) {
    y += 6;
    ensureSpace(22);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(
      `6. Section C: Client Recharges & Disbursements Schedule (Excluded from Agency P&L & VAT)`,
      margin,
      y
    );
    y += 5;

    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, contentWidth, 6, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(8);
    doc.text("Date", margin + 2, y + 4.2);
    doc.text("Property / Landlord & Contractor", margin + 24, y + 4.2);
    doc.text("Recharge Status", margin + 126, y + 4.2);
    doc.text("Gross (£)", margin + contentWidth - 2, y + 4.2, { align: "right" });
    doc.setTextColor(0, 0, 0);
    y += 6;

    for (const item of disbursementEntries) {
      const detailLine = `${item.linkedLabel || "Client Property"} — ${item.counterpartyName}: ${item.description}`;
      const wrapped = doc.splitTextToSize(detailLine, 98) as string[];
      const rowHeight = Math.max(6, wrapped.length * 3.8 + 2.2);
      ensureSpace(rowHeight + 1);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.8);
      doc.text(item.entryDate, margin + 2, y + 4);
      doc.text(wrapped, margin + 24, y + 4);
      doc.text(
        item.rechargeStatus === "settled" ? "SETTLED" : "PENDING RECHARGE",
        margin + 126,
        y + 4
      );
      doc.setFont("helvetica", "bold");
      doc.text(fmtGbp(item.grossAmountGbp), margin + contentWidth - 2, y + 4, { align: "right" });
      doc.setDrawColor(220, 220, 220);
      doc.line(margin, y + rowHeight, margin + contentWidth, y + rowHeight);
      y += rowHeight;
    }

    ensureSpace(8);
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y, contentWidth, 6.5, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.text(
      `Client Disbursements Subtotal — Pending: ${fmtGbp(summary.clientDisbursementsPendingGbp)}  |  Settled: ${fmtGbp(summary.clientDisbursementsSettledGbp)}`,
      margin + 2,
      y + 4.4
    );
    doc.text(fmtGbp(summary.clientDisbursementsTotalGbp), margin + contentWidth - 2, y + 4.4, { align: "right" });
    y += 7;
  }

  // --- Footer Disclaimer on Final Page ---
  ensureSpace(14);
  y += 6;
  doc.setDrawColor(0, 0, 0);
  doc.line(margin, y, margin + contentWidth, y);
  y += 4;
  doc.setFont("helvetica", "italic");
  doc.setFontSize(7.5);
  const disclaimerLines = doc.splitTextToSize(
    `Generated by AnyTrader Bookkeeping on ${new Date().toLocaleDateString("en-GB")}. ${UK_TAX_ESTIMATOR_DISCLAIMER}`,
    contentWidth
  );
  doc.text(disclaimerLines, margin, y);

  doc.save(`AnyTrader_Accountant_Pack_${startDate}_to_${endDate}.pdf`);
}
