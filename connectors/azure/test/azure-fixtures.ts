/** Documentation-shaped Azure replies the azure cost tests share. Not a test file. */
import { SUB } from "./azure-harness.ts";

/** The documentation's sample budget (Budgets - Create Or Update, 2026-06-01). */
export const DOC_BUDGET = {
  name: "TestBudget",
  type: "Microsoft.Consumption/budgets",
  eTag: '"1d34d012214157f"',
  id: "subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Consumption/budgets/TestBudget",
  properties: {
    amount: 100.65,
    category: "Cost",
    currentSpend: { amount: 80.89, unit: "USD" },
    filter: { and: [] },
    notifications: {
      Actual_GreaterThan_80_Percent: {
        contactEmails: ["a@example.com"],
        enabled: true,
        operator: "GreaterThan",
        threshold: 80,
        thresholdType: "Actual",
      },
    },
    timeGrain: "Monthly",
    timePeriod: { endDate: "2018-10-31T00:00:00Z", startDate: "2017-10-01T00:00:00Z" },
  },
};

export const NAME = "2e7c72b2d7987ec224a1ebae03398b0fbdaa9a5a6a762e6fcf1c806599744b45";
export const RESOURCE = `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm`;
export const REC_ID = `${RESOURCE}/providers/Microsoft.Advisor/recommendations/${NAME}`;

/** Shaped on the documentation's list sample (Recommendations - List, 2026-10-01), as a Cost item. */
export const DOC_REC = {
  id: REC_ID,
  name: NAME,
  type: "Microsoft.Advisor/recommendations",
  properties: {
    category: "Cost",
    impact: "High",
    impactedField: "Microsoft.Compute/virtualMachines",
    impactedValue: "vm",
    recommendationTypeId: "e10b1381-5f0a-47ff-8c7b-37bd13d7c974",
    recommendationStatus: "New",
    lastUpdated: "2026-11-24T22:24:43.3216408Z",
    shortDescription: {
      problem: "Right-size or shut down underutilized virtual machines",
      solution: "Resize",
    },
    resourceMetadata: { resourceId: RESOURCE },
    learnMoreLink: "https://aka.ms/aa_lowusagerec_learnmore",
    extendedProperties: {
      savingsAmount: "41.5",
      savingsCurrency: "USD",
      annualSavingsAmount: "498",
    },
  },
};
