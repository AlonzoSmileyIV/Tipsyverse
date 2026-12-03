import assert from "node:assert/strict";
import test from "node:test";
import { invoiceTotalWithAppliedDiscount } from "../utils/libs/eventInvoicePricing.js";

test("procurement repricing keeps an applied percentage coupon", () => {
  const result = invoiceTotalWithAppliedDiscount({
    computedTotal: 438.75,
    procurementActualCost: 375.33,
    coupon: {
      code: "FAMILY25",
      type: "PERCENT_TOTAL",
      value: 0.25,
      minimumSubtotal: 0,
    },
  });

  assert.deepEqual(result, {
    couponDiscount: 109.69,
    total: 704.39,
  });
});

test("an invoiced discount remains after its coupon expires", () => {
  const result = invoiceTotalWithAppliedDiscount({
    computedTotal: 438.75,
    procurementActualCost: 375.33,
    coupon: null,
    persistedCouponDiscount: 109.69,
  });

  assert.deepEqual(result, {
    couponDiscount: 109.69,
    total: 704.39,
  });
});
